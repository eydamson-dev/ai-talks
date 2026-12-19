"""Speech-recognition helper tests."""

from __future__ import annotations

import unittest

import numpy as np

from voice_talk.stt import normalize_audio


class TestNormalizeAudio(unittest.TestCase):
    def test_lifts_quiet_audio_to_full_scale(self):
        audio = np.array([0, 100, -50], dtype=np.int16)
        norm = normalize_audio(audio)
        self.assertAlmostEqual(float(np.max(np.abs(norm))), 0.95, places=4)

    def test_handles_empty_audio(self):
        self.assertEqual(normalize_audio(np.array([], dtype=np.int16)).size, 0)

    def test_keeps_silence_silent(self):
        self.assertTrue(np.all(normalize_audio(np.zeros(100, dtype=np.int16)) == 0))


if __name__ == "__main__":
    unittest.main()
