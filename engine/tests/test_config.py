"""Configuration defaults tests."""

from __future__ import annotations

import os
import unittest
from unittest import mock

from ai_talks.config import default_data_dir, default_runtime_dir, load_config


class TestConfig(unittest.TestCase):
    def test_end_silence_defaults_to_1_5_seconds(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("AI_TALKS_END_SILENCE_MS", None)
            cfg = load_config()
            self.assertEqual(cfg.end_silence_ms, 1500)
            self.assertLessEqual(cfg.vad_min_threshold, 160.0)

    def test_earlier_voice_talk_names_still_apply(self):
        legacy = {
            "VOICE_TALK_DATA_DIR": "/legacy/data",
            "VOICE_TALK_VOICE": "am_michael",
            "VOICE_TALK_SPEED": "1.2",
            "VOICE_TALK_BARGE_IN_GUARD_MS": "650",
            "VOICE_TALK_HEX_VOCABULARY": "0",
        }
        with mock.patch.dict(os.environ, legacy, clear=False):
            for name in (
                "AI_TALKS_DATA_DIR",
                "AI_TALKS_VOICE",
                "AI_TALKS_SPEED",
                "AI_TALKS_BARGE_IN_GUARD_MS",
                "AI_TALKS_HEX_VOCABULARY",
            ):
                os.environ.pop(name, None)
            cfg = load_config()
            self.assertEqual(str(cfg.data_dir), "/legacy/data")
            self.assertEqual(cfg.tts_voice, "am_michael")
            self.assertEqual(cfg.tts_speed, 1.2)
            self.assertEqual(cfg.barge_in_guard_ms, 650)
            self.assertFalse(cfg.hex_vocabulary_sync)
        with mock.patch.dict(
            os.environ,
            {"AI_TALKS_VOICE": "bf_emma", "VOICE_TALK_VOICE": "am_michael"},
            clear=False,
        ):
            self.assertEqual(load_config().tts_voice, "bf_emma")

    def test_hex_stt_settings(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            for name in (
                "AI_TALKS_STT_BACKEND",
                "AI_TALKS_HEX_MODEL",
                "AI_TALKS_HEX_LANGUAGE",
                "AI_TALKS_HEX_VOCABULARY",
                "AI_TALKS_HEX_AUTOSTART",
            ):
                os.environ.pop(name, None)
            cfg = load_config()
            self.assertEqual(cfg.stt_backend, "auto")
            self.assertEqual(cfg.hex_model, "parakeet_unified_en")
            self.assertEqual(cfg.hex_language, "en")
            self.assertTrue(cfg.hex_vocabulary_sync)
            self.assertFalse(cfg.hex_autostart)
        with mock.patch.dict(os.environ, {"AI_TALKS_HEX_VOCABULARY": "0"}):
            self.assertFalse(load_config().hex_vocabulary_sync)
        with mock.patch.dict(os.environ, {"AI_TALKS_HEX_AUTOSTART": "1"}):
            self.assertTrue(load_config().hex_autostart)

    def test_windows_defaults_use_localappdata_and_tcp(self):
        data_dir = default_data_dir("win32", {"LOCALAPPDATA": "/win/local"})
        self.assertEqual(str(data_dir), "/win/local/ai-talks")
        self.assertEqual(
            str(default_runtime_dir(data_dir, "win32", {})),
            "/win/local/ai-talks/run",
        )
        with mock.patch.dict(
            os.environ, {"LOCALAPPDATA": "/win/local"}, clear=False
        ), mock.patch("ai_talks.config.sys.platform", "win32"):
            for name in (
                "AI_TALKS_DATA_DIR",
                "AI_TALKS_RUNTIME_DIR",
                "AI_TALKS_SOCKET",
                "AI_TALKS_STATE",
            ):
                os.environ.pop(name, None)
            cfg = load_config()
            self.assertEqual(cfg.transport, "tcp")
            self.assertEqual(str(cfg.data_dir), "/win/local/ai-talks")
            self.assertEqual(str(cfg.runtime_dir), "/win/local/ai-talks/run")
            self.assertEqual(str(cfg.state_path), "/win/local/ai-talks/run/engine.json")

    def test_linux_defaults_use_xdg_runtime_and_unix(self):
        with mock.patch.dict(
            os.environ,
            {"XDG_RUNTIME_DIR": "/run/user/1000", "AI_TALKS_HOME": ""},
            clear=False,
        ), mock.patch("ai_talks.config.sys.platform", "linux"):
            for name in (
                "AI_TALKS_DATA_DIR",
                "AI_TALKS_RUNTIME_DIR",
                "AI_TALKS_SOCKET",
                "AI_TALKS_STATE",
            ):
                os.environ.pop(name, None)
            cfg = load_config()
            self.assertEqual(cfg.transport, "unix")
            self.assertTrue(str(cfg.socket_path).endswith("/ai-talks/engine.sock"))


if __name__ == "__main__":
    unittest.main()
