"""Hands-free microphone listener with voice activity detection and barge-in."""

from __future__ import annotations

import logging
import threading
import time
from collections import deque
from typing import Any, Callable

import numpy as np

from .audio import AudioCapture
from .config import Config
from .vad import SileroVAD, UtteranceGate

log = logging.getLogger(__name__)


class Listener(threading.Thread):
    def __init__(
        self,
        cfg: Config,
        capture: AudioCapture,
        stt: Any,
        is_busy: Callable[[], bool],
        playing_since: Callable[[], float],
        on_barge_in: Callable[[], list[str]],
        emit: Callable[[dict], None],
        hotwords: Callable[[], str | None] | None = None,
        speech_vad: Any | None = None,
    ):
        super().__init__(name="ai-talks-listener", daemon=True)
        self._cfg = cfg
        self._capture = capture
        self._stt = stt
        self._is_busy = is_busy
        self._playing_since = playing_since
        self._on_barge_in = on_barge_in
        self._emit = emit
        self._hotwords = hotwords or (lambda: None)
        self._vad = speech_vad or SileroVAD(
            cfg.silero_model_path or (cfg.data_dir / "models" / "silero_vad.onnx"),
            threshold=cfg.speech_threshold,
        )
        self._stop_evt = threading.Event()
        self._chunk_s = cfg.chunk_ms / 1000.0

    def stop(self) -> None:
        self._stop_evt.set()
        try:
            self._capture.close()
        except Exception:  # noqa: BLE001
            pass

    def run(self) -> None:  # noqa: C901
        log.info("listening on source=%s", self._capture.source)
        threading.Thread(target=self._stt.warmup, name="ai-talks-stt-warmup", daemon=True).start()
        gate_enabled = bool(self._vad.available)
        if not gate_enabled:
            log.warning("speech gate disabled: Silero VAD model unavailable")
        gate = UtteranceGate(
            self._cfg.speech_threshold,
            self._cfg.speech_confirm_ms,
            self._cfg.speech_min_run_ms,
        )
        try:
            self._capture.start()
        except OSError as exc:
            log.exception("capture start failed")
            self._emit({"type": "error", "message": f"capture failed: {exc}"})
            return

        pre_roll: deque[np.ndarray] = deque(maxlen=self._cfg.pre_roll_chunks)
        noise: float | None = None
        threshold = self._cfg.vad_min_threshold
        last_rms = 0.0
        above = 0
        in_utterance = False
        frames: list[np.ndarray] = []
        quiet_chunks = 0.0
        barge_in = False
        speech_confirmed = False
        onset_rms = 0.0

        end_silence = self._cfg.end_silence_ms / 1000.0
        min_speech = self._cfg.min_speech_ms / 1000.0
        max_utterance = self._cfg.max_utterance_ms / 1000.0
        base_thr = self._cfg.vad_min_threshold
        noise_factor = self._cfg.vad_noise_factor

        try:
            while not self._stop_evt.is_set():
                chunk = self._capture.read()
                if chunk is None:
                    if not self._stop_evt.is_set():
                        log.warning("capture process ended unexpectedly")
                        self._emit({"type": "error", "message": "microphone capture ended"})
                    return
                if chunk.size == 0:
                    continue
                rms = float(np.sqrt(np.mean(chunk.astype(np.float32) ** 2)))
                last_rms = rms
                busy = self._is_busy()
                since_playing = self._playing_since()
                guard_active = (
                    busy
                    and not in_utterance
                    and since_playing > 0
                    and (time.monotonic() - since_playing) * 1000.0 < self._cfg.barge_in_guard_ms
                )
                if guard_active:
                    # The echo canceller can leak a short burst when a new
                    # playback stream starts. Ignore energy during that window.
                    above = 0
                    pre_roll.clear()
                    continue
                # While TTS is playing, require clearly louder speech so a
                # leaking echo canceller does not trigger barge-in, without
                # making normal speech too quiet to interrupt.
                thr = (
                    max(threshold * 1.1, base_thr * self._cfg.barge_in_threshold_factor)
                    if busy
                    else threshold
                )

                if not in_utterance:
                    pre_roll.append(chunk)
                    if noise is None:
                        noise = min(rms, 500.0)
                        threshold = max(base_thr, noise * noise_factor)
                    if rms > thr:
                        above += 1
                    else:
                        above = 0
                        if not busy:
                            noise = 0.95 * noise + 0.05 * rms
                            threshold = max(base_thr, noise * noise_factor)

                    if above >= (self._cfg.barge_in_frames if busy else self._cfg.start_frames):
                        in_utterance = True
                        frames = list(pre_roll)
                        quiet_chunks = 0.0
                        barge_in = False
                        speech_confirmed = False
                        onset_rms = last_rms
                        gate.reset()
                        self._vad.reset()
                        if gate_enabled:
                            for prior in frames:
                                if gate.add(self._vad.process(prior)):
                                    break
                        if not gate_enabled or gate.confirmed:
                            speech_confirmed = True
                            log.info(
                                "speech onset rms=%.0f threshold=%.0f busy=%s vad_ms=%d",
                                onset_rms,
                                thr,
                                self._is_busy(),
                                gate.speech_ms,
                            )
                            if self._is_busy():
                                cancelled = self._on_barge_in()
                                barge_in = True
                                log.info("barge-in triggered; cancelled=%s", cancelled)
                                self._emit({"type": "barge_in", "cancelled": cancelled})
                            self._emit({"type": "speech_started"})
                else:
                    frames.append(chunk)
                    if gate_enabled and not speech_confirmed:
                        probs = self._vad.process(chunk)
                        if gate.add(probs):
                            speech_confirmed = True
                            log.info(
                                "speech onset rms=%.0f threshold=%.0f busy=%s vad_ms=%d",
                                onset_rms,
                                thr,
                                self._is_busy(),
                                gate.speech_ms,
                            )
                            if self._is_busy():
                                cancelled = self._on_barge_in()
                                barge_in = True
                                log.info("barge-in triggered; cancelled=%s", cancelled)
                                self._emit({"type": "barge_in", "cancelled": cancelled})
                            self._emit({"type": "speech_started"})
                    if rms > thr:
                        quiet_chunks = 0.0
                    else:
                        quiet_chunks += self._chunk_s
                    total = len(frames) * self._chunk_s
                    if quiet_chunks < end_silence and total < max_utterance:
                        continue

                    confirmed = speech_confirmed
                    in_utterance = False
                    above = 0
                    quiet_chunks = 0.0
                    speech_confirmed = False
                    pre_roll.clear()
                    if not confirmed:
                        log.info(
                            "ignored non-speech audio (frames=%d, vad_ms=%d, vad_max_run=%d, rms=%.0f)",
                            len(frames),
                            gate.speech_ms,
                            gate.max_run_ms,
                            onset_rms,
                        )
                        frames = []
                        continue
                    self._emit({"type": "speech_ended"})
                    if total < min_speech:
                        frames = []
                        self._emit({"type": "no_speech"})
                        continue
                    audio = np.concatenate(frames).astype(np.int16)
                    frames = []
                    try:
                        text = self._stt.transcribe(
                            audio,
                            sample_rate=self._cfg.sample_rate,
                            hotwords=self._hotwords(),
                        )
                    except TypeError:
                        text = self._stt.transcribe(audio, sample_rate=self._cfg.sample_rate)
                    except Exception as exc:  # noqa: BLE001
                        log.exception("transcription failed")
                        self._emit({"type": "error", "message": f"transcription failed: {exc}"})
                        self._emit({"type": "no_speech"})
                        continue
                    text = text.strip()
                    if text:
                        log.info("transcript (%d chars, barge_in=%s)", len(text), barge_in)
                        self._emit({"type": "transcript", "text": text, "barge_in": barge_in})
                    else:
                        self._emit({"type": "no_speech"})
        finally:
            self._capture.close()
