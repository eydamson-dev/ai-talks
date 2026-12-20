"""Tests for Hex speech recognition, fallback and vocabulary sync."""

from __future__ import annotations

import io
import json
import os
import tempfile
import threading
import unittest
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import numpy as np

from ai_talks.stt import (
    HexSTT,
    _hex_binary,
    ensure_hex_running,
    HybridSTT,
    WhisperSTT,
    clean_vocabulary,
    create_stt,
    hex_data_dir,
    sync_hex_vocabulary,
    to_wav_bytes,
    vocabulary_from_hotwords,
)


class TestWavEncoding(unittest.TestCase):
    def test_encodes_mono_16_bit_pcm(self):
        audio = np.array([0, 1000, -1000, 2000], dtype=np.int16)
        data = to_wav_bytes(audio, 16000)
        with wave.open(io.BytesIO(data), "rb") as wav:
            self.assertEqual(wav.getnchannels(), 1)
            self.assertEqual(wav.getsampwidth(), 2)
            self.assertEqual(wav.getframerate(), 16000)
            self.assertEqual(wav.getnframes(), 4)
            frames = np.frombuffer(wav.readframes(4), dtype="<i2")
        self.assertGreater(int(np.max(np.abs(frames))), 31000)
        self.assertEqual(int(np.max(np.abs(frames))), 31129)

    def test_silence_encodes_silence(self):
        data = to_wav_bytes(np.zeros(20, dtype=np.int16), 16000)
        with wave.open(io.BytesIO(data), "rb") as wav:
            self.assertEqual(np.frombuffer(wav.readframes(20), dtype="<i2").max(), 0)


class TestHexBinary(unittest.TestCase):
    def test_windows_falls_back_to_the_managed_install_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            candidate = Path(tmp) / "hex" / "bin" / "hex.com"
            candidate.parent.mkdir(parents=True)
            candidate.write_text("", encoding="utf-8")
            with mock.patch.dict(os.environ, {"APPDATA": tmp}, clear=False), mock.patch(
                "ai_talks.stt.sys.platform", "win32"
            ):
                os.environ.pop("AI_TALKS_HEX_BIN", None)
                self.assertEqual(_hex_binary(), str(candidate))

    def test_explicit_binary_override_wins(self):
        with mock.patch.dict(os.environ, {"AI_TALKS_HEX_BIN": "/custom/hex"}, clear=False):
            self.assertEqual(_hex_binary(), "/custom/hex")

    def test_earlier_voice_talk_overrides_still_apply(self):
        with mock.patch.dict(
            os.environ,
            {"VOICE_TALK_HEX_BIN": "/old/hex", "VOICE_TALK_HEX_DATA_DIR": "/old/hexdata"},
            clear=False,
        ):
            os.environ.pop("AI_TALKS_HEX_BIN", None)
            os.environ.pop("AI_TALKS_HEX_DATA_DIR", None)
            self.assertEqual(_hex_binary(), "/old/hex")
            self.assertEqual(hex_data_dir(), Path("/old/hexdata"))


class TestEnsureHexRunning(unittest.TestCase):
    def _cfg(self, **overrides):
        values = {"stt_backend": "auto", "hex_autostart": True}
        values.update(overrides)
        return SimpleNamespace(**values)

    def test_skips_when_whisper_is_forced(self):
        with mock.patch("ai_talks.stt._hex_healthy") as healthy:
            self.assertFalse(ensure_hex_running(self._cfg(stt_backend="whisper")))
            healthy.assert_not_called()

    def test_skips_when_autostart_is_off(self):
        with mock.patch("ai_talks.stt._hex_healthy") as healthy:
            self.assertFalse(ensure_hex_running(self._cfg(hex_autostart=False)))
            healthy.assert_not_called()

    def test_linux_starts_the_hex_service_and_waits_until_healthy(self):
        with mock.patch(
            "ai_talks.stt._hex_healthy", side_effect=[False, False, True]
        ), mock.patch(
            "ai_talks.stt._resolve_hex_executable", return_value="/usr/bin/hex"
        ), mock.patch("ai_talks.stt.sys.platform", "linux"), mock.patch(
            "ai_talks.stt.shutil.which",
            side_effect=lambda name: "/usr/bin/systemctl" if name == "systemctl" else None,
        ), mock.patch("ai_talks.stt.subprocess.run") as run, mock.patch(
            "ai_talks.stt.time.sleep"
        ):
            run.return_value = SimpleNamespace(returncode=0)
            self.assertTrue(ensure_hex_running(self._cfg()))
            run.assert_called_once_with(
                ["systemctl", "--user", "start", "hex.service"],
                capture_output=True,
                timeout=5,
                check=False,
            )

    def test_windows_runs_hex_start(self):
        with mock.patch(
            "ai_talks.stt._hex_healthy", side_effect=[False, True]
        ), mock.patch(
            "ai_talks.stt._resolve_hex_executable", return_value="C:/hex/bin/hex.com"
        ), mock.patch("ai_talks.stt.sys.platform", "win32"), mock.patch(
            "ai_talks.stt.subprocess.Popen"
        ) as popen, mock.patch("ai_talks.stt.time.sleep"):
            self.assertTrue(ensure_hex_running(self._cfg()))
            args = popen.call_args.args[0]
            self.assertEqual(args, ["C:/hex/bin/hex.com", "start"])


