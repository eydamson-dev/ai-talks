"""AI Talks engine daemon: local IPC, playback pipeline and mic listener.

On Linux it listens on a Unix domain socket; on Windows on a loopback TCP port
with a random token written to the runtime state file.
"""

from __future__ import annotations

import json
import logging
import os
import secrets
import signal
import socket
import threading
import time
from pathlib import Path

import numpy as np

from .audio import (
    AudioCapture,
    EchoCancel,
    ensure_echo_cancel,
    release_echo_cancel,
)
from .config import Config, load_config
from .listener import Listener
from .playback import PlaybackManager
from .stt import (
    create_stt,
    ensure_hex_running,
    sync_hex_vocabulary,
    vocabulary_from_hotwords,
)
from .tts import KokoroTTS

log = logging.getLogger(__name__)


class VoiceDaemon:
    def __init__(self, cfg: Config):
        self.cfg = cfg
        self.cfg.runtime_dir.mkdir(parents=True, exist_ok=True)
        try:
            os.chmod(self.cfg.runtime_dir, 0o700)
        except OSError:
            pass
        self._clients: dict[socket.socket, threading.Lock] = {}
        self._clients_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._running = threading.Event()
        self._running.set()
        self._server: socket.socket | None = None

        self._tts = KokoroTTS(
            str(cfg.model_path),
            str(cfg.voices_path),
            voice=cfg.tts_voice,
            speed=cfg.tts_speed,
        )
        self._stt = create_stt(cfg)
        log.info("stt backend=%s (hex_model=%s)", cfg.stt_backend, cfg.hex_model)
        self._playback = PlaybackManager(
            self._tts, self._broadcast, cfg.runtime_dir / "tmp"
        )
        self._echo: EchoCancel | None = None
        self._listener: Listener | None = None
        self._active_client: socket.socket | None = None
        self._last_client: socket.socket | None = None
        self._active_session: str = ""
        self._active_hotwords: str | None = None
        self._last_activity = time.monotonic()
        self._token: str | None = None
        self._endpoint_label: str = ""

    # -- client plumbing ----------------------------------------------------

    def _send(self, conn: socket.socket, event: dict) -> None:
        with self._clients_lock:
            lock = self._clients.get(conn)
        if lock is None:
            return
        data = (json.dumps(event, separators=(",", ":")) + "\n").encode("utf-8")
        with lock:
            try:
                conn.sendall(data)
            except OSError:
                pass

    def _broadcast(self, event: dict) -> None:
        self._last_activity = time.monotonic()
        with self._clients_lock:
            conns = list(self._clients.keys())
        for conn in conns:
            self._send(conn, event)

    def _send_active(self, event: dict) -> None:
        with self._state_lock:
            conn = self._active_client
            session = self._active_session
        if conn is not None:
            payload = dict(event)
            payload.setdefault("session", session)
            self._send(conn, payload)

    # -- lifecycle ----------------------------------------------------------

    def run(self) -> int:
        if self.cfg.transport == "tcp":
            server = self._bind_tcp()
            if server is None:
                return 0
        else:
            server = self._bind_unix()
            if server is None:
                return 0
        server.settimeout(0.5)
        self._server = server

        def request_shutdown(_signum, _frame):
            self._running.clear()

        try:
            signal.signal(signal.SIGTERM, request_shutdown)
            signal.signal(signal.SIGINT, request_shutdown)
        except (ValueError, AttributeError):
            pass

        try:
            while self._running.is_set():
                try:
                    conn, _addr = server.accept()
                except socket.timeout:
                    if self._idle_expired():
                        log.info(
                            "idle for %.0fs with voice mode off; exiting to free memory",
                            self.cfg.idle_exit_seconds,
                        )
                        self._running.clear()
                        break
                    continue
                except OSError:
                    break
                with self._clients_lock:
                    self._clients[conn] = threading.Lock()
                threading.Thread(
                    target=self._client_loop, args=(conn,), daemon=True,
                    name="ai-talks-client",
                ).start()
        finally:
            self._shutdown()
        return 0

    def _bind_unix(self) -> socket.socket | None:
        sock_path = self.cfg.socket_path
        if sock_path.exists():
            probe = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            try:
                probe.settimeout(0.5)
                probe.connect(str(sock_path))
                probe.close()
                log.info("another daemon is already listening on %s", sock_path)
                return None
            except OSError:
                probe.close()
                try:
                    sock_path.unlink()
                except OSError:
                    pass

        server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        server.bind(str(sock_path))
        try:
            os.chmod(sock_path, 0o600)
        except OSError:
            pass
        server.listen(8)
        self._endpoint_label = str(sock_path)
        log.info("daemon listening on %s (pid %d)", sock_path, os.getpid())
        return server

    def _bind_tcp(self) -> socket.socket | None:
        state_path = self.cfg.state_path
        if state_path.exists():
            try:
                state = json.loads(state_path.read_text(encoding="utf-8"))
                probe = socket.create_connection(
                    ("127.0.0.1", int(state["port"])), timeout=0.5
                )
                probe.close()
                log.info(
                    "another daemon is already listening on 127.0.0.1:%s",
                    state["port"],
                )
                return None
            except (OSError, ValueError, KeyError, json.JSONDecodeError):
                try:
                    state_path.unlink()
                except OSError:
                    pass

        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.bind(("127.0.0.1", 0))
        server.listen(8)
        port = server.getsockname()[1]
        self._token = secrets.token_hex(24)
        payload = json.dumps(
            {"host": "127.0.0.1", "port": port, "token": self._token},
            separators=(",", ":"),
        )
        try:
            state_path.write_text(payload, encoding="utf-8")
            os.chmod(state_path, 0o600)
        except OSError as exc:
            log.error("could not write engine state file %s: %s", state_path, exc)
            server.close()
            raise
        self._endpoint_label = f"127.0.0.1:{port}"
        log.info("daemon listening on 127.0.0.1:%s (pid %d)", port, os.getpid())
        return server

    def _idle_expired(self) -> bool:
        if self.cfg.idle_exit_seconds <= 0:
            return False
        with self._state_lock:
            listener = self._listener
            if listener is not None and listener.is_alive():
                return False
        if self._playback.is_busy():
            return False
        with self._clients_lock:
            if not self._clients:
                return True
        return time.monotonic() - self._last_activity > self.cfg.idle_exit_seconds

    def _shutdown(self) -> None:
        log.info("shutting down daemon")
        self._running.clear()
        with self._clients_lock:
            conns = list(self._clients.keys())
            self._clients.clear()
        for conn in conns:
            try:
                conn.close()
            except OSError:
                pass
        self._stop_listening_state()
        self._playback.stop()
        try:
            cleanup_path = (
                self.cfg.state_path
                if self.cfg.transport == "tcp"
                else self.cfg.socket_path
            )
            if cleanup_path.exists():
                cleanup_path.unlink()
        except OSError:
            pass

    # -- command handling ---------------------------------------------------

    def _client_loop(self, conn: socket.socket) -> None:
        buf = b""
        try:
            conn.settimeout(None)
            while self._running.is_set():
                data = conn.recv(4096)
                if not data:
                    break
                buf += data
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    if not line.strip():
                        continue
                    try:
                        msg = json.loads(line.decode("utf-8"))
                    except (UnicodeDecodeError, json.JSONDecodeError):
                        self._send(conn, {"type": "error", "message": "invalid json"})
                        continue
                    if not isinstance(msg, dict):
                        continue
                    self._handle_command(conn, msg)
        except OSError:
            pass
        finally:
            with self._clients_lock:
                self._clients.pop(conn, None)
                remaining = len(self._clients)
            with self._state_lock:
                was_active = self._active_client is conn
            try:
                conn.close()
            except OSError:
                pass
            if was_active or remaining == 0:
                self._stop_listening_state()
            if remaining == 0:
                log.info("last client disconnected; exiting")
                self._running.clear()
                if self._server is not None:
                    try:
                        self._server.close()
                    except OSError:
                        pass

    def _is_active_client(self, conn: socket.socket) -> bool:
        """True when this connection may drive speech and listening.

        OpenCode loads the plugin once per location, so an older instance can stay
        connected after another one takes over /talk. Ignoring the stale instance's
        speech and playback commands keeps it from doubling every spoken reply.
        Before any client has listened (fresh daemon), playback is allowed so a
        restarted engine can still speak a pending reply; afterwards only the
        client that last owned listening may speak, including the off confirmation.
        """
        with self._state_lock:
            active = self._active_client
            owner = getattr(self, "_last_client", None)
        if active is not None:
            return active is conn
        return owner is None or owner is conn

    def _handle_command(self, conn: socket.socket, msg: dict) -> None:
        self._last_activity = time.monotonic()
        if self._token is not None and msg.get("token") != self._token:
            self._send(conn, {"type": "error", "message": "unauthorized"})
            return
        cmd = msg.get("type")
        guarded = (
            "say",
            "stream_start",
            "stream_delta",
            "stream_end",
            "cancel_speech",
            "stop_speech",
            "stop_listening",
        )
        if cmd in guarded and not self._is_active_client(conn):
            # Claude Code hooks speak through short-lived helper connections while
            # the bridge owns listening on another connection.
            if not (cmd == "say" and msg.get("client") == "claude-hook"):
                return
        if cmd in ("listen", "stop_listening"):
            with self._state_lock:
                self._last_client = conn
        if cmd == "ping":
            self._send(conn, {"type": "pong"})
        elif cmd == "listen":
            hotwords = msg.get("hotwords")
            vocabulary = msg.get("vocabulary")
            self._start_listening(
                conn,
                str(msg.get("session", "")),
                str(hotwords) if isinstance(hotwords, str) else None,
                [str(term) for term in vocabulary] if isinstance(vocabulary, list) else None,
            )
        elif cmd == "stop_listening":
            self._stop_listening_state()
            self._send(conn, {"type": "stopped"})
        elif cmd == "say":
            self._playback.say(str(msg.get("id", "say")), str(msg.get("text", "")))
        elif cmd == "stream_start":
            self._playback.stream_start(str(msg.get("id", "")))
        elif cmd == "stream_delta":
            self._playback.stream_delta(str(msg.get("id", "")), str(msg.get("delta", "")))
        elif cmd == "stream_end":
            self._playback.stream_end(str(msg.get("id", "")))
        elif cmd in ("cancel_speech", "stop_speech"):
            cancelled = self._playback.cancel_all()
            self._send(conn, {"type": "speech_cancelled", "cancelled": cancelled})
        elif cmd == "status":
            self._send(
                conn,
                {
                    "type": "status",
                    "listening": self._listener is not None and self._listener.is_alive(),
                    "echo_cancel": bool(self._echo and self._echo.active),
                    "speaking": self._playback.speaking(),
                    "session": msg.get("session"),
                },
            )
        elif cmd == "shutdown":
            self._running.clear()
            if self._server is not None:
                try:
                    self._server.close()
                except OSError:
                    pass
        else:
            self._send(conn, {"type": "error", "message": f"unknown command: {cmd}"})

    def _start_listening(
        self,
        conn: socket.socket,
        session: str,
        hotwords: str | None = None,
        vocabulary: list[str] | None = None,
    ) -> None:
        existing = self._listener
        if existing is None or not existing.is_alive():
            ensure_hex_running(self.cfg)
        response: dict | None = None
        with self._state_lock:
            existing = self._listener
            if existing is not None and existing.is_alive():
                self._active_client = conn
                self._active_session = session
                self._active_hotwords = hotwords
                echo = self._echo
                response = {
                    "type": "listening",
                    "session": session,
                    "echo_cancel": bool(echo and echo.active),
                    "source": echo.source if echo else None,
                    "sink": echo.sink if echo else None,
                }
            else:
                if self._echo is None or not self._echo.active:
                    if self._echo is not None:
                        release_echo_cancel(self._echo)
                    self._echo = ensure_echo_cancel(self.cfg)
                echo = self._echo
                self._playback.set_output_sink(echo.sink if echo.active else None)
                capture = AudioCapture(
                    echo.source,
                    sample_rate=self.cfg.sample_rate,
                    chunk_ms=self.cfg.chunk_ms,
                )
                listener = Listener(
                    self.cfg,
                    capture,
                    self._stt,
                    self._playback.is_busy,
                    self._playback.playing_since,
                    self._on_barge_in,
                    self._send_active,
                    hotwords=lambda: self._active_hotwords,
                )
                self._listener = listener
                self._active_client = conn
                self._active_session = session
                self._active_hotwords = hotwords
                listener.start()
                response = {
                    "type": "listening",
                    "session": session,
                    "echo_cancel": bool(echo.active),
                    "source": echo.source,
                    "sink": echo.sink,
                }
        if response is not None:
            self._send(conn, response)
        self._schedule_vocabulary_sync(vocabulary, hotwords)

    def _schedule_vocabulary_sync(
        self, vocabulary: list[str] | None, hotwords: str | None
    ) -> None:
        if not self.cfg.hex_vocabulary_sync:
            return
        if self.cfg.stt_backend.strip().lower() not in {"auto", "hex"}:
            return
        terms = vocabulary if vocabulary else vocabulary_from_hotwords(hotwords)
        if not terms:
            return
        state_path = self.cfg.data_dir / "hex-vocabulary.json"

        def run() -> None:
            try:
                sync_hex_vocabulary(terms, state_path)
            except Exception:  # noqa: BLE001
                log.exception("Hex vocabulary sync failed")

        threading.Thread(target=run, name="ai-talks-hex-vocab", daemon=True).start()

    def _on_barge_in(self) -> list[str]:
        return self._playback.cancel_all()

    def _stop_listening_state(self) -> None:
        with self._state_lock:
            listener = self._listener
            self._listener = None
            echo = self._echo
            self._echo = None
            self._active_client = None
            self._active_session = ""
            self._active_hotwords = None
        self._playback.cancel_all()
        self._playback.set_output_sink(None)
        if listener is not None:
            listener.stop()
            listener.join(timeout=2.0)
        release_echo_cancel(echo)


def main() -> int:
    cfg = load_config()
    daemon = VoiceDaemon(cfg)
    return daemon.run()


if __name__ == "__main__":
    raise SystemExit(main())
