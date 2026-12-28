"""Audio helpers: PipeWire/PulseAudio on Linux, sounddevice capture on Windows."""

from __future__ import annotations

import logging
import subprocess
import sys
from dataclasses import dataclass

import numpy as np

from .config import Config

log = logging.getLogger(__name__)


def _run(args: list[str], timeout: float = 5.0) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        args, capture_output=True, text=True, timeout=timeout, check=False
    )


def default_source() -> str | None:
    try:
        res = _run(["pactl", "get-default-source"])
    except (OSError, subprocess.TimeoutExpired):
        return None
    if res.returncode != 0:
        return None
    value = res.stdout.strip()
    return value or None


def default_sink() -> str | None:
    try:
        res = _run(["pactl", "get-default-sink"])
    except (OSError, subprocess.TimeoutExpired):
        return None
    if res.returncode != 0:
        return None
    value = res.stdout.strip()
    return value or None


@dataclass
class EchoCancel:
    active: bool
    source: str
    sink: str | None
    module_id: str | None
    owned: bool


@dataclass
class _FoundModule:
    module_id: str
    source: str
    sink: str
    source_master: str | None = None
    sink_master: str | None = None


def _find_echo_module(cfg: Config) -> _FoundModule | None:
    try:
        res = _run(["pactl", "list", "short", "modules"])
    except (OSError, subprocess.TimeoutExpired):
        return None
    if res.returncode != 0:
        return None
    # Reuse a module left by an older release under the voice_talk_* names too.
    accepted = {cfg.echo_source_name, "voice_talk_source"}
    for line in res.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) < 3 or parts[1] != "module-echo-cancel":
            continue
        source = None
        sink = None
        source_master = None
        sink_master = None
        for arg in parts[2].split():
            if arg.startswith("source_name="):
                source = arg.split("=", 1)[1]
            elif arg.startswith("sink_name="):
                sink = arg.split("=", 1)[1]
            elif arg.startswith("source_master="):
                source_master = arg.split("=", 1)[1]
            elif arg.startswith("sink_master="):
                sink_master = arg.split("=", 1)[1]
        if source in accepted:
            return _FoundModule(
                module_id=parts[0].strip(),
                source=source,
                sink=sink or cfg.echo_sink_name,
                source_master=source_master,
                sink_master=sink_master,
            )
    return None


def _is_stale(existing: _FoundModule, src_master: str | None, sink_master: str | None) -> bool:
    """A module attached to devices other than the current defaults cancels the wrong mic."""
    if existing.source_master and src_master and existing.source_master != src_master:
        return True
    if existing.sink_master and sink_master and existing.sink_master != sink_master:
        return True
    return False


def _source_exists(name: str) -> bool:
    try:
        res = _run(["pactl", "list", "short", "sources"])
    except (OSError, subprocess.TimeoutExpired):
        return False
    if res.returncode != 0:
        return False
    for line in res.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) >= 2 and parts[1] == name:
            return True
    return False


