"""Run at the end of setup: prove that the voice libraries and models work on this computer."""

from __future__ import annotations

import sys

from .config import load_config


def main() -> int:
    cfg = load_config()
    try:
        import faster_whisper  # noqa: F401
        from kokoro_onnx import Kokoro

        if sys.platform == "win32":
            import sounddevice  # noqa: F401

        kokoro = Kokoro(str(cfg.model_path), str(cfg.voices_path))
        audio, _rate = kokoro.create("Ready.", voice=cfg.tts_voice, speed=cfg.tts_speed, lang="en-us")
        if not len(audio):
            raise RuntimeError("the voice model made no sound")
    except Exception as exc:  # noqa: BLE001
        print(f"error: the voice engine cannot speak on this computer: {exc}", file=sys.stderr)
        print(f"If a model file in {cfg.model_path.parent} is damaged, delete it and install again.", file=sys.stderr)
        return 1
    print("voice check ok")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
