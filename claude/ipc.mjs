// Shared engine IPC client for the Claude Code integration (channel, Stop hook, control).
import { spawn } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, truncateSync } from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url))

// install-claude.mjs copies the plugin away from the engine and records where the engine is.
function recordedRepo(pluginDir) {
  try {
    return JSON.parse(readFileSync(path.join(pluginDir, "install.json"), "utf8")).home
  } catch {
    return undefined
  }
}

/** The first folder that holds the engine: recorded at install, next to the plugin, the install folder. */
export function findRepo(home, env, platform, pluginDir = PLUGIN_DIR) {
  const installed =
    platform === "win32"
      ? path.join(env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "ai-talks", "app")
      : path.join(home, ".local", "share", "ai-talks", "app")
  const candidates = [recordedRepo(pluginDir), path.resolve(pluginDir, ".."), installed]
  return candidates.find((dir) => dir && existsSync(path.join(dir, "engine", "ai_talks", "__main__.py"))) ?? installed
}

export function aiTalksPaths(env = process.env, platform = process.platform) {
  const home = env.HOME ?? env.USERPROFILE ?? os.homedir()
  const repo = env.AI_TALKS_HOME ?? env.VOICE_TALK_HOME ?? findRepo(home, env, platform)
  const dataDir =
    env.AI_TALKS_DATA_DIR ??
    env.VOICE_TALK_DATA_DIR ??
    (platform === "win32"
      ? path.join(env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "ai-talks")
      : path.join(home, ".local", "share", "ai-talks"))
  const runtimeBase =
    platform === "win32"
      ? path.join(dataDir, "run")
      : (env.XDG_RUNTIME_DIR ?? `/tmp/ai-talks-${process.getuid?.() ?? 1000}`)
  const runtimeDir =
    env.AI_TALKS_RUNTIME_DIR ??
    env.VOICE_TALK_RUNTIME_DIR ??
    (platform === "win32" ? runtimeBase : path.join(runtimeBase, "ai-talks"))
  const transport = platform === "win32" ? "tcp" : "unix"
  const socketPath = env.AI_TALKS_SOCKET ?? env.VOICE_TALK_SOCKET ?? path.join(runtimeDir, "engine.sock")
  const statePath = env.AI_TALKS_STATE ?? env.VOICE_TALK_STATE ?? path.join(runtimeDir, "engine.json")
  const python =
    env.AI_TALKS_PYTHON ??
    env.VOICE_TALK_PYTHON ??
    (platform === "win32"
      ? path.join(dataDir, "venv", "Scripts", "python.exe")
      : path.join(dataDir, "venv", "bin", "python"))
  return {
    home,
    repo,
    engineDir: path.join(repo, "engine"),
    dataDir,
    logDir: path.join(dataDir, "logs"),
    transport,
    socketPath,
    statePath,
    python,
  }
}

export class ClaudeLog {
  constructor(logDir) {
    this.file = path.join(logDir, "claude.log")
  }
  write(message) {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
      try {
        if (statSync(this.file).size > 500_000) truncateSync(this.file, 0)
      } catch {}
      appendFileSync(this.file, `${new Date().toISOString()} ${message}\n`)
    } catch {
      // logging must never break the integration
    }
  }
}

export class EngineClient {
  constructor(paths, log, options = {}) {
    this.paths = paths
    this.log = log
    this.autoSpawn = options.autoSpawn !== false
    this.socket = null
    this.pendingSocket = null
    this.buffer = ""
    this.connecting = null
    this.listeners = new Set()
    this.closed = false
    this.token = null
  }