class TestHexSTT(unittest.TestCase):
    def setUp(self):
        self.requests: list[dict] = []
        test = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):  # noqa: N802
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length)
                test.requests.append(
                    {
                        "path": self.path,
                        "auth": self.headers.get("Authorization"),
                        "type": self.headers.get("Content-Type"),
                        "body": body,
                    }
                )
                reply = json.dumps({"transcript": "Open the integration tab."}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(reply)))
                self.end_headers()
                self.wfile.write(reply)

            def log_message(self, *_args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.tmp = tempfile.TemporaryDirectory()
        port = self.server.server_address[1]
        Path(self.tmp.name, "local-api.json").write_text(
            json.dumps({"port": port, "token": "test-token", "apiVersion": 2})
        )

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.tmp.cleanup()

    def test_posts_normalized_wav_to_local_api(self):
        audio = np.full(1600, 300, dtype=np.int16)
        with mock.patch.dict(os.environ, {"AI_TALKS_HEX_DATA_DIR": self.tmp.name}):
            text = HexSTT().transcribe(audio, sample_rate=16000)
        self.assertEqual(text, "Open the integration tab.")
        self.assertEqual(len(self.requests), 1)
        request = self.requests[0]
        self.assertIn("/transcriptions?", request["path"])
        self.assertIn("model=parakeet_unified_en", request["path"])
        self.assertIn("language=en", request["path"])
        self.assertEqual(request["auth"], "Bearer test-token")
        self.assertEqual(request["type"], "audio/wav")
        self.assertTrue(request["body"].startswith(b"RIFF"))

    def test_missing_discovery_raises(self):
        with mock.patch.dict(
            os.environ, {"AI_TALKS_HEX_DATA_DIR": str(Path(self.tmp.name) / "missing")}
        ):
            with self.assertRaises(RuntimeError):
                HexSTT().transcribe(np.ones(10, dtype=np.int16))

    def test_hybrid_falls_back_to_whisper(self):
        class Broken:
            def warmup(self):
                pass

            def transcribe(self, *_args, **_kwargs):
                raise RuntimeError("hex down")

        class Good:
            def warmup(self):
                pass

            def transcribe(self, *_args, **_kwargs):
                return "fallback transcript"

        text = HybridSTT(Broken(), Good()).transcribe(np.ones(10, dtype=np.int16))
        self.assertEqual(text, "fallback transcript")

    def test_hybrid_prefers_hex_when_it_works(self):
        class Primary:
            def warmup(self):
                pass

            def transcribe(self, *_args, **_kwargs):
                return "hex transcript"

        class Fail:
            def warmup(self):
                pass

            def transcribe(self, *_args, **_kwargs):
                raise AssertionError("fallback should not run")

        self.assertEqual(
            HybridSTT(Primary(), Fail()).transcribe(np.ones(10, dtype=np.int16)),
            "hex transcript",
        )


class TestBackendSelection(unittest.TestCase):
    def cfg(self, backend):
        return SimpleNamespace(
            stt_backend=backend,
            hex_model="parakeet_unified_en",
            hex_language="en",
            whisper_model="small.en",
        )

    def test_selects_backends(self):
        self.assertIsInstance(create_stt(self.cfg("hex")), HexSTT)
        self.assertIsInstance(create_stt(self.cfg("whisper")), WhisperSTT)
        self.assertIsInstance(create_stt(self.cfg("auto")), HybridSTT)


class TestVocabulary(unittest.TestCase):
    def test_clean_vocabulary_deduplicates_and_limits(self):
        terms = ["Widget", "widget", "  Two   Words ", "a", "x" * 49]
        self.assertEqual(clean_vocabulary(terms), ["Widget", "Two Words"])

    def test_falls_back_to_parsing_hotwords(self):
        terms = vocabulary_from_hotwords(
            "Voice coding assistant. kayna solutions. Widget, CheckoutService, API. git, commit"
        )
        self.assertEqual(terms, ["kayna solutions", "Widget", "CheckoutService", "API", "git", "commit"])

    def test_syncs_desired_terms_and_keeps_manual_ones(self):
        with tempfile.TemporaryDirectory() as tmp:
            state_path = Path(tmp) / "hex-vocabulary.json"
            entries = {"Manual"}
            calls: list[tuple[str, ...]] = []

            def fake_run(*args, **_kwargs):
                calls.append(args)
                if args[:2] == ("vocabulary", "list"):
                    return {"entries": [{"term": term} for term in sorted(entries)]}
                if args[:2] == ("vocabulary", "add"):
                    entries.add(args[-1])
                    return {"status": "done"}
                if args[:2] == ("vocabulary", "remove"):
                    entries.discard(args[-1])
                    return {"status": "done"}
                return None

            with mock.patch("ai_talks.stt._run_hex", side_effect=fake_run):
                sync_hex_vocabulary(["Alpha", "Beta"], state_path)
                self.assertEqual(entries, {"Manual", "Alpha", "Beta"})
                sync_hex_vocabulary(["Beta", "Gamma"], state_path)
            self.assertEqual(entries, {"Manual", "Beta", "Gamma"})
            self.assertEqual(json.loads(state_path.read_text()), ["Beta", "Gamma"])

            # Existing terms are not re-added on a repeated sync.
            adds_before = [c for c in calls if c[:2] == ("vocabulary", "add")]
            self.assertEqual([c[-1] for c in adds_before], ["Alpha", "Beta", "Gamma"])
            removes = [c for c in calls if c[:2] == ("vocabulary", "remove")]
            self.assertEqual([c[-1] for c in removes], ["Alpha"])


if __name__ == "__main__":
    unittest.main()
