"""Tests for the daemon's loopback TCP transport and token check."""

from __future__ import annotations

import dataclasses
import json
import socket
import tempfile
import threading
import unittest
from pathlib import Path

from voice_talk.config import load_config
from voice_talk.daemon import VoiceDaemon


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
