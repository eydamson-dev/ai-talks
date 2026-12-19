"""Run the Voice Talk engine daemon: python -m voice_talk."""

from __future__ import annotations

import logging
import logging.handlers
import os
import sys
from pathlib import Path

from .config import load_config
from .daemon import main


def setup_logging() -> None:
    cfg = load_config()
    cfg.log_dir.mkdir(parents=True, exist_ok=True)
    log_file = cfg.log_dir / "engine.log"
    handlers: list[logging.Handler] = [
        logging.handlers.RotatingFileHandler(
            log_file, maxBytes=1_000_000, backupCount=2, encoding="utf-8"
        )
    ]
    if os.environ.get("VOICE_TALK_LOG_STDERR") == "1" or sys.stderr.isatty():
        handlers.append(logging.StreamHandler(sys.stderr))
    logging.basicConfig(
        level=os.environ.get("VOICE_TALK_LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        handlers=handlers,
    )


if __name__ == "__main__":
    setup_logging()
    raise SystemExit(main())
