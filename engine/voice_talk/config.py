"""Paths and environment configuration for the AI Talks engine."""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping


def _home() -> Path:
    return Path.home()


def default_data_dir(
    platform_name: str | None = None, env: Mapping[str, str] | None = None
) -> Path:
    """Where data, models and logs live. Overridden by VOICE_TALK_DATA_DIR."""
    platform_name = platform_name or sys.platform
    env = os.environ if env is None else env
    if platform_name == "win32":
        base = env.get("LOCALAPPDATA")
        if base:
            return Path(base) / "ai-talks"
        return _home() / "AppData" / "Local" / "ai-talks"
    return _home() / ".local" / "share" / "voice-talk"


def default_runtime_dir(
    data_dir: Path, platform_name: str | None = None, env: Mapping[str, str] | None = None
) -> Path:
    """Where the daemon's socket or loopback state file lives."""
    platform_name = platform_name or sys.platform
    env = os.environ if env is None else env
    if platform_name == "win32":
        return data_dir / "run"
    base = env.get("XDG_RUNTIME_DIR") or f"/tmp/voice-talk-{os.getuid()}"
    return Path(base) / "voice-talk"


@dataclass(frozen=True)
class Config:
    data_dir: Path
    runtime_dir: Path
    socket_path: Path
    state_path: Path
    transport: str
    log_dir: Path
    model_path: Path
    voices_path: Path
    whisper_model: str
    tts_voice: str
    tts_speed: float
    stt_backend: str = "auto"
    hex_model: str = "parakeet_unified_en"
    hex_language: str = "en"
    hex_vocabulary_sync: bool = True
    hex_autostart: bool = True
    silero_model_path: Path | None = None
    speech_threshold: float = 0.35
    speech_confirm_ms: int = 192
    speech_min_run_ms: int = 128
    sample_rate: int = 16000
    chunk_ms: int = 100
    end_silence_ms: int = 1500
    min_speech_ms: int = 350
    max_utterance_ms: int = 60000
    pre_roll_chunks: int = 3
    start_frames: int = 2
    barge_in_frames: int = 3
    barge_in_guard_ms: int = 800
    vad_min_threshold: float = 100.0
    vad_noise_factor: float = 3.0
    echo_source_name: str = "voice_talk_source"
    echo_sink_name: str = "voice_talk_sink"
    idle_exit_seconds: float = 15.0


def load_config() -> Config:
    platform_name = sys.platform
    data_dir = Path(
        os.environ.get("VOICE_TALK_DATA_DIR", str(default_data_dir(platform_name)))
    )
    runtime_dir = Path(
        os.environ.get(
            "VOICE_TALK_RUNTIME_DIR", str(default_runtime_dir(data_dir, platform_name))
        )
    )
    transport = "tcp" if platform_name == "win32" else "unix"
    socket_path = Path(os.environ.get("VOICE_TALK_SOCKET", runtime_dir / "engine.sock"))
    state_path = Path(os.environ.get("VOICE_TALK_STATE", runtime_dir / "engine.json"))

    def env_float(name: str, default: float) -> float:
        try:
            return float(os.environ.get(name, default))
        except ValueError:
            return default

    def env_int(name: str, default: int) -> int:
        try:
            return int(os.environ.get(name, default))
        except ValueError:
            return default

    def env_bool(name: str, default: bool) -> bool:
        value = os.environ.get(name)
        if value is None:
            return default
        return value.strip().lower() not in {"0", "false", "no", "off"}

    return Config(
        data_dir=data_dir,
        runtime_dir=runtime_dir,
        socket_path=socket_path,
        state_path=state_path,
        transport=transport,
        log_dir=data_dir / "logs",
        model_path=Path(os.environ.get("VOICE_TALK_KOKORO_MODEL", data_dir / "models" / "kokoro-v1.0.onnx")),
        voices_path=Path(os.environ.get("VOICE_TALK_KOKORO_VOICES", data_dir / "models" / "voices-v1.0.bin")),
        whisper_model=os.environ.get("VOICE_TALK_WHISPER_MODEL", "small.en"),
        stt_backend=os.environ.get("VOICE_TALK_STT_BACKEND", "auto"),
        hex_model=os.environ.get("VOICE_TALK_HEX_MODEL", "parakeet_unified_en"),
        hex_language=os.environ.get("VOICE_TALK_HEX_LANGUAGE", "en"),
        hex_vocabulary_sync=env_bool("VOICE_TALK_HEX_VOCABULARY", True),
        hex_autostart=env_bool("VOICE_TALK_HEX_AUTOSTART", True),
        silero_model_path=Path(
            os.environ.get("VOICE_TALK_SILERO_MODEL", data_dir / "models" / "silero_vad.onnx")
        ),
        speech_threshold=env_float("VOICE_TALK_SPEECH_THRESHOLD", 0.35),
        speech_confirm_ms=env_int("VOICE_TALK_SPEECH_CONFIRM_MS", 192),
        speech_min_run_ms=env_int("VOICE_TALK_SPEECH_MIN_RUN_MS", 128),
        tts_voice=os.environ.get("VOICE_TALK_VOICE", "af_heart"),
        tts_speed=env_float("VOICE_TALK_SPEED", 1.0),
        end_silence_ms=env_int("VOICE_TALK_END_SILENCE_MS", 1500),
        min_speech_ms=env_int("VOICE_TALK_MIN_SPEECH_MS", 350),
        max_utterance_ms=env_int("VOICE_TALK_MAX_UTTERANCE_MS", 60000),
        barge_in_frames=env_int("VOICE_TALK_BARGE_IN_FRAMES", 3),
        barge_in_guard_ms=env_int("VOICE_TALK_BARGE_IN_GUARD_MS", 800),
        vad_min_threshold=env_float("VOICE_TALK_VAD_MIN", 100.0),
        vad_noise_factor=env_float("VOICE_TALK_VAD_NOISE_FACTOR", 3.0),
        idle_exit_seconds=env_float("VOICE_TALK_IDLE_EXIT_SECONDS", 15.0),
    )