def ensure_echo_cancel(cfg: Config) -> EchoCancel:
    """Make sure the ``ai_talks`` echo-cancel virtual source/sink exists."""
    if sys.platform == "win32":
        log.info(
            "echo cancellation is not available on Windows; using the default input device (headphones recommended)"
        )
        return EchoCancel(
            active=False,
            source="default",
            sink=None,
            module_id=None,
            owned=False,
        )
    src_master = default_source()
    sink_master = default_sink()
    existing = _find_echo_module(cfg)
    if existing and not _is_stale(existing, src_master, sink_master):
        log.info(
            "reusing echo-cancel module id=%s source=%s",
            existing.module_id,
            existing.source,
        )
        return EchoCancel(
            active=True,
            source=existing.source,
            sink=existing.sink,
            module_id=existing.module_id,
            owned=True,
        )
    if existing:
        log.info(
            "reloading echo-cancel module id=%s: source_master=%s (now %s), sink_master=%s (now %s)",
            existing.module_id,
            existing.source_master,
            src_master,
            existing.sink_master,
            sink_master,
        )
        _run(["pactl", "unload-module", existing.module_id])

    if not src_master or not sink_master:
        log.warning("no default audio devices; falling back to default source")
        return EchoCancel(
            active=False,
            source=src_master or "default",
            sink=None,
            module_id=None,
            owned=False,
        )

    try:
        res = _run(
            [
                "pactl",
                "load-module",
                "module-echo-cancel",
                f"source_name={cfg.echo_source_name}",
                f"sink_name={cfg.echo_sink_name}",
                f"source_master={src_master}",
                f"sink_master={sink_master}",
                "aec_method=webrtc",
            ]
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        log.warning("echo-cancel load failed: %s", exc)
        res = None

    if res is not None and res.returncode == 0:
        module_id = res.stdout.strip()
        if module_id.isdigit() and _source_exists(cfg.echo_source_name):
            log.info(
                "loaded echo-cancel module id=%s source=%s sink=%s",
                module_id,
                cfg.echo_source_name,
                cfg.echo_sink_name,
            )
            return EchoCancel(
                active=True,
                source=cfg.echo_source_name,
                sink=cfg.echo_sink_name,
                module_id=module_id,
                owned=True,
            )
        if module_id.isdigit():
            _run(["pactl", "unload-module", module_id])

    detail = ""
    if res is not None:
        detail = (res.stderr or res.stdout or "").strip()
    log.warning("echo-cancel unavailable (%s); recording from %s", detail, src_master)
    return EchoCancel(active=False, source=src_master, sink=None, module_id=None, owned=False)


def release_echo_cancel(ec: EchoCancel | None) -> None:
    if ec and ec.active and ec.owned and ec.module_id:
        try:
            _run(["pactl", "unload-module", ec.module_id])
            log.info("unloaded echo-cancel module id=%s", ec.module_id)
        except (OSError, subprocess.TimeoutExpired) as exc:
            log.warning("failed to unload echo-cancel module: %s", exc)


class AudioCapture:
    """Raw mono 16-bit capture from a PipeWire/PulseAudio source or the Windows default input."""

    def __init__(self, source: str, sample_rate: int = 16000, chunk_ms: int = 100):
        self.source = source
        self.sample_rate = sample_rate
        self.chunk_ms = chunk_ms
        self.chunk_samples = sample_rate * chunk_ms // 1000
        self.chunk_bytes = self.chunk_samples * 2
        self._proc: subprocess.Popen[bytes] | None = None
        self._stream = None

    def start(self) -> None:
        if sys.platform == "win32":
            # sounddevice is only required on Windows (see requirements.txt).
            import sounddevice as sd  # type: ignore[import-not-found]

            self._stream = sd.InputStream(
                samplerate=self.sample_rate,
                channels=1,
                dtype="int16",
                blocksize=self.chunk_samples,
            )
            self._stream.start()
            log.info("starting capture: Windows default input via sounddevice")
            return
        args = [
            "parecord",
            f"--device={self.source}",
            "--raw",
            "--format=s16le",
            f"--rate={self.sample_rate}",
            "--channels=1",
            "--latency-msec=50",
        ]
        log.info("starting capture: %s", " ".join(args))
        self._proc = subprocess.Popen(
            args,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            bufsize=0,
        )

    def read(self) -> np.ndarray | None:
        """Read one chunk of int16 samples, or None when capture ends."""
        if self._stream is not None:
            try:
                data, _overflowed = self._stream.read(self.chunk_samples)
            except Exception as exc:  # sounddevice raises PortAudioError
                log.warning("capture read failed: %s", exc)
                return None
            return np.asarray(data, dtype=np.int16).reshape(-1).copy()
        if self._proc is None or self._proc.stdout is None:
            return None
        data = bytearray()
        fd = self._proc.stdout
        while len(data) < self.chunk_bytes:
            part = fd.read(self.chunk_bytes - len(data))
            if not part:
                return None
            data.extend(part)
        return np.frombuffer(bytes(data), dtype=np.int16).copy()

    def close(self) -> None:
        stream = self._stream
        self._stream = None
        if stream is not None:
            try:
                stream.stop()
                stream.close()
            except Exception as exc:  # noqa: BLE001
                log.warning("capture close failed: %s", exc)
        proc = self._proc
        self._proc = None
        if proc is None:
            return
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=1.0)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=1.0)
        except OSError:
            pass

    def is_running(self) -> bool:
        if self._stream is not None:
            try:
                return bool(self._stream.active)
            except Exception:  # noqa: BLE001
                return False
        return self._proc is not None and self._proc.poll() is None
