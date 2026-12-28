"""Listener barge-in guard tests with a fake microphone capture."""

from __future__ import annotations

import time
import unittest
from dataclasses import replace

import numpy as np

from ai_talks.config import load_config
from ai_talks.listener import Listener


class FakeCapture:
    def __init__(self, chunks):
        self._chunks = list(chunks)
        self.source = "fake"

    def start(self):
        pass

    def close(self):
        pass

    def read(self):
        if not self._chunks:
            return None
        return self._chunks.pop(0)


class FakeSTT:
    def __init__(self):
        self.calls = 0

    def warmup(self):
        pass

    def transcribe(self, audio, sample_rate=16000):
        self.calls += 1
        return "hello there"


class FakeVAD:
    available = True

    def __init__(self, probs=(0.95, 0.95, 0.95)):
        self.probs = list(probs)

    def reset(self):
        pass

    def process(self, chunk):
        return list(self.probs)


def chunk(amplitude):
    samples = np.full(1600, amplitude, dtype=np.int16)
    return samples


class TestListenerBargeIn(unittest.TestCase):
    def _run(self, chunks, busy, since_playing, vad=None):
        cfg = replace(
            load_config(),
            end_silence_ms=200,
            barge_in_guard_ms=800,
            barge_in_frames=3,
            min_speech_ms=100,
        )
        events = []
        barges = []
        stt = FakeSTT()
        listener = Listener(
            cfg,
            FakeCapture(chunks),
            stt,
            lambda: busy,
            lambda: since_playing,
            lambda: barges.append(time.monotonic()) or [],
            events.append,
            speech_vad=vad or FakeVAD(),
        )
        listener.run()
        return events, barges, stt

    def test_echo_burst_right_after_playback_start_is_ignored(self):
        chunks = [chunk(20)] * 5 + [chunk(1200)] * 5
        events, barges, _ = self._run(chunks, True, time.monotonic())
        self.assertFalse(any(e.get("type") == "barge_in" for e in events))
        self.assertEqual(barges, [])

    def test_real_speech_after_guard_triggers_barge_in(self):
        chunks = [chunk(20)] * 8 + [chunk(1200)] * 4
        events, barges, _ = self._run(chunks, True, time.monotonic() - 1.0)
        self.assertTrue(any(e.get("type") == "barge_in" for e in events))
        self.assertEqual(len(barges), 1)

    def test_normal_voice_during_playback_still_interrupts(self):
        # Measured normal speech onset while quiet: RMS 131-329.
        chunks = [chunk(20)] * 8 + [chunk(131)] * 4
        events, barges, _ = self._run(chunks, True, time.monotonic() - 1.0)
        self.assertTrue(any(e.get("type") == "barge_in" for e in events))
        self.assertEqual(len(barges), 1)

    def test_echo_leak_during_playback_does_not_barge_in(self):
        # With the echo-canceller on the current mic the leak is RMS ~6; RMS 105
        # is above the quiet threshold (100) but below the busy one (110).
        chunks = [chunk(20)] * 8 + [chunk(105)] * 4
        events, barges, _ = self._run(chunks, True, time.monotonic() - 1.0)
        self.assertFalse(any(e.get("type") == "barge_in" for e in events))
        self.assertEqual(barges, [])

    def test_short_glitch_during_playback_does_not_barge_in(self):
        # Two loud 100 ms frames: enough previously, not with 3 required.
        chunks = [chunk(20)] * 8 + [chunk(1200)] * 2 + [chunk(20)] * 3
        events, barges, _ = self._run(chunks, True, time.monotonic() - 1.0)
        self.assertFalse(any(e.get("type") == "barge_in" for e in events))
        self.assertEqual(barges, [])

    def test_non_voice_sound_is_ignored_completely(self):
        chunks = [chunk(20)] * 8 + [chunk(1200)] * 4 + [chunk(20)] * 4
        events, barges, stt = self._run(
            chunks, True, time.monotonic() - 1.0, vad=FakeVAD((0.05, 0.1, 0.02))
        )
        self.assertFalse(any(e.get("type") == "barge_in" for e in events))
        self.assertFalse(any(e.get("type") == "speech_started" for e in events))
        self.assertEqual(barges, [])
        self.assertEqual(stt.calls, 0)

    def test_non_voice_sound_idle_is_not_transcribed(self):
        chunks = [chunk(20)] * 8 + [chunk(1200)] * 4 + [chunk(20)] * 3
        events, _, stt = self._run(
            chunks, False, 0.0, vad=FakeVAD((0.02, 0.17, 0.01))
        )
        self.assertFalse(any(e.get("type") == "speech_started" for e in events))
        self.assertFalse(any(e.get("type") == "transcript" for e in events))
        self.assertEqual(stt.calls, 0)

    def test_confirmed_speech_is_transcribed_when_idle(self):
        chunks = [chunk(20)] * 8 + [chunk(1200)] * 4 + [chunk(20)] * 3
        events, _, stt = self._run(chunks, False, 0.0)
        self.assertTrue(any(e.get("type") == "speech_started" for e in events))
        self.assertTrue(any(e.get("type") == "transcript" for e in events))
        self.assertEqual(stt.calls, 1)


if __name__ == "__main__":
    unittest.main()
