"""Configuration defaults tests."""

from __future__ import annotations

import os
import unittest
from unittest import mock

from voice_talk.config import default_data_dir, default_runtime_dir, load_config


class TestConfig(unittest.TestCase):
    def test_end_silence_defaults_to_1_5_seconds(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("VOICE_TALK_END_SILENCE_MS", None)
            cfg = load_config()
            self.assertEqual(cfg.end_silence_ms, 1500)
            self.assertLessEqual(cfg.vad_min_threshold, 160.0)

    def test_hex_stt_settings(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            for name in (
                "VOICE_TALK_STT_BACKEND",
                "VOICE_TALK_HEX_MODEL",
                "VOICE_TALK_HEX_LANGUAGE",
                "VOICE_TALK_HEX_VOCABULARY",
            ):
                os.environ.pop(name, None)
            cfg = load_config()
            self.assertEqual(cfg.stt_backend, "auto")
            self.assertEqual(cfg.hex_model, "parakeet_unified_en")
            self.assertEqual(cfg.hex_language, "en")
            self.assertTrue(cfg.hex_vocabulary_sync)
        with mock.patch.dict(os.environ, {"VOICE_TALK_HEX_VOCABULARY": "0"}):
            self.assertFalse(load_config().hex_vocabulary_sync)

    def test_windows_defaults_use_localappdata_and_tcp(self):
        data_dir = default_data_dir("win32", {"LOCALAPPDATA": "/win/local"})
        self.assertEqual(str(data_dir), "/win/local/ai-talks")
        self.assertEqual(
            str(default_runtime_dir(data_dir, "win32", {})),
            "/win/local/ai-talks/run",
        )
        with mock.patch.dict(
            os.environ, {"LOCALAPPDATA": "/win/local"}, clear=False
        ), mock.patch("voice_talk.config.sys.platform", "win32"):
            for name in (
                "VOICE_TALK_DATA_DIR",
                "VOICE_TALK_RUNTIME_DIR",
                "VOICE_TALK_SOCKET",
                "VOICE_TALK_STATE",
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
            {"XDG_RUNTIME_DIR": "/run/user/1000", "VOICE_TALK_HOME": ""},
            clear=False,
        ), mock.patch("voice_talk.config.sys.platform", "linux"):
            for name in (
                "VOICE_TALK_DATA_DIR",
                "VOICE_TALK_RUNTIME_DIR",
                "VOICE_TALK_SOCKET",
                "VOICE_TALK_STATE",
            ):
                os.environ.pop(name, None)
            cfg = load_config()
            self.assertEqual(cfg.transport, "unix")
            self.assertTrue(str(cfg.socket_path).endswith("/voice-talk/engine.sock"))


if __name__ == "__main__":
    unittest.main()
