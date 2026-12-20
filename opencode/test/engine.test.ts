import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { EngineClient, findRepo, PluginLog, aiTalksPaths } from "../src/engine.ts"

test("paths: Linux uses a Unix socket under XDG_RUNTIME_DIR", () => {
  const env = { HOME: "/home/me", XDG_RUNTIME_DIR: "/run/user/1000" }
  const p = aiTalksPaths(env, "linux")
  assert.equal(p.transport, "unix")
  assert.equal(p.dataDir, path.join("/home/me", ".local/share/ai-talks"))
  assert.equal(p.socketPath, path.join("/run/user/1000/ai-talks/engine.sock"))
  assert.equal(p.python, path.join("/home/me/.local/share/ai-talks/venv/bin/python"))
})

test("paths: Windows uses LOCALAPPDATA, tcp state and venv Scripts python", () => {
  const env = { USERPROFILE: "C:\\Users\\me", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }
  const p = aiTalksPaths(env, "win32")
  assert.equal(p.transport, "tcp")
  assert.equal(p.dataDir, path.join("C:\\Users\\me\\AppData\\Local", "ai-talks"))
  assert.equal(p.statePath, path.join(p.dataDir, "run", "engine.json"))
  assert.equal(p.python, path.join(p.dataDir, "venv", "Scripts", "python.exe"))
})

test("paths: explicit env overrides win on both platforms", () => {
  const env = {
    AI_TALKS_DATA_DIR: "/custom/data",
    AI_TALKS_RUNTIME_DIR: "/custom/run",
    AI_TALKS_STATE: "/custom/run/engine.json",
  }
  const p = aiTalksPaths(env, "win32")
  assert.equal(p.dataDir, "/custom/data")
  assert.equal(p.statePath, "/custom/run/engine.json")
})

test("paths: earlier VOICE_TALK_* overrides still work", () => {
  const env = {
    HOME: "/home/me",
    VOICE_TALK_HOME: "/old/repo",
    VOICE_TALK_DATA_DIR: "/old/data",
    VOICE_TALK_RUNTIME_DIR: "/old/run",
    VOICE_TALK_SOCKET: "/old/run/sock",
    VOICE_TALK_STATE: "/old/run/state.json",
    VOICE_TALK_PYTHON: "/old/python",
  }
  const p = aiTalksPaths(env, "linux")
  assert.equal(p.repo, "/old/repo")
  assert.equal(p.dataDir, "/old/data")
  assert.equal(p.socketPath, "/old/run/sock")
  assert.equal(p.statePath, "/old/run/state.json")
  assert.equal(p.python, "/old/python")
  const preferred = aiTalksPaths({ ...env, AI_TALKS_DATA_DIR: "/new/data" }, "linux")
  assert.equal(preferred.dataDir, "/new/data")
})

test("close cancels a connect that has not finished yet", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ai-talks-"))
  try {
    const paths = aiTalksPaths(
      { HOME: dir, AI_TALKS_DATA_DIR: dir, AI_TALKS_SOCKET: path.join(dir, "missing.sock") },
      "linux",
    )
    const client = new EngineClient(paths, new PluginLog(path.join(dir, "logs")))
    const attempt = client.connect()
    client.close()
    await assert.rejects(attempt, /engine client closed/)
    assert.equal((client as unknown as { socket: unknown }).socket, null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("EngineClient connects over loopback TCP and sends the state token", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ai-talks-"))
  const server = net.createServer()
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const port = (server.address() as net.AddressInfo).port
  const token = "token-1234567890"
  const received = new Promise<string>((resolve) => {
    server.on("connection", (socket) => {
      socket.on("data", (chunk) => {
        resolve(chunk.toString("utf8"))
        socket.end()
      })
    })
  })
  try {
    const statePath = path.join(dir, "engine.json")
    writeFileSync(statePath, JSON.stringify({ host: "127.0.0.1", port, token }))
    const paths = aiTalksPaths(
      { HOME: dir, AI_TALKS_DATA_DIR: dir, AI_TALKS_STATE: statePath },
      "win32",
    )
    const client = new EngineClient(paths, new PluginLog(path.join(dir, "logs")))
    await client.send({ type: "ping", session: "s1" })
    const line = (await received).trim()
    client.close()
    assert.deepEqual(JSON.parse(line), { type: "ping", session: "s1", token })
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("engine folder: next to the plugin, then the install folder", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "ai-talks-repo-"))
  const addEngine = (dir: string) => {
    mkdirSync(path.join(dir, "engine", "ai_talks"), { recursive: true })
    writeFileSync(path.join(dir, "engine", "ai_talks", "__main__.py"), "")
    return dir
  }
  try {
    const installed = path.join(home, ".local", "share", "ai-talks", "app")
    assert.equal(findRepo(home, {}, "linux", ""), installed)
    addEngine(installed)
    assert.equal(findRepo(home, {}, "linux", ""), installed)
    const own = addEngine(path.join(home, "custom"))
    assert.equal(findRepo(home, {}, "linux", own), own)
    const local = path.join(home, "Local")
    const windows = addEngine(path.join(local, "ai-talks", "app"))
    assert.equal(findRepo(home, { LOCALAPPDATA: local }, "win32", ""), windows)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
