"""Tests for the daemon's loopback TCP transport and token check."""

from __future__ import annotations

import dataclasses
import json
import socket
import tempfile
import threading
import unittest
from pathlib import Path

from ai_talks.config import load_config
from ai_talks.daemon import VoiceDaemon


class TestDaemonTcpIpc(unittest.TestCase):
    def _daemon(self):
        daemon = VoiceDaemon.__new__(VoiceDaemon)
        daemon._token = "secret-token"
        daemon._last_activity = 0
        daemon._clients = {}
        daemon._clients_lock = threading.Lock()
        daemon._state_lock = threading.Lock()
        daemon._endpoint_label = ""
        return daemon

    def test_rejects_a_command_without_the_token(self):
        daemon = self._daemon()
        sent: list[tuple[object, dict]] = []
        daemon._send = lambda conn, event: sent.append((conn, event))  # type: ignore[method-assign]
        daemon._handle_command(object(), {"type": "ping"})  # type: ignore[arg-type]
        self.assertEqual(sent, [(sent[0][0], {"type": "error", "message": "unauthorized"})])

    def test_accepts_a_command_with_the_token(self):
        daemon = self._daemon()
        sent: list[dict] = []
        daemon._send = lambda conn, event: sent.append(event)  # type: ignore[method-assign]
        daemon._handle_command(object(), {"type": "ping", "token": "secret-token"})  # type: ignore[arg-type]
        self.assertEqual(sent, [{"type": "pong"}])

    def test_ignores_playback_from_a_stale_connection(self):
        daemon = self._daemon()
        daemon._token = None
        active = object()
        stale = object()
        daemon._active_client = active
        calls: list[str] = []
        daemon._playback = type(
            "Playback",
            (),
            {
                "say": lambda self, stream_id, text: calls.append(f"say:{stream_id}:{text}"),
                "stream_start": lambda self, stream_id: calls.append(f"start:{stream_id}"),
                "stream_delta": lambda self, stream_id, delta: calls.append(f"delta:{stream_id}:{delta}"),
                "stream_end": lambda self, stream_id: calls.append(f"end:{stream_id}"),
                "cancel_all": lambda self: calls.append("cancel") or [],
            },
        )()
        daemon._stop_listening_state = lambda: calls.append("stop-listening")  # type: ignore[method-assign]
        daemon._send = lambda conn, event: calls.append(f"sent:{event.get('type')}")  # type: ignore[method-assign]
        for conn, who in ((stale, "stale"), (active, "active")):
            for msg in (
                {"type": "say", "id": "x", "text": "hi"},
                {"type": "stream_start", "id": "s"},
                {"type": "stream_delta", "id": "s", "delta": "a"},
                {"type": "stream_end", "id": "s"},
                {"type": "cancel_speech"},
                {"type": "stop_listening"},
            ):
                daemon._handle_command(conn, msg)  # type: ignore[arg-type]
            if who == "stale":
                self.assertEqual(calls, [])
        self.assertIn("say:x:hi", calls)
        self.assertIn("delta:s:a", calls)
        self.assertIn("cancel", calls)
        self.assertIn("stop-listening", calls)
        self.assertIn("sent:stopped", calls)

    def test_allows_claude_hook_say_alongside_the_listening_client(self):
        daemon = self._daemon()
        daemon._token = None
        owner = object()
        hook = object()
        daemon._active_client = owner
        daemon._last_client = owner
        calls: list[str] = []
        daemon._playback = type(
            "Playback",
            (),
            {
                "say": lambda self, stream_id, text: calls.append(f"{stream_id}:{text}"),
                "stream_start": lambda self, stream_id: calls.append(f"start:{stream_id}"),
            },
        )()
        daemon._handle_command(
            hook,
            {"type": "say", "id": "claude-1", "text": "Hello from Claude.", "client": "claude-hook"},
        )  # type: ignore[arg-type]
        self.assertEqual(calls, ["claude-1:Hello from Claude."])
        daemon._handle_command(hook, {"type": "stream_start", "id": "s"})  # type: ignore[arg-type]
        self.assertEqual(calls, ["claude-1:Hello from Claude."])

    def test_allows_off_confirmation_from_the_last_owner_only(self):
        daemon = self._daemon()
        daemon._token = None
        daemon._active_client = None
        daemon._last_client = owner = object()
        calls: list[str] = []
        daemon._playback = type(
            "Playback",
            (),
            {
                "say": lambda self, stream_id, text: calls.append(f"{stream_id}:{text}"),
                "stream_start": lambda self, stream_id: calls.append(f"start:{stream_id}"),
            },
        )()
        daemon._handle_command(owner, {"type": "say", "id": "voice-confirm-off", "text": "Voice mode off."})  # type: ignore[arg-type]
        self.assertEqual(calls, ["voice-confirm-off:Voice mode off."])
        stale = object()
        daemon._handle_command(stale, {"type": "say", "id": "voice-confirm-off", "text": "Voice mode off."})  # type: ignore[arg-type]
        daemon._handle_command(stale, {"type": "stream_start", "id": "s"})  # type: ignore[arg-type]
        self.assertEqual(calls, ["voice-confirm-off:Voice mode off."])

    def test_allows_speech_before_any_client_has_listened(self):
        daemon = self._daemon()
        daemon._token = None
        daemon._active_client = None
        daemon._last_client = None
        calls: list[str] = []
        daemon._playback = type(
            "Playback",
            (),
            {
                "say": lambda self, stream_id, text: calls.append(f"{stream_id}:{text}"),
                "stream_start": lambda self, stream_id: calls.append(f"start:{stream_id}"),
            },
        )()
        daemon._handle_command(object(), {"type": "stream_start", "id": "s"})  # type: ignore[arg-type]
        self.assertEqual(calls, ["start:s"])

    def test_a_new_listen_takes_over_from_the_previous_client(self):
        daemon = self._daemon()
        daemon._token = None
        old = object()
        new = object()
        daemon._active_client = old
        daemon._last_client = old
        calls: list[str] = []

        def start_listening(conn, session, hotwords=None, vocabulary=None):
            daemon._active_client = conn
            calls.append(("listen", conn, session))

        daemon._start_listening = start_listening  # type: ignore[method-assign]
        daemon._send = lambda conn, event: calls.append(event)  # type: ignore[method-assign]
        daemon._handle_command(new, {"type": "listen", "session": "ses_x"})  # type: ignore[arg-type]
        self.assertEqual(calls, [("listen", new, "ses_x")])
        daemon._playback = type(
            "Playback",
            (),
            {"say": lambda self, stream_id, text: calls.append(f"say:{text}")},
        )()
        daemon._handle_command(old, {"type": "say", "id": "x", "text": "stale"})  # type: ignore[arg-type]
        self.assertNotIn("say:stale", calls)

    def test_tcp_bind_writes_a_state_file_and_accepts_connections(self):
        cfg = load_config()
        with tempfile.TemporaryDirectory() as tmp:
            run_dir = Path(tmp)
            cfg = dataclasses.replace(
                cfg,
                data_dir=run_dir,
                runtime_dir=run_dir,
                state_path=run_dir / "engine.json",
                transport="tcp",
            )
            daemon = self._daemon()
            daemon.cfg = cfg
            daemon._token = None
            server = daemon._bind_tcp()
            try:
                self.assertIsNotNone(server)
                state = json.loads((run_dir / "engine.json").read_text(encoding="utf-8"))
                self.assertEqual(state["host"], "127.0.0.1")
                self.assertEqual(daemon._token, state["token"])
                self.assertGreater(len(state["token"]), 20)
                with socket.create_connection(("127.0.0.1", state["port"]), timeout=1):
                    pass
            finally:
                if server is not None:
                    server.close()


if __name__ == "__main__":
    unittest.main()