  onEvent(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emit(event) {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        this.log.write(`listener error: ${String(error)}`)
      }
    }
  }

  async connect() {
    if (this.socket && !this.socket.destroyed) return
    if (this.connecting) return this.connecting
    this.closed = false
    this.connecting = this.doConnect().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  async doConnect() {
    const dial = this.paths.transport === "tcp" ? () => this.openTcpSocket() : () => this.openSocket()
    try {
      await dial()
      return
    } catch {}
    if (this.closed) throw new Error("engine client closed")
    if (!this.autoSpawn) throw new Error("engine not running")
    this.spawnDaemon()
    let lastError = new Error("engine did not start")
    for (let attempt = 0; attempt < 40; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 150))
      if (this.closed) throw new Error("engine client closed")
      try {
        await dial()
        return
      } catch (error) {
        lastError = error
        if (this.closed) throw new Error("engine client closed")
      }
    }
    throw new Error(`could not connect to voice engine: ${String(lastError)}`)
  }

  spawnDaemon() {
    try {
      mkdirSync(this.paths.logDir, { recursive: true, mode: 0o700 })
    } catch {}
    this.log.write(`spawning engine: ${this.paths.python} -m ai_talks (cwd ${this.paths.engineDir})`)
    try {
      const child = spawn(this.paths.python, ["-m", "ai_talks"], {
        cwd: this.paths.engineDir,
        env: {
          ...process.env,
          PYTHONPATH: this.paths.engineDir,
          AI_TALKS_HOME: this.paths.repo,
        },
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      })
      child.on("error", (error) => this.log.write(`engine spawn error: ${String(error)}`))
      child.unref()
    } catch (error) {
      this.log.write(`engine spawn threw: ${String(error)}`)
    }
  }

  attachSocket(socket, label, resolve, reject) {
    let settled = false
    this.pendingSocket = socket
    socket.once("close", () => {
      if (this.pendingSocket === socket) this.pendingSocket = null
      if (!settled) {
        settled = true
        reject(new Error("engine client closed"))
      }
    })
    const onError = (error) => {
      if (this.pendingSocket === socket) this.pendingSocket = null
      socket.removeAllListeners()
      socket.destroy()
      if (!settled) {
        settled = true
        reject(error)
      }
    }
    socket.once("error", onError)
    socket.once("connect", () => {
      if (this.pendingSocket === socket) this.pendingSocket = null
      if (this.closed) {
        if (!settled) {
          settled = true
          reject(new Error("engine client closed"))
        }
        socket.destroy()
        return
      }
      settled = true
      socket.removeListener("error", onError)
      socket.setEncoding("utf8")
      socket.on("data", (chunk) => this.onData(chunk))
      socket.on("error", (error) => this.log.write(`engine socket error: ${String(error)}`))
      socket.on("close", () => {
        if (this.socket === socket) {
          this.socket = null
          this.emit({ type: "engine_disconnected" })
        }
      })
      this.socket = socket
      this.buffer = ""
      this.log.write(`connected to engine (${label})`)
      resolve()
    })
  }

  openSocket() {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.paths.socketPath)
      this.attachSocket(socket, this.paths.socketPath, resolve, reject)
    })
  }

  openTcpSocket() {
    return new Promise((resolve, reject) => {
      let state
      try {
        state = JSON.parse(readFileSync(this.paths.statePath, "utf8"))
      } catch (error) {
        reject(error)
        return
      }
      const port = Number(state.port)
      if (!Number.isInteger(port) || port <= 0 || !state.token) {
        reject(new Error(`invalid engine state file ${this.paths.statePath}`))
        return
      }
      const previous = this.token
      this.token = state.token
      const socket = net.createConnection({ host: "127.0.0.1", port })
      socket.once("error", () => {
        if (!this.closed) this.token = previous
      })
      this.attachSocket(socket, `tcp 127.0.0.1:${port}`, resolve, reject)
    })
  }

  onData(chunk) {
    this.buffer += chunk
    let newline = this.buffer.indexOf("\n")
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (line) {
        try {
          const event = JSON.parse(line)
          if (event && typeof event.type === "string") this.emit(event)
        } catch (error) {
          this.log.write(`invalid engine message: ${String(error)}`)
        }
      }
      newline = this.buffer.indexOf("\n")
    }
  }

  async send(message) {
    await this.connect()
    const socket = this.socket
    if (!socket || socket.destroyed) throw new Error("engine not connected")
    const payload = this.token ? { ...message, token: this.token } : message
    await new Promise((resolve, reject) => {
      socket.write(`${JSON.stringify(payload)}\n`, (error) => {
        if (error) reject(error)
        else resolve()
      })
    })
  }

  close() {
    this.closed = true
    const socket = this.socket
    const pending = this.pendingSocket
    this.socket = null
    this.pendingSocket = null
    this.token = null
    if (socket && !socket.destroyed) socket.destroy()
    if (pending && !pending.destroyed) pending.destroy()
  }
}
