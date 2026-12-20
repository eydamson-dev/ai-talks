"""Audio helper tests."""

from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest import mock

from ai_talks.audio import ensure_echo_cancel
from ai_talks.config import load_config


class TestEchoCancel(unittest.TestCase):
    def test_reuses_a_module_from_the_earlier_voice_talk_names(self):
        cfg = load_config()
        module_line = (
            "42\tmodule-echo-cancel\t"
            "source_name=voice_talk_source sink_name=voice_talk_sink"
        )

        def fake_run(args, timeout=5.0):
            if args[:3] == ["pactl", "list", "short"]:
                return SimpleNamespace(returncode=0, stdout=module_line + "\n", stderr="")
            raise AssertionError(f"unexpected command: {args}")

        with mock.patch("ai_talks.audio._run", side_effect=fake_run):
            echo = ensure_echo_cancel(cfg)
        self.assertTrue(echo.active)
        self.assertEqual(echo.source, "voice_talk_source")
        self.assertEqual(echo.sink, "voice_talk_sink")
        self.assertEqual(echo.module_id, "42")


if __name__ == "__main__":
    unittest.main()
