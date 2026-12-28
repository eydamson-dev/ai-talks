"""Paths and environment configuration for the AI Talks engine."""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping


def _home() -> Path:
    return Path.home()


def env_setting(name: str) -> str | None:
    """Read an AI_TALKS_* setting, falling back to its earlier VOICE_TALK_* name."""
    if name in os.environ:
        return os.environ[name]
    if name.startswith("AI_TALKS_"):
        legacy = "VOICE_TALK_" + name[len("AI_TALKS_") :]
        return os.environ.get(legacy)
    return None


def default_data_dir(
    platform_name: str | None = None, env: Mapping[str, str] | None = None
) -> Path:
    """Where data, models and logs live. Overridden by AI_TALKS_DATA_DIR."""
    platform_name = platform_name or sys.platform
    env = os.environ if env is None else env
    if platform_name == "win32":
        base = env.get("LOCALAPPDATA")
        if base:
            return Path(base) / "ai-talks"
        return _home() / "AppData" / "Local" / "ai-talks"
    return _home() / ".local" / "share" / "ai-talks"


def default_runtime_dir(
    data_dir: Path, platform_name: str | None = None, env: Mapping[str, str] | None = None
) -> Path:
    """Where the daemon's socket or loopback state file lives."""
    platform_name = platform_name or sys.platform
    env = os.environ if env is None else env
    if platform_name == "win32":
        return data_dir / "run"
    base = env.get("XDG_RUNTIME_DIR") or f"/tmp/ai-talks-{os.getuid()}"
    return Path(base) / "ai-talks"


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
    hex_autostart: bool = False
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
    barge_in_guard_ms: int = 400
    barge_in_threshold_factor: float = 1.1
    vad_min_threshold: float = 100.0
    vad_noise_factor: float = 3.0
    echo_source_name: str = "ai_talks_source"
    echo_sink_name: str = "ai_talks_sink"
    idle_exit_seconds: float = 15.0


def load_config() -> Config:
    platform_name = sys.platform

    def env_str(name: str, default: str) -> str:
        value = env_setting(name)
        return default if value is None else value

    data_dir = Path(env_str("AI_TALKS_DATA_DIR", str(default_data_dir(platform_name))))
    runtime_dir = Path(
        env_str("AI_TALKS_RUNTIME_DIR", str(default_runtime_dir(data_dir, platform_name)))
    )
    transport = "tcp" if platform_name == "win32" else "unix"
    socket_path = Path(env_str("AI_TALKS_SOCKET", str(runtime_dir / "engine.sock")))
    state_path = Path(env_str("AI_TALKS_STATE", str(runtime_dir / "engine.json")))

    def env_float(name: str, default: float) -> float:
        value = env_setting(name)
        if value is None:
            return default
        try:
            return float(value)
        except ValueError:
            return default

    def env_int(name: str, default: int) -> int:
        value = env_setting(name)
        if value is None:
            return default
        try:
            return int(value)
        except ValueError:
            return default

    def env_bool(name: str, default: bool) -> bool:
        value = env_setting(name)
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
        model_path=Path(env_str("AI_TALKS_KOKORO_MODEL", str(data_dir / "models" / "kokoro-v1.0.onnx"))),
        voices_path=Path(env_str("AI_TALKS_KOKORO_VOICES", str(data_dir / "models" / "voices-v1.0.bin"))),
        whisper_model=env_str("AI_TALKS_WHISPER_MODEL", "small.en"),
        stt_backend=env_str("AI_TALKS_STT_BACKEND", "auto"),
        hex_model=env_str("AI_TALKS_HEX_MODEL", "parakeet_unified_en"),
        hex_language=env_str("AI_TALKS_HEX_LANGUAGE", "en"),
        hex_vocabulary_sync=env_bool("AI_TALKS_HEX_VOCABULARY", True),
        hex_autostart=env_bool("AI_TALKS_HEX_AUTOSTART", False),
        silero_model_path=Path(
            env_str("AI_TALKS_SILERO_MODEL", str(data_dir / "models" / "silero_vad.onnx"))
        ),
        speech_threshold=env_float("AI_TALKS_SPEECH_THRESHOLD", 0.35),
        speech_confirm_ms=env_int("AI_TALKS_SPEECH_CONFIRM_MS", 192),
        speech_min_run_ms=env_int("AI_TALKS_SPEECH_MIN_RUN_MS", 128),
        tts_voice=env_str("AI_TALKS_VOICE", "af_heart"),
        tts_speed=env_float("AI_TALKS_SPEED", 1.0),
        end_silence_ms=env_int("AI_TALKS_END_SILENCE_MS", 1500),
        min_speech_ms=env_int("AI_TALKS_MIN_SPEECH_MS", 350),
        max_utterance_ms=env_int("AI_TALKS_MAX_UTTERANCE_MS", 60000),
        barge_in_frames=env_int("AI_TALKS_BARGE_IN_FRAMES", 3),
        barge_in_guard_ms=env_int("AI_TALKS_BARGE_IN_GUARD_MS", 400),
        barge_in_threshold_factor=env_float("AI_TALKS_BARGE_IN_THRESHOLD_FACTOR", 1.1),
        vad_min_threshold=env_float("AI_TALKS_VAD_MIN", 100.0),
        vad_noise_factor=env_float("AI_TALKS_VAD_NOISE_FACTOR", 3.0),
        idle_exit_seconds=env_float("AI_TALKS_IDLE_EXIT_SECONDS", 15.0),
    )
