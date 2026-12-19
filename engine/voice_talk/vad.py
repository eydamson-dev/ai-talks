"""Silero VAD speech detection and utterance confirmation gating."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

import numpy as np

log = logging.getLogger(__name__)

FRAME_SAMPLES = 512
CONTEXT_SAMPLES = 64
FRAME_MS = 32  # 512 samples at 16 kHz


class SileroVAD:
    """Small ONNX speech detector; all state is kept per instance."""

    def __init__(
        self,
        model_path: str | Path,
        threshold: float = 0.35,
        sample_rate: int = 16000,
    ):
        self._model_path = Path(model_path)
        self.threshold = threshold
        self._sample_rate = sample_rate
        self._session: Any = None
        self._load_error: Exception | None = None
        self.reset()

    @property
    def model_path(self) -> Path:
        return self._model_path

    @property
    def available(self) -> bool:
        return self._ensure_session() is not None

    def _ensure_session(self) -> Any:
        if self._session is not None:
            return self._session
        if self._load_error is not None:
            return None
        try:
            import onnxruntime as ort

            options = ort.SessionOptions()
            options.intra_op_num_threads = 1
            options.inter_op_num_threads = 1
            options.log_severity_level = 3
            self._session = ort.InferenceSession(
                str(self._model_path),
                sess_options=options,
                providers=["CPUExecutionProvider"],
            )
        except Exception as exc:  # noqa: BLE001
            self._load_error = exc
            log.warning("Silero VAD unavailable (%s): %s", self._model_path, exc)
        return self._session

    def reset(self) -> None:
        self._state = np.zeros((2, 1, 128), dtype=np.float32)
        self._context = np.zeros((1, CONTEXT_SAMPLES), dtype=np.float32)
        self._remainder = np.zeros(0, dtype=np.float32)

    def process(self, chunk_s16: np.ndarray) -> list[float]:
        """Feed int16 audio; return speech probabilities for complete 32 ms frames."""
        session = self._ensure_session()
        if session is None:
            return []
        samples = np.asarray(chunk_s16, dtype=np.float32).reshape(-1) / 32768.0
        data = np.concatenate([self._remainder, samples]) if self._remainder.size else samples
        frames = len(data) // FRAME_SAMPLES
        probs: list[float] = []
        sr = np.array(self._sample_rate, dtype=np.int64)
        for index in range(frames):
            frame = data[index * FRAME_SAMPLES : (index + 1) * FRAME_SAMPLES][None, :]
            feed = np.concatenate([self._context, frame], axis=1).astype(np.float32)
            output, self._state = session.run(
                None, {"input": feed, "state": self._state, "sr": sr}
            )
            self._context = feed[:, -CONTEXT_SAMPLES:]
            probs.append(float(output[0][0]))
        self._remainder = data[frames * FRAME_SAMPLES :]
        return probs


class UtteranceGate:
    """Track speech probabilities until real speech is confirmed."""

    def __init__(
        self,
        threshold: float = 0.35,
        confirm_ms: int = 192,
        min_run_ms: int = 128,
        frame_ms: int = FRAME_MS,
    ):
        self.threshold = threshold
        self.confirm_ms = confirm_ms
        self.min_run_ms = min_run_ms
        self.frame_ms = frame_ms
        self.reset()

    def reset(self) -> None:
        self.speech_ms = 0
        self.run_ms = 0
        self.max_run_ms = 0
        self.frames = 0
        self.confirmed = False

    def add(self, probs: Any) -> bool:
        for value in probs:
            prob = float(value)
            self.frames += 1
            if prob >= self.threshold:
                self.speech_ms += self.frame_ms
                self.run_ms += self.frame_ms
                if self.run_ms > self.max_run_ms:
                    self.max_run_ms = self.run_ms
            else:
                self.run_ms = 0
            if (
                not self.confirmed
                and self.speech_ms >= self.confirm_ms
                and self.max_run_ms >= self.min_run_ms
            ):
                self.confirmed = True
        return self.confirmed
