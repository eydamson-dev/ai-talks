"""Playback guard timing tests."""

from __future__ import annotations

import unittest

from ai_talks.playback import GUARD_REARM_GAP_S, next_playing_since


class TestNextPlayingSince(unittest.TestCase):
    def test_first_playback_arms_the_guard(self):
        self.assertEqual(next_playing_since(10.0, 0.0, 0.0), 10.0)

    def test_back_to_back_sentences_keep_the_original_start(self):
        since = next_playing_since(10.0, 0.0, 0.0)
        self.assertEqual(next_playing_since(11.0, since, 10.95), 10.0)

    def test_a_real_pause_rearms_the_guard(self):
        since = next_playing_since(10.0, 0.0, 0.0)
        end = 12.0
        now = end + GUARD_REARM_GAP_S + 0.1
        self.assertEqual(next_playing_since(now, since, end), now)


if __name__ == "__main__":
    unittest.main()
