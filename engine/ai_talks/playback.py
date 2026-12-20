"""Speech playback pipeline: sentence queue -> Kokoro synthesis -> pw-play."""

from __future__ import annotations

import logging
import queue
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Callable

import soundfile as sf

from .speech import SpeechStream, prepare_text
from .tts import KokoroTTS

log = logging.getLogger(__name__)

# Consecutive sentences of one reply play back-to-back; only a real pause starts
# a new burst where the barge-in echo guard has to settle again.
GUARD_REARM_GAP_S = 1.0


def next_playing_since(now: float, playing_since: float, last_play_end: float) -> float:
    if playing_since <= 0.0 or now - last_play_end > GUARD_REARM_GAP_S:
        return now
    return playing_since


class PlaybackManager:
    def __init__(
        self,
        tts: KokoroTTS,
        emit: Callable[[dict], None],
        tmp_dir: Path,
    ):
        self._tts = tts
        self._emit = emit
        self._tmp_dir = tmp_dir
        self._tmp_dir.mkdir(parents=True, exist_ok=True)
        for old in self._tmp_dir.glob("tts-*.wav"):
            old.unlink(missing_ok=True)

        self._text_q: queue.Queue = queue.Queue()
        self._audio_q: queue.Queue = queue.Queue()
        self._lock = threading.Lock()
        self._epoch = 0
        self._streams: dict[str, SpeechStream] = {}
        self._cancelled: set[str] = set()
        self._synth_active = False
        self._playing = False
        self._playing_id: str | None = None
        self._playing_since = 0.0
        self._last_play_end = 0.0
        self._last_progress_say: tuple[str, float] | None = None
        self._current_proc: subprocess.Popen[bytes] | None = None
        self._target_sink: str | None = None
        self._stopped = False

        self._synth_thread = threading.Thread(
            target=self._synth_loop, name="ai-talks-tts", daemon=True
        )
        self._play_thread = threading.Thread(
            target=self._play_loop, name="ai-talks-play", daemon=True
        )
        self._synth_thread.start()
        self._play_thread.start()

    # -- public API ---------------------------------------------------------

    def set_output_sink(self, sink: str | None) -> None:
        with self._lock:
            self._target_sink = sink

    def is_busy(self) -> bool:
        with self._lock:
            return (
                self._playing
                or self._synth_active
                or self._current_proc is not None
                or not self._text_q.empty()
                or not self._audio_q.empty()
            )

    def speaking(self) -> bool:
        with self._lock:
            return self._playing

    def playing_since(self) -> float:
        with self._lock:
            return self._playing_since

    def enumerate_streams(self) -> list[str]:
        with self._lock:
            return list(self._streams.keys())

    def stream_start(self, stream_id: str) -> None:
        eager = not self.is_busy()
        with self._lock:
            self._streams[stream_id] = SpeechStream(eager=eager)
            self._cancelled.discard(stream_id)

    def stream_delta(self, stream_id: str, delta: str) -> None:
        with self._lock:
            if self._stopped or stream_id in self._cancelled:
                return
            stream = self._streams.get(stream_id)
            if stream is None:
                stream = SpeechStream()
                self._streams[stream_id] = stream
            sentences = stream.feed(delta)
            epoch = self._epoch
        for sentence in sentences:
            self._text_q.put((epoch, stream_id, sentence))

    def stream_end(self, stream_id: str) -> None:
        with self._lock:
            stream = self._streams.pop(stream_id, None)
            cancelled = stream_id in self._cancelled
            self._cancelled.discard(stream_id)
            epoch = self._epoch
        if stream is not None and not cancelled:
            for sentence in stream.finish():
                self._text_q.put((epoch, stream_id, sentence))

    def say(self, stream_id: str, text: str) -> None:
        normalized = " ".join(text.split())
        with self._lock:
            if stream_id.startswith("progress-") and self._last_progress_say is not None:
                last_text, last_at = self._last_progress_say
                if normalized == last_text and time.monotonic() - last_at < 60.0:
                    return
            if stream_id.startswith("progress-") and normalized:
                self._last_progress_say = (normalized, time.monotonic())
            epoch = self._epoch
        sentences = prepare_text(text)
        for sentence in sentences:
            self._text_q.put((epoch, stream_id, sentence))

    def cancel_all(self) -> list[str]:
        """Stop playback, drop queued speech, and cancel open streams."""
        with self._lock:
            self._epoch += 1
            self._playing_since = 0.0
            self._last_play_end = 0.0
            proc = self._current_proc
            cancelled = list(self._streams.keys())
            self._cancelled.update(cancelled)
            self._drain(self._text_q, unlink_audio=False)
            self._drain(self._audio_q, unlink_audio=True)
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                proc.kill()
                try:
                    proc.wait(timeout=0.5)
                except subprocess.TimeoutExpired:
                    pass
            except OSError:
                pass
        if sys.platform == "win32":
            try:
                import sounddevice as sd  # type: ignore[import-not-found]

                sd.stop()
            except Exception:  # noqa: BLE001
                pass
        return cancelled

    def stop(self) -> None:
        self.cancel_all()
        with self._lock:
            self._stopped = True
        self._text_q.put(None)
        self._audio_q.put(None)
        self._synth_thread.join(timeout=2.0)
        self._play_thread.join(timeout=2.0)

    # -- internals ----------------------------------------------------------

    def _new_wav_path(self) -> str:
        fd, path = tempfile.mkstemp(prefix="tts-", suffix=".wav", dir=self._tmp_dir)
        try:
            import os

            os.close(fd)
        except OSError:
            pass
        return path

    @staticmethod
    def _drain(q: "queue.Queue", unlink_audio: bool) -> int:
        count = 0
        while True:
            try:
                item = q.get_nowait()
            except queue.Empty:
                break
            if item is None:
                continue
            count += 1
            if unlink_audio and isinstance(item, tuple) and len(item) >= 3:
                try:
                    Path(str(item[2])).unlink(missing_ok=True)
                except OSError:
                    pass
        return count

    def _synth_loop(self) -> None:
        warmup = getattr(self._tts, "warmup", None)
        if warmup is not None:
            warmup()
        while True:
            job = self._text_q.get()
            if job is None:
                return
            epoch, stream_id, text = job
            with self._lock:
                if epoch != self._epoch or self._stopped:
                    continue
                self._synth_active = True
            path: str | None = None
            duration = 0.0
            try:
                samples, sample_rate = self._tts.synthesize(text)
                duration = float(len(samples)) / float(sample_rate)
                path = self._new_wav_path()
                sf.write(path, samples, sample_rate)
            except Exception as exc:  # noqa: BLE001
                log.exception("TTS synthesis failed for %r", text)
                if path:
                    Path(path).unlink(missing_ok=True)
                    path = None
                self._emit({"type": "error", "message": f"tts failed: {exc}"})
            finally:
                with self._lock:
                    self._synth_active = False
            if not path:
                continue
            with self._lock:
                if epoch != self._epoch or self._stopped:
                    Path(path).unlink(missing_ok=True)
                    continue
            self._audio_q.put((epoch, stream_id, path, duration))

    def _play_loop(self) -> None:
        while True:
            job = self._audio_q.get()
            if job is None:
                return
            epoch, stream_id, path, duration = job
            with self._lock:
                if epoch != self._epoch or self._stopped:
                    Path(path).unlink(missing_ok=True)
                    continue
                target = self._target_sink
            log.info("playback start id=%s duration=%.2fs sink=%s", stream_id, duration, target or "default")
            if sys.platform == "win32":
                self._play_windows(epoch, stream_id, path, duration)
                continue
            cmd = ["pw-play"]
            if target:
                cmd.extend(["--target", target])
            cmd.append(path)
            try:
                proc = subprocess.Popen(
                    cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL
                )
            except OSError as exc:
                log.warning("pw-play failed to start: %s", exc)
                Path(path).unlink(missing_ok=True)
                self._emit({"type": "error", "message": f"playback failed: {exc}"})
                continue

            started = False
            with self._lock:
                if epoch == self._epoch and not self._stopped:
                    self._current_proc = proc
                    self._playing = True
                    self._playing_id = stream_id
                    now = time.monotonic()
                    self._playing_since = next_playing_since(
                        now, self._playing_since, self._last_play_end
                    )
                    started = True
            if not started:
                proc.terminate()
                Path(path).unlink(missing_ok=True)
                continue
            self._emit({"type": "speaking_started", "id": stream_id})

            deadline = time.monotonic() + duration + 5.0
            while proc.poll() is None:
                with self._lock:
                    cancelled = epoch != self._epoch or self._stopped
                if cancelled or time.monotonic() > deadline:
                    try:
                        proc.terminate()
                    except OSError:
                        pass
                    break
                time.sleep(0.02)
            if proc.poll() is None:
                try:
                    proc.wait(timeout=0.5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    try:
                        proc.wait(timeout=0.5)
                    except subprocess.TimeoutExpired:
                        pass
            Path(path).unlink(missing_ok=True)
            with self._lock:
                if self._current_proc is proc:
                    self._current_proc = None
                self._playing = False
                self._playing_id = None
                if epoch == self._epoch:
                    self._last_play_end = time.monotonic()
            log.info("playback end id=%s", stream_id)
            self._emit({"type": "speaking_finished", "id": stream_id})

    def _play_windows(self, epoch: int, stream_id: str, path: str, duration: float) -> None:
        """Play a synthesized wav through the Windows default output (sounddevice)."""
        try:
            import sounddevice as sd  # type: ignore[import-not-found]
            import soundfile as sf

            data, samplerate = sf.read(path, dtype="float32")
        except Exception as exc:  # noqa: BLE001
            log.warning("playback unavailable on Windows: %s", exc)
            Path(path).unlink(missing_ok=True)
            self._emit({"type": "error", "message": f"playback failed: {exc}"})
            return
        started = False
        with self._lock:
            if epoch == self._epoch and not self._stopped:
                self._playing = True
                self._playing_id = stream_id
                now = time.monotonic()
                self._playing_since = next_playing_since(
                    now, self._playing_since, self._last_play_end
                )
                started = True
        if not started:
            Path(path).unlink(missing_ok=True)
            return
        self._emit({"type": "speaking_started", "id": stream_id})
        try:
            sd.play(data, samplerate)
            deadline = time.monotonic() + duration + 5.0
            while True:
                with self._lock:
                    cancelled = epoch != self._epoch or self._stopped
                if cancelled or time.monotonic() > deadline:
                    sd.stop()
                    break
                active = getattr(sd.get_stream(), "active", False)
                if not active:
                    break
                time.sleep(0.02)
        except Exception as exc:  # noqa: BLE001
            log.warning("sounddevice playback failed: %s", exc)
            try:
                sd.stop()
            except Exception:  # noqa: BLE001
                pass
        finally:
            Path(path).unlink(missing_ok=True)
            with self._lock:
                self._playing = False
                self._playing_id = None
                if epoch == self._epoch:
                    self._last_play_end = time.monotonic()
            log.info("playback end id=%s", stream_id)
            self._emit({"type": "speaking_finished", "id": stream_id})
