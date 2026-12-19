"""Speech gate and Silero VAD tests."""

from __future__ import annotations

import os
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

from voice_talk.vad import FRAME_MS, UtteranceGate

MODEL = Path(
    os.environ.get(
        "VOICE_TALK_SILERO_MODEL",
        Path.home() / ".local" / "share" / "voice-talk" / "models" / "silero_vad.onnx",
    )
)


class TestUtteranceGate(unittest.TestCase):
    def setUp(self):
        self.gate = UtteranceGate(threshold=0.35, confirm_ms=192, min_run_ms=128)

    def test_noise_probabilities_never_confirm(self):
        for _ in range(100):
            self.assertFalse(self.gate.add([0.02, 0.17, 0.01]))
        self.assertFalse(self.gate.confirmed)
        self.assertEqual(self.gate.speech_ms, 0)

    def test_isolated_spikes_do_not_confirm(self):
        for _ in range(10):
            self.assertFalse(self.gate.add([0.1, 0.9, 0.9, 0.1]))
        self.assertFalse(self.gate.confirmed)
        self.assertLess(self.gate.max_run_ms, 128)

    def test_continuous_speech_confirms(self):
        self.assertFalse(self.gate.add([0.9, 0.9, 0.9, 0.9]))
        self.assertTrue(self.gate.add([0.9, 0.9]))
        self.assertTrue(self.gate.confirmed)
        self.assertEqual(self.gate.speech_ms, 192)
        self.assertEqual(self.gate.max_run_ms, 192)

    def test_reset_clears_state(self):
        self.gate.add([0.9, 0.9, 0.9, 0.9, 0.9, 0.9])
        self.assertTrue(self.gate.confirmed)
        self.gate.reset()
        self.assertFalse(self.gate.confirmed)
        self.assertEqual(self.gate.speech_ms, 0)
        self.assertEqual(self.gate.frames, 0)

    def test_frame_duration_is_32ms(self):
        self.assertEqual(FRAME_MS, 32)


@unittest.skipUnless(MODEL.exists(), "Silero VAD model not installed")
class TestSileroVAD(unittest.TestCase):
    def test_silence_and_noise_are_not_speech(self):
        from voice_talk.vad import SileroVAD

        rng = np.random.default_rng(7)
        clips = {
            "silence": np.zeros(16000, dtype=np.int16),
            "white": np.clip(rng.normal(0, 1500, 16000), -32768, 32767).astype(np.int16),
        }
        t = np.arange(16000) / 16000.0
        clips["rumble"] = np.clip(
            3000 * np.sin(2 * np.pi * 80 * t) + rng.normal(0, 200, 16000), -32768, 32767
        ).astype(np.int16)
        clicks = np.zeros(16000, dtype=np.int16)
        for at in range(1000, 14000, 900):
            clicks[at : at + 60] = rng.normal(0, 6000, 60)
        clips["clicks"] = np.clip(clicks, -32768, 32767).astype(np.int16)

        for name, clip in clips.items():
            with self.subTest(name=name):
                vad = SileroVAD(MODEL)
                gate = UtteranceGate()
                for index in range(0, len(clip), 1600):
                    gate.add(vad.process(clip[index : index + 1600]))
                self.assertFalse(gate.confirmed, f"{name} should not confirm as speech")

    @unittest.skipUnless(
        os.environ.get("VOICE_TALK_TEST_SPEECH_WAV"), "no speech wav fixture provided"
    )
    def test_real_speech_confirms(self):
        import wave

        from voice_talk.vad import SileroVAD

        path = os.environ["VOICE_TALK_TEST_SPEECH_WAV"]
        with wave.open(path, "rb") as wav:
            data = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2")
        vad = SileroVAD(MODEL)
        gate = UtteranceGate()
        for index in range(0, len(data), 1600):
            gate.add(vad.process(data[index : index + 1600]))
        self.assertTrue(gate.confirmed)


if __name__ == "__main__":
    unittest.main()
