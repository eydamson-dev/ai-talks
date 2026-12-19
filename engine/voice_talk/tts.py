"""Kokoro TTS wrapper."""

from __future__ import annotations

import logging
import threading

import numpy as np

log = logging.getLogger(__name__)


class KokoroTTS:
    def __init__(self, model_path: str, voices_path: str, voice: str = "af_heart", speed: float = 1.0):
        self._model_path = model_path
        self._voices_path = voices_path
        self._voice = voice
        self._speed = speed
        self._kokoro = None
        self._lock = threading.Lock()

    def _ensure_loaded(self):
        if self._kokoro is None:
            with self._lock:
                if self._kokoro is None:
                    from kokoro_onnx import Kokoro

                    log.info("loading Kokoro model from %s", self._model_path)
                    self._kokoro = Kokoro(self._model_path, self._voices_path)
        return self._kokoro

    def warmup(self) -> None:
        """Load the model and run it once, so the first real sentence is not the slow one."""
        try:
            self.synthesize("Ready.")
        except Exception:
            log.exception("Kokoro warmup failed")

    def synthesize(self, text: str) -> tuple[np.ndarray, int]:
        """Return (float samples, sample_rate)."""
        kokoro = self._ensure_loaded()
        samples, sample_rate = kokoro.create(
            text, voice=self._voice, speed=self._speed, lang="en-us"
        )
        return np.asarray(samples), int(sample_rate)
