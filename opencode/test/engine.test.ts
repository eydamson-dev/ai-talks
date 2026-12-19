import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { EngineClient, PluginLog, voiceTalkPaths } from "../src/engine.ts"

test("paths: Linux uses a Unix socket under XDG_RUNTIME_DIR", () => {
  const env = { HOME: "/home/me", XDG_RUNTIME_DIR: "/run/user/1000" }
  const p = voiceTalkPaths(env, "linux")
  assert.equal(p.transport, "unix")
  assert.equal(p.dataDir, path.join("/home/me", ".local/share/voice-talk"))
  assert.equal(p.socketPath, path.join("/run/user/1000/voice-talk/engine.sock"))
  assert.equal(p.python, path.join("/home/me/.local/share/voice-talk/venv/bin/python"))
})

test("paths: Windows uses LOCALAPPDATA, tcp state and venv Scripts python", () => {
  const env = { USERPROFILE: "C:\\Users\\me", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }
  const p = voiceTalkPaths(env, "win32")
  assert.equal(p.transport, "tcp")
  assert.equal(p.dataDir, path.join("C:\\Users\\me\\AppData\\Local", "ai-talks"))
  assert.equal(p.statePath, path.join(p.dataDir, "run", "engine.json"))
  assert.equal(p.python, path.join(p.dataDir, "venv", "Scripts", "python.exe"))
})

test("paths: explicit env overrides win on both platforms", () => {
  const env = {
    VOICE_TALK_DATA_DIR: "/custom/data",
    VOICE_TALK_RUNTIME_DIR: "/custom/run",
    VOICE_TALK_STATE: "/custom/run/engine.json",
  }
  const p = voiceTalkPaths(env, "win32")
  assert.equal(p.dataDir, "/custom/data")
  assert.equal(p.statePath, "/custom/run/engine.json")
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
    const paths = voiceTalkPaths(
      { HOME: dir, VOICE_TALK_DATA_DIR: dir, VOICE_TALK_STATE: statePath },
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
