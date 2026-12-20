import { spawn } from "node:child_process"
import { appendFileSync, existsSync, mkdirSync, readFileSync, truncateSync, statSync } from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

export type EngineEvent = { type: string; [key: string]: unknown }

export interface AiTalksPaths {
  home: string
  repo: string
  engineDir: string
  dataDir: string
  logDir: string
  transport: "unix" | "tcp"
  socketPath: string
  statePath: string
  python: string
}

/** The first folder that holds the engine: next to this plugin, then the install folder. */
export function findRepo(home: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform, own = ownRepo()): string {
  const installed =
    platform === "win32"
      ? path.join(env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "ai-talks", "app")
      : path.join(home, ".local", "share", "ai-talks", "app")
  const candidates = [own, installed]
  return candidates.find((dir) => dir && existsSync(path.join(dir, "engine", "ai_talks", "__main__.py"))) ?? installed
}

function ownRepo(): string {
  try {
    return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
  } catch {
    return ""
  }
}

export function aiTalksPaths(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): AiTalksPaths {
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

export class PluginLog {
  private readonly file: string
  private ready = false

  constructor(logDir: string) {
    this.file = path.join(logDir, "opencode-plugin.log")
  }

  private ensure() {
    if (this.ready) return
    try {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
      if (statSync(this.file).size > 500_000) truncateSync(this.file, 0)
    } catch {
      // ignore missing file or errors
    }
    this.ready = true
  }

  write(message: string) {
    this.ensure()
    const line = `${new Date().toISOString()} ${message}\n`
    try {
      appendFileSync(this.file, line)
    } catch {
      // logging must never break the plugin
    }
  }
}

export class EngineClient {
  private readonly paths: AiTalksPaths
  private readonly log: PluginLog
  private socket: net.Socket | null = null
  private pendingSocket: net.Socket | null = null
  private buffer = ""
  private connecting: Promise<void> | null = null
  private readonly listeners = new Set<(event: EngineEvent) => void>()
  private closed = false
  private token: string | null = null

  constructor(paths: AiTalksPaths, log: PluginLog) {
    this.paths = paths
    this.log = log
  }

  onEvent(listener: (event: EngineEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private emit(event: EngineEvent) {
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch (error) {
        this.log.write(`listener error: ${String(error)}`)
      }
    }
  }

  async connect(): Promise<void> {
    if (this.socket && !this.socket.destroyed) return
    if (this.connecting) return this.connecting
    this.closed = false
    this.connecting = this.doConnect().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private async doConnect(): Promise<void> {
    const dial = this.paths.transport === "tcp" ? () => this.openTcpSocket() : () => this.openSocket()
    try {
      await dial()
      return
    } catch {
      // Engine is not running yet; spawn it and retry.
    }
    if (this.closed) throw new Error("engine client closed")
    this.spawnDaemon()
    let lastError: unknown = new Error("engine did not start")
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

  private spawnDaemon() {
    this.log.write(`spawning engine: ${this.paths.python} -m ai_talks (cwd ${this.paths.engineDir})`)
    try {
      const child = spawn(this.paths.python, ["-m", "ai_talks"], {
        cwd: this.paths.engineDir,
        env: {
          ...process.env,
          PYTHONPATH: this.paths.engineDir,
        },
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      })
      child.on("error", (error) => {
        this.log.write(`engine spawn error: ${String(error)}`)
      })
      child.unref()
    } catch (error) {
      this.log.write(`engine spawn threw: ${String(error)}`)
    }
  }

  private attachSocket(socket: net.Socket, label: string, resolve: () => void, reject: (error: Error) => void) {
    let settled = false
    this.pendingSocket = socket
    socket.once("close", () => {
      if (this.pendingSocket === socket) this.pendingSocket = null
      if (!settled) {
        settled = true
        reject(new Error("engine client closed"))
      }
    })
    const onError = (error: Error) => {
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
      socket.on("data", (chunk: string) => this.onData(chunk))
      socket.on("error", (error) => {
        this.log.write(`engine socket error: ${String(error)}`)
      })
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

  private openSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.paths.socketPath)
      this.attachSocket(socket, this.paths.socketPath, resolve, reject)
    })
  }

  private openTcpSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      let state: { host?: string; port?: number; token?: string }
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

  private onData(chunk: string) {
    this.buffer += chunk
    let newline = this.buffer.indexOf("\n")
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (line) {
        try {
          const event = JSON.parse(line) as EngineEvent
          if (event && typeof event.type === "string") this.emit(event)
        } catch (error) {
          this.log.write(`invalid engine message: ${String(error)}`)
        }
      }
      newline = this.buffer.indexOf("\n")
    }
  }

  async send(message: Record<string, unknown>): Promise<void> {
    await this.connect()
    const socket = this.socket
    if (!socket || socket.destroyed) throw new Error("engine not connected")
    const payload = this.token ? { ...message, token: this.token } : message
    await new Promise<void>((resolve, reject) => {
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
