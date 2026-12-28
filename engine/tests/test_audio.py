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
            if args == ["pactl", "get-default-source"]:
                return SimpleNamespace(returncode=0, stdout="mic\n", stderr="")
            if args == ["pactl", "get-default-sink"]:
                return SimpleNamespace(returncode=0, stdout="speaker\n", stderr="")
            raise AssertionError(f"unexpected command: {args}")

        with mock.patch("ai_talks.audio._run", side_effect=fake_run):
            echo = ensure_echo_cancel(cfg)
        self.assertTrue(echo.active)
        self.assertEqual(echo.source, "voice_talk_source")
        self.assertEqual(echo.sink, "voice_talk_sink")
        self.assertEqual(echo.module_id, "42")

    def test_reloads_a_module_attached_to_a_previous_microphone(self):
        cfg = load_config()
        module_line = (
            "42\tmodule-echo-cancel\t"
            "source_name=ai_talks_source sink_name=ai_talks_sink "
            "source_master=old-mic sink_master=speaker"
        )
        calls = []

        def fake_run(args, timeout=5.0):
            calls.append(args)
            if args[:3] == ["pactl", "list", "short"] and args[3:] == ["modules"]:
                return SimpleNamespace(returncode=0, stdout=module_line + "\n", stderr="")
            if args == ["pactl", "get-default-source"]:
                return SimpleNamespace(returncode=0, stdout="new-mic\n", stderr="")
            if args == ["pactl", "get-default-sink"]:
                return SimpleNamespace(returncode=0, stdout="speaker\n", stderr="")
            if args[:3] == ["pactl", "list", "short"] and args[3:] == ["sources"]:
                return SimpleNamespace(returncode=0, stdout="1\tai_talks_source\tx\n", stderr="")
            if args[:2] == ["pactl", "load-module"]:
                return SimpleNamespace(returncode=0, stdout="99\n", stderr="")
            if args[:2] == ["pactl", "unload-module"]:
                return SimpleNamespace(returncode=0, stdout="", stderr="")
            raise AssertionError(f"unexpected command: {args}")

        with mock.patch("ai_talks.audio._run", side_effect=fake_run):
            echo = ensure_echo_cancel(cfg)
        self.assertTrue(echo.active)
        self.assertEqual(echo.module_id, "99")
        self.assertIn(["pactl", "unload-module", "42"], calls)
        load = next(call for call in calls if call[:2] == ["pactl", "load-module"])
        self.assertIn("source_master=new-mic", load)
        self.assertIn("sink_master=speaker", load)


if __name__ == "__main__":
    unittest.main()
