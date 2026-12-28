"""Speech recognition: Hex local API (preferred) and faster-whisper fallback."""

from __future__ import annotations

import io
import json
import logging
import os
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
import wave
from pathlib import Path
from typing import Any

import numpy as np

from .config import env_setting

log = logging.getLogger(__name__)

_JUNK = {
    "you",
    "thank you.",
    "thanks for watching.",
    "bye.",
    "welcome again.",
    "subtitles by the amara.org community",
}

_VOCAB_LOCK = threading.Lock()


def normalize_audio(audio_s16: np.ndarray) -> np.ndarray:
    """Convert int16 audio to float32 and lift quiet recordings toward full scale."""
    audio = audio_s16.astype(np.float32) / 32768.0
    if audio.size == 0:
        return audio
    peak = float(np.max(np.abs(audio)))
    if peak > 1e-4:
        audio = audio / peak * 0.95
    return audio


def to_wav_bytes(audio_s16: np.ndarray, sample_rate: int = 16000) -> bytes:
    """Encode int16 mono audio as a normalized 16-bit WAV for Hex."""
    audio = normalize_audio(audio_s16)
    pcm = np.clip(np.rint(audio * 32767.0), -32768, 32767).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(pcm.tobytes())
    return buf.getvalue()


def hex_data_dir() -> Path:
    override = env_setting("AI_TALKS_HEX_DATA_DIR")
    if override:
        return Path(override).expanduser()
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "hex"
    if os.name == "nt":
        return Path(os.environ.get("APPDATA", str(Path.home() / "AppData" / "Roaming"))) / "hex"
    xdg = os.environ.get("XDG_DATA_HOME")
    base = Path(xdg).expanduser() if xdg else Path.home() / ".local" / "share"
    return base / "hex"


def hex_discovery_path() -> Path:
    return hex_data_dir() / "local-api.json"


def _hex_healthy(timeout: float = 1.0) -> bool:
    """True when Hex's local API discovery file exists and its health check answers."""
    try:
        data = json.loads(hex_discovery_path().read_text(encoding="utf-8"))
        port = int(data["port"])
        token = str(data["token"])
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/health",
            headers={"Authorization": f"Bearer {token}"},
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return 200 <= getattr(resp, "status", 200) < 300
    except Exception:  # noqa: BLE001
        return False


def _resolve_hex_executable() -> str | None:
    binary = _hex_binary()
    path = Path(binary)
    if path.is_absolute():
        return str(path) if path.exists() else None
    found = shutil.which(binary)
    if found:
        return found
    if sys.platform == "win32" and path.exists():
        return str(path)
    return None


def ensure_hex_running(cfg: Any, timeout: float = 6.0) -> bool:
    """Optionally start the Hex service in the background when voice mode begins.

    Off by default so quitting Hex sticks; users opt in with
    AI_TALKS_HEX_AUTOSTART=1. When Hex is not running, the engine keeps working
    through the faster-whisper fallback.
    """
    backend = str(getattr(cfg, "stt_backend", "auto") or "auto").strip().lower()
    if backend == "whisper":
        return False
    if not bool(getattr(cfg, "hex_autostart", False)):
        return False
    if _hex_healthy():
        log.info("Hex speech recognition is already running")
        return True
    binary = _resolve_hex_executable()
    if not binary:
        log.warning("Hex is not installed or not on PATH; speech recognition will use faster-whisper")
        return False
    try:
        if sys.platform == "win32":
            subprocess.Popen(
                [binary, "start"],
                # Hex outlives the engine. In the program folder it would keep Windows from deleting it.
                cwd=os.path.expanduser("~"),
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        elif sys.platform.startswith("linux"):
            started = False
            if shutil.which("systemctl"):
                result = subprocess.run(
                    ["systemctl", "--user", "start", "hex.service"],
                    capture_output=True,
                    timeout=5,
                    check=False,
                )
                started = result.returncode == 0
            if not started:
                subprocess.Popen(
                    [binary, "service"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    start_new_session=True,
                )
        else:
            subprocess.Popen(
                [binary, "service"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
    except Exception as exc:  # noqa: BLE001
        log.warning("could not start Hex: %s", exc)
        return False
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        time.sleep(0.25)
        if _hex_healthy(timeout=0.5):
            log.info("Hex speech recognition started in the background")
            return True
    log.warning(
        "Hex did not answer within %.1fs; speech recognition will use faster-whisper for now",
        timeout,
    )
    return False


class WhisperSTT:
    def __init__(self, model_name: str = "small.en", device: str = "cpu", compute_type: str = "int8"):
        self._model_name = model_name
        self._device = device
        self._compute_type = compute_type
        self._model = None
        self._lock = threading.Lock()

    def _ensure_loaded(self):
        if self._model is None:
            with self._lock:
                if self._model is None:
                    from faster_whisper import WhisperModel

                    log.info("loading Whisper model %s", self._model_name)
                    self._model = WhisperModel(
                        self._model_name, device=self._device, compute_type=self._compute_type
                    )
        return self._model

    def warmup(self) -> None:
        try:
            self._ensure_loaded()
        except Exception:
            log.exception("Whisper warmup failed")

    def transcribe(
        self,
        audio_s16: np.ndarray,
        sample_rate: int = 16000,
        hotwords: str | None = None,
    ) -> str:
        if audio_s16.size == 0:
            return ""
        model = self._ensure_loaded()
        audio = normalize_audio(audio_s16)
        kwargs = {}
        if hotwords:
            kwargs["hotwords"] = hotwords
        segments, _info = model.transcribe(
            audio,
            language="en",
            beam_size=5,
            vad_filter=False,
            condition_on_previous_text=False,
            no_speech_threshold=0.6,
            **kwargs,
        )
        text = " ".join(seg.text.strip() for seg in segments).strip()
        if text.lower() in _JUNK:
            return ""
        return text


class HexSTT:
    """Transcribe through the local Hex app or service API."""

    def __init__(
        self,
        model_name: str = "parakeet_unified_en",
        language: str = "en",
        timeout: float = 30.0,
    ):
        self._model_name = model_name
        self._language = language
        self._timeout = timeout

    def _discover(self) -> tuple[int, str]:
        path = hex_discovery_path()
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            port = int(data["port"])
            token = str(data["token"])
        except (OSError, ValueError, KeyError) as exc:
            raise RuntimeError(f"Hex local API unavailable at {path}: {exc}") from exc
        return port, token

    def warmup(self) -> None:
        try:
            port, token = self._discover()
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/health",
                headers={"Authorization": f"Bearer {token}"},
            )
            with urllib.request.urlopen(req, timeout=2) as resp:
                resp.read(256)
            log.info("Hex speech recognition ready (model %s)", self._model_name)
        except Exception as exc:  # noqa: BLE001
            log.warning("Hex speech recognition is not ready: %s", exc)

    def transcribe(
        self,
        audio_s16: np.ndarray,
        sample_rate: int = 16000,
        hotwords: str | None = None,
    ) -> str:
        del hotwords  # Hex uses its own vocabulary list.
        if audio_s16.size == 0:
            return ""
        body = to_wav_bytes(audio_s16, sample_rate)
        port, token = self._discover()
        query = urllib.parse.urlencode(
            {"model": self._model_name, "language": self._language}
        )
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/transcriptions?{query}",
            data=body,
            method="POST",
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "audio/wav",
                "Content-Length": str(len(body)),
            },
        )
        with urllib.request.urlopen(req, timeout=self._timeout) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        text = str(payload.get("transcript", "")).strip()
        if text.lower() in _JUNK:
            return ""
        return text


class HybridSTT:
    """Try Hex first and fall back to Whisper when Hex is unavailable."""

    def __init__(self, primary: Any, fallback: Any):
        self._primary = primary
        self._fallback = fallback

    def warmup(self) -> None:
        self._primary.warmup()

    def transcribe(
        self,
        audio_s16: np.ndarray,
        sample_rate: int = 16000,
        hotwords: str | None = None,
    ) -> str:
        try:
            return self._primary.transcribe(
                audio_s16, sample_rate=sample_rate, hotwords=hotwords
            )
        except Exception as exc:  # noqa: BLE001
            log.warning("Hex transcription failed; using Whisper: %s", exc)
            return self._fallback.transcribe(
                audio_s16, sample_rate=sample_rate, hotwords=hotwords
            )


def create_stt(cfg: Any) -> Any:
    backend = str(getattr(cfg, "stt_backend", "auto") or "auto").strip().lower()
    if backend == "whisper":
        return WhisperSTT(model_name=cfg.whisper_model)
    hex_stt = HexSTT(model_name=cfg.hex_model, language=cfg.hex_language)
    if backend == "hex":
        return hex_stt
    return HybridSTT(hex_stt, WhisperSTT(model_name=cfg.whisper_model))


def clean_vocabulary(terms: Any) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    if not isinstance(terms, (list, tuple)):
        return out
    for raw in terms:
        term = " ".join(str(raw).split())
        if len(term) < 2 or len(term) > 48:
            continue
        key = term.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(term)
        if len(out) >= 80:
            break
    return out


def vocabulary_from_hotwords(hotwords: str | None) -> list[str]:
    """Fallback for plugins that send only the hotwords prompt string."""
    if not hotwords:
        return []
    pieces: list[str] = []
    text = hotwords.replace("Voice coding assistant.", " ")
    for sentence in text.split("."):
        pieces.extend(part.strip() for part in sentence.split(","))
    return clean_vocabulary(pieces)


def _hex_binary() -> str:
    override = env_setting("AI_TALKS_HEX_BIN")
    if override:
        return override
    if sys.platform == "win32":
        appdata = os.environ.get("APPDATA")
        if appdata:
            candidate = Path(appdata) / "hex" / "bin" / "hex.com"
            if candidate.exists():
                return str(candidate)
    return "hex"


def _run_hex(*args: str, timeout: float = 8.0) -> dict | None:
    binary = _hex_binary()
    try:
        result = subprocess.run(
            [binary, *args],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        log.warning("hex %s failed: %s", " ".join(args[:2]), exc)
        return None
    if result.returncode != 0:
        log.warning(
            "hex %s exited %s: %s",
            " ".join(args[:2]),
            result.returncode,
            (result.stderr or result.stdout).strip()[:200],
        )
        return None
    try:
        return json.loads(result.stdout)
    except ValueError:
        return None


def sync_hex_vocabulary(terms: Any, state_path: Path) -> None:
    """Make Hex's vocabulary hold the current project terms."""
    desired = clean_vocabulary(terms)
    if not desired:
        return
    with _VOCAB_LOCK:
        reply = _run_hex("vocabulary", "list", "--json")
        if reply is None:
            return
        entries = reply.get("entries")
        existing = {
            str(entry.get("term", "")).strip().lower()
            for entry in (entries if isinstance(entries, list) else [])
            if isinstance(entry, dict)
        }
        try:
            managed_raw = json.loads(state_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            managed_raw = []
        managed = clean_vocabulary(managed_raw)
        desired_lower = {term.lower() for term in desired}
        for old in managed:
            if old.lower() not in desired_lower and old.lower() in existing:
                if _run_hex("vocabulary", "remove", "--json", old) is not None:
                    existing.discard(old.lower())
        added = 0
        for term in desired:
            if term.lower() in existing:
                continue
            if _run_hex("vocabulary", "add", "--json", term) is not None:
                existing.add(term.lower())
                added += 1
        try:
            state_path.parent.mkdir(parents=True, exist_ok=True)
            state_path.write_text(json.dumps(desired), encoding="utf-8")
        except OSError:
            pass
        log.info("Hex vocabulary synced: %d terms, %d added", len(desired), added)
