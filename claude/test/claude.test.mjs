import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { findRepo, aiTalksPaths } from "../ipc.mjs"
import { clearStreaming, forgetVoice, isStreaming, linkSession, markStreaming, readClaudeState, writeClaudeState } from "../state.mjs"
import { lastAssistantEntry, stepAssistantTexts } from "../transcript.mjs"
import { applyControl } from "../control.mjs"

const CLAUDE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const REPO = path.resolve(CLAUDE_DIR, "..")

function tempEnv() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ai-talks-claude-"))
  const runtime = path.join(dir, "run")
  mkdirSync(runtime, { recursive: true })
  const env = {
    ...process.env,
    HOME: dir,
    AI_TALKS_HOME: REPO,
    AI_TALKS_DATA_DIR: path.join(dir, "data"),
    AI_TALKS_RUNTIME_DIR: runtime,
    AI_TALKS_SOCKET: path.join(runtime, "engine.sock"),
  }
  return { dir, runtime, env }
}

function startFakeEngine(socketPath, onMessage) {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => {
      let buffer = ""
      socket.setEncoding("utf8")
      socket.on("data", (chunk) => {
        buffer += chunk
        let index = buffer.indexOf("\n")
        while (index !== -1) {
          const line = buffer.slice(0, index).trim()
          buffer = buffer.slice(index + 1)
          if (line) {
            let message
            try {
              message = JSON.parse(line)
            } catch {
              message = null
            }
            onMessage(message, socket)
          }
          index = buffer.indexOf("\n")
        }
      })
    })
    server.listen(socketPath, () => resolve(server))
  })
}

function waitFor(predicate, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer)
        resolve()
      } else if (Date.now() - started > timeoutMs) {
        clearInterval(timer)
        reject(new Error("timeout"))
      }
    }, 20)
  })
}

test("paths: Linux uses unix socket and Windows uses LOCALAPPDATA with tcp", () => {
  const linux = aiTalksPaths({ HOME: "/home/me", XDG_RUNTIME_DIR: "/run/user/1000" }, "linux")
  assert.equal(linux.transport, "unix")
  assert.equal(linux.socketPath, "/run/user/1000/ai-talks/engine.sock")
  const win = aiTalksPaths({ USERPROFILE: "C:\\Users\\me", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, "win32")
  assert.equal(win.transport, "tcp")
  assert.ok(win.statePath.endsWith("ai-talks/run/engine.json") || win.statePath.endsWith("ai-talks\\run\\engine.json"))
  assert.ok(win.python.endsWith("Scripts/python.exe") || win.python.endsWith("Scripts\\python.exe"))
})

test("paths: earlier VOICE_TALK_* overrides still work", () => {
  const paths = aiTalksPaths(
    {
      HOME: "/home/me",
      VOICE_TALK_HOME: "/old/repo",
      VOICE_TALK_DATA_DIR: "/old/data",
      VOICE_TALK_RUNTIME_DIR: "/old/run",
      VOICE_TALK_SOCKET: "/old/run/sock",
      VOICE_TALK_STATE: "/old/run/state.json",
      VOICE_TALK_PYTHON: "/old/python",
    },
    "linux",
  )
  assert.equal(paths.repo, "/old/repo")
  assert.equal(paths.dataDir, "/old/data")
  assert.equal(paths.socketPath, "/old/run/sock")
  assert.equal(paths.statePath, "/old/run/state.json")
  assert.equal(paths.python, "/old/python")
})

test("lastAssistantEntry reads the newest assistant text from the transcript", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ai-talks-transcript-"))
  try {
    const file = path.join(dir, "transcript.jsonl")
    const lines = [
      { type: "user", message: { role: "user", content: "hi" } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "First reply" }] } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "t1" }] } },
      { type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Latest reply." }] } },
      { type: "user", message: { role: "user", content: "bye" } },
    ]
    writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"))
    assert.equal(lastAssistantEntry(file).text, "Latest reply.")
    assert.equal(lastAssistantEntry(path.join(dir, "missing.jsonl")), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("clearing a streaming marker forgets a stale streamed turn", () => {
  const { dir, env } = tempEnv()
  try {
    const paths = aiTalksPaths(env, "linux")
    markStreaming(paths, "s1")
    assert.equal(isStreaming(paths, "s1"), true)
    clearStreaming(paths, "s1")
    assert.equal(isStreaming(paths, "s1"), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("control toggles and records the Claude voice state and modes", () => {
  const { dir, env } = tempEnv()
  try {
    const paths = aiTalksPaths(env, "linux")
    assert.equal(readClaudeState(paths).enabled, false)
    assert.equal(readClaudeState(paths).mode, "stream")
    const on = applyControl("on", paths)
    assert.equal(on.enabled, true)
    assert.equal(readClaudeState(paths).enabled, true)
    assert.equal(applyControl("", paths).enabled, false)
    assert.equal(applyControl("/talk on", paths).enabled, true)
    assert.equal(applyControl("/ai-talks:talk on", paths).enabled, true)
    assert.equal(applyControl("stream", paths).mode, "stream")
    assert.equal(readClaudeState(paths).mode, "stream")
    assert.equal(applyControl("full", paths).mode, "full")
    assert.equal(applyControl("status", paths).ok, true)
    assert.equal(applyControl("bogus", paths).ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("voice starts off in every Claude Code, streams by default and does not leak to other sessions", () => {
  const { dir, env } = tempEnv()
  try {
    const paths = aiTalksPaths(env, "linux")
    // What version 0.2.0 left behind must not turn voice on.
    mkdirSync(paths.dataDir, { recursive: true })
    writeFileSync(path.join(paths.dataDir, "claude-voice.json"), JSON.stringify({ enabled: true, mode: "stream" }))
    linkSession(paths, "s1", "window-1")
    linkSession(paths, "s2", "window-2")
    assert.deepEqual(readClaudeState(paths, "s1"), { enabled: false, mode: "stream" })
    applyControl("on", paths, "window-1")
    assert.equal(readClaudeState(paths, "s1").enabled, true)
    assert.equal(readClaudeState(paths, "s2").enabled, false)
    // /clear: the same window goes on under a new session id.
    linkSession(paths, "s3", "window-1")
    assert.equal(readClaudeState(paths, "s3").enabled, true)
    // /ai-talks:talk only knows the session id.
    applyControl("off", paths, "s3")
    assert.equal(readClaudeState(paths, "window-1").enabled, false)
    applyControl("full", paths, "window-1")
    // A new window that resumes the session starts off, and keeps the speaking mode.
    linkSession(paths, "s1", "window-3")
    assert.deepEqual(readClaudeState(paths, "s1"), { enabled: false, mode: "full" })
    forgetVoice(paths, "window-1")
    assert.deepEqual(readdirSync(path.join(paths.dataDir, "claude-sessions")).sort(), ["s1.json", "s2.json"])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("control and the bridge follow the key of their own Claude Code", async () => {
  const { dir, env } = tempEnv()
  const paths = aiTalksPaths(env, "linux")
  const messages = []
  const server = await startFakeEngine(paths.socketPath, (message) => message && messages.push(message.type))
  const control = (...args) =>
    execFileSync(process.execPath, [path.join(CLAUDE_DIR, "control.mjs"), ...args], { env, encoding: "utf8" }).trim()
  const child = spawn(process.execPath, [path.join(CLAUDE_DIR, "bridge.mjs"), "window-1"], { env, stdio: "ignore" })
  try {
    assert.equal(control("--session", "s2", "--key", "window-2", "on"), "AI Talks voice mode is on (stream).")
    assert.equal(control("--session", "s1", "--key", "window-1", "status"), "AI Talks voice mode is off.")
    await new Promise((resolve) => setTimeout(resolve, 900))
    assert.deepEqual(messages, [])
    control("--session", "s1", "--key", "window-1", "on")
    await waitFor(() => messages.includes("listen"))
    assert.equal(readClaudeState(paths, "s1").enabled, true)
    const exited = new Promise((resolve) => child.on("exit", resolve))
    child.kill("SIGTERM")
    await exited
    assert.equal(readClaudeState(paths, "s1").enabled, false)
    assert.equal(readClaudeState(paths, "s2").enabled, true)
  } finally {
    child.kill("SIGKILL")
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Stop hook sends the last reply to the engine when voice mode is on", async () => {
  const { dir, env } = tempEnv()
  const paths = aiTalksPaths(env, "linux")
  writeClaudeState(paths, { enabled: true, mode: "full" })
  const transcript = path.join(dir, "transcript.jsonl")
  writeFileSync(
    transcript,
    JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Hello from Claude." }] } }),
  )
  const received = []
  const server = await startFakeEngine(paths.socketPath, (message, socket) => {
    received.push(message)
    if (message?.type === "say") {
      // No speaking_finished: the hook must not wait for the speech to end.
      socket.write(`${JSON.stringify({ type: "speaking_started", id: message.id })}\n`)
    }
    if (message?.type === "ping") socket.write(`${JSON.stringify({ type: "pong" })}\n`)
  })
  try {
    const child = spawn(process.execPath, [path.join(CLAUDE_DIR, "hook-stop.mjs")], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    })
    let stderr = ""
    child.stderr.on("data", (chunk) => (stderr += chunk.toString()))
    child.stdin.end(JSON.stringify({ transcript_path: transcript, stop_hook_active: false }))
    const code = await new Promise((resolve) => child.on("exit", resolve))
    assert.equal(code, 0, stderr)
    await waitFor(() => received.length > 0)
    assert.equal(received[0].type, "say")
    assert.equal(received[0].text, "Hello from Claude.")
    assert.equal(received[0].client, "claude-hook")
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Stop hook does not repeat a reply when the transcript catches up later", async () => {
  const { dir, env } = tempEnv()
  const paths = aiTalksPaths(env, "linux")
  writeClaudeState(paths, { enabled: true, mode: "full" })
  const transcript = path.join(dir, "transcript.jsonl")
  const received = []
  const server = await startFakeEngine(paths.socketPath, (message, socket) => {
    received.push(message)
    if (message?.type === "ping") socket.write(`${JSON.stringify({ type: "pong" })}\n`)
  })
  const runStop = (input) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(CLAUDE_DIR, "hook-stop.mjs")], {
        env,
        stdio: ["pipe", "pipe", "pipe"],
      })
      child.stdin.end(JSON.stringify(input))
      child.on("exit", resolve)
    })
  try {
    await runStop({ transcript_path: transcript, last_assistant_message: "Late reply.", stop_hook_active: false })
    writeFileSync(
      transcript,
      JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "Late reply." }] } }),
    )
    await runStop({ transcript_path: transcript, last_assistant_message: "Late reply.", stop_hook_active: false })
    await waitFor(() => received.some((message) => message?.type === "say"))
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(received.filter((message) => message?.type === "say").length, 1)
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Stop hook is silent when voice mode is off", async () => {
  const { dir, env } = tempEnv()
  const paths = aiTalksPaths(env, "linux")
  writeClaudeState(paths, { enabled: false, mode: "full" })
  try {
    const child = spawn(process.execPath, [path.join(CLAUDE_DIR, "hook-stop.mjs")], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    })
    child.stdin.end(JSON.stringify({ transcript_path: path.join(dir, "none"), stop_hook_active: false }))
    const code = await new Promise((resolve) => child.on("exit", resolve))
    assert.equal(code, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("bridge connects to the engine when voice mode is on and prints transcripts", async () => {
  const { dir, env } = tempEnv()
  const paths = aiTalksPaths(env, "linux")
  writeClaudeState(paths, { enabled: true, mode: "full" })
  let channelSocket = null
  const messages = []
  const server = await startFakeEngine(paths.socketPath, (message, socket) => {
    messages.push(message)
    channelSocket = socket
    if (message?.type === "listen") {
      socket.write(`${JSON.stringify({ type: "listening", session: "claude", echo_cancel: false })}\n`)
    }
  })
  const child = spawn(process.execPath, [path.join(CLAUDE_DIR, "bridge.mjs")], {
    env,
    stdio: ["pipe", "pipe", "pipe"],
  })
  let stdout = ""
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk) => (stdout += chunk))
  try {
    await waitFor(() => messages.some((message) => message?.type === "listen"), 5000)
    assert.equal(messages.find((message) => message?.type === "listen").session, "claude")
    await waitFor(() => channelSocket !== null, 5000)
    channelSocket.write(`${JSON.stringify({ type: "transcript", text: "Hello Claude", session: "claude" })}\n`)
    for (const [type, session] of [["speech_started", "claude"], ["no_speech", "claude"], ["speech_started", "other"]]) {
      channelSocket.write(`${JSON.stringify({ type, session })}\n`)
    }
    await waitFor(() => stdout.includes("Hello Claude"), 5000)
    const line = stdout.split("\n").find((l) => l.includes("Hello Claude"))
    assert.deepEqual(JSON.parse(line), { type: "transcript", text: "Hello Claude" })
    await waitFor(() => stdout.includes("no_speech"))
    assert.equal(stdout.split("speech_started").length - 1, 1)
  } finally {
    child.kill("SIGTERM")
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("installer links the plugin and removes the older standalone setup", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ai-talks-install-"))
  const home = path.join(dir, "home")
  mkdirSync(path.join(home, ".claude", "skills", "talk"), { recursive: true })
  const mcpPath = path.join(home, ".claude.json")
  const settingsPath = path.join(home, ".claude", "settings.json")
  writeFileSync(
    mcpPath,
    JSON.stringify({
      keep: true,
      mcpServers: {
        other: { command: "x" },
        "ai-talks": { command: "node", args: [path.join(CLAUDE_DIR, "channel.mjs")] },
      },
    }),
  )
  writeFileSync(
    settingsPath,
    JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: "command", command: "existing" }] },
          { hooks: [{ type: "command", command: `node "${path.join(CLAUDE_DIR, "hook-stop.mjs")}"` }] },
        ],
      },
    }),
  )
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude"), AI_TALKS_CLAUDE_MCP_CONFIG: mcpPath }
  try {
    for (let run = 0; run < 2; run++) {
      const child = spawn(process.execPath, [path.join(CLAUDE_DIR, "install-claude.mjs")], { env, stdio: "pipe" })
      const code = await new Promise((resolve) => child.on("exit", resolve))
      assert.equal(code, 0)
    }
    const mcp = JSON.parse(readFileSync(mcpPath, "utf8"))
    assert.equal(mcp.keep, true)
    assert.ok(mcp.mcpServers.other)
    assert.equal(mcp.mcpServers["ai-talks"], undefined)
    const settings = JSON.parse(readFileSync(settingsPath, "utf8"))
    const stops = JSON.stringify(settings.hooks.Stop)
    assert.ok(stops.includes("existing"))
    assert.equal((stops.match(/hook-stop\.mjs/g) ?? []).length, 0)
    assert.equal(settings.enabledPlugins["ai-talks@skills-dir"], true)
    const manifest = JSON.parse(readFileSync(path.join(home, ".claude", "skills", "ai-talks", ".claude-plugin", "plugin.json"), "utf8"))
    assert.equal(manifest.name, "ai-talks")
    const hooks = JSON.parse(readFileSync(path.join(home, ".claude", "skills", "ai-talks", "hooks", "hooks.json"), "utf8"))
    assert.ok(Array.isArray(hooks.modules) && hooks.modules.includes("./register.js"))
    assert.ok(JSON.stringify(hooks.hooks.Stop).includes("hook-stop.mjs"))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("installer never overwrites a settings file it cannot read, and accepts a byte order mark", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ai-talks-install-"))
  const claude = path.join(dir, ".claude")
  const settingsPath = path.join(claude, "settings.json")
  mkdirSync(claude, { recursive: true })
  const env = { ...process.env, HOME: dir, CLAUDE_CONFIG_DIR: claude, AI_TALKS_CLAUDE_MCP_CONFIG: path.join(dir, ".claude.json") }
  const install = () =>
    new Promise((resolve) => spawn(process.execPath, [path.join(CLAUDE_DIR, "install-claude.mjs")], { env }).on("exit", resolve))
  try {
    writeFileSync(settingsPath, '{ "model": "opus", ')
    assert.equal(await install(), 1)
    assert.equal(readFileSync(settingsPath, "utf8"), '{ "model": "opus", ')
    writeFileSync(settingsPath, '\uFEFF{ "model": "opus" }')
    assert.equal(await install(), 0)
    assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).model, "opus")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

const say = (uuid, text) => ({ type: "assistant", uuid, message: { role: "assistant", content: [{ type: "text", text }] } })
const toolUse = { type: "assistant", uuid: "tu", message: { role: "assistant", content: [{ type: "tool_use", id: "t" }] } }
const toolResult = { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t" }] } }
const prompt = (content, extra = {}) => ({ type: "user", message: { role: "user", content }, ...extra })

async function narrationSetup(mode = "stream") {
  const { dir, env } = tempEnv()
  const paths = aiTalksPaths(env, "linux")
  writeClaudeState(paths, { enabled: true, mode }, "s1")
  const spoken = []
  const messages = []
  const server = await startFakeEngine(paths.socketPath, (message, socket) => {
    if (message) messages.push(message)
    if (message?.type === "say") spoken.push(message.text)
    if (message?.type === "ping") socket.write(`${JSON.stringify({ type: "pong" })}\n`)
  })
  const transcript = path.join(dir, "t.jsonl")
  const hook = async (file, input = {}) => {
    const child = spawn(process.execPath, [path.join(CLAUDE_DIR, file)], { env, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stdin.on("error", () => {})
    child.stdin.end(JSON.stringify({ session_id: "s1", transcript_path: transcript, ...input }))
    const code = await new Promise((resolve) => child.on("close", resolve))
    assert.equal(code, 0)
    return stdout
  }
  return {
    paths,
    env,
    messages,
    spoken,
    hook,
    write: (entries) => writeFileSync(transcript, entries.map((entry) => JSON.stringify(entry)).join("\n")),
    close: () => {
      server.close()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

const use = (id, messageId) => ({ type: "assistant", message: { id: messageId, role: "assistant", content: [{ type: "tool_use", id }] } })
const note = (thinking) => ({ type: "assistant", message: { role: "assistant", content: [{ type: "thinking", thinking }] } })

test("stepAssistantTexts returns only the current step's words", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ai-talks-step-"))
  try {
    const file = path.join(dir, "t.jsonl")
    const entries = [
      say("old", "Old turn."),
      prompt("go"),
      say("a", "Opening the page."),
      use("one"),
      toolResult,
      { type: "api-request-blob", hash: "h", message: { role: "assistant", content: [{ type: "text", text: "Opening the page." }] } },
      prompt("loaded skill", { isMeta: true }),
      { ...say("side", "Subagent text."), isSidechain: true },
      note(""),
      say("b", "Looking at the picture."),
      use("two"),
      toolResult,
      note(""),
      note("The picture shows four packages."),
      use("three"),
      toolResult,
      note("x".repeat(2000)),
      use("four"),
    ]
    writeFileSync(file, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n{"half`)
    const texts = (id) => stepAssistantTexts(file, id).map((entry) => entry.text)
    assert.deepEqual(texts("one"), ["Opening the page."])
    assert.deepEqual(texts("two"), ["Looking at the picture."])
    assert.deepEqual(texts("three"), ["The picture shows four packages."])
    assert.deepEqual(texts("four"), [])
    const blob = { type: "api-request-blob", message: { role: "assistant", content: [{ type: "text", text: "A copy." }] } }
    writeFileSync(file, [say("a", "The reply."), blob].map((entry) => JSON.stringify(entry)).join("\n"))
    assert.equal(lastAssistantEntry(file).text, "The reply.")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("an earlier sentence is not repeated when the spoken record is lost or an entry is saved again", async () => {
  const t = await narrationSetup()
  try {
    const again = (uuid, text) => ({ ...say(uuid, text), message: { ...say(uuid, text).message, id: "m1" } })
    const first = [prompt("go"), again("a", "Opening the page."), use("one", "m1")]
    t.write(first)
    await t.hook("hook-narrate.mjs", { tool_use_id: "one" })
    t.write([prompt("go"), again("other-uuid", "Opening the page."), use("one", "m1")])
    await t.hook("hook-narrate.mjs", { tool_use_id: "one" })
    assert.deepEqual(t.spoken, ["Opening the page."])
    rmSync(path.join(t.paths.dataDir, "claude-spoken"), { recursive: true })
    t.write([...first, toolResult, say("b", "Looking at the picture."), use("two", "m2")])
    await t.hook("hook-narrate.mjs", { tool_use_id: "two" })
    assert.deepEqual(t.spoken, ["Opening the page.", "Looking at the picture."])
  } finally {
    t.close()
  }
})

test("narration speaks each text once, also with parallel tool calls, and Stop speaks only the reply", async () => {
  const t = await narrationSetup()
  try {
    const first = [prompt("go"), say("a", "Opening the page."), toolUse]
    t.write(first)
    const outputs = await Promise.all([t.hook("hook-narrate.mjs"), t.hook("hook-narrate.mjs"), t.hook("hook-narrate.mjs")])
    assert.deepEqual(outputs, ["", "", ""])
    assert.deepEqual(t.spoken, ["Opening the page."])
    t.write([...first, toolResult, say("b", "Looking at the picture."), toolUse])
    await t.hook("hook-narrate.mjs")
    t.write([...first, toolResult, say("b", "Looking at the picture."), toolUse, toolResult, say("c", "Done.")])
    await t.hook("hook-stop.mjs", { last_assistant_message: "Done." })
    assert.deepEqual(t.spoken, ["Opening the page.", "Looking at the picture.", "Done."])
  } finally {
    t.close()
  }
})

test("Stop does not repeat a narrated text, and trusts the hook input over a stale transcript", async () => {
  const t = await narrationSetup()
  try {
    t.write([prompt("go"), say("a", "Saving it."), toolUse])
    await t.hook("hook-narrate.mjs")
    await t.hook("hook-stop.mjs")
    assert.deepEqual(t.spoken, ["Saving it."])
    await t.hook("hook-stop.mjs", { last_assistant_message: "All saved." })
    assert.deepEqual(t.spoken, ["Saving it.", "All saved."])
  } finally {
    t.close()
  }
})

test("full mode and subagents are not narrated", async () => {
  for (const [mode, input] of [["full", {}], ["stream", { agent_id: "x" }]]) {
    const t = await narrationSetup(mode)
    try {
      t.write([prompt("go"), say("a", "Opening the page."), toolUse])
      await t.hook("hook-narrate.mjs", input)
      assert.deepEqual(t.spoken, [])
    } finally {
      t.close()
    }
  }
})

test("a silent engine cannot hold up a tool call", async () => {
  const { dir, env } = tempEnv()
  const paths = aiTalksPaths(env, "linux")
  writeClaudeState(paths, { enabled: true, mode: "stream" }, "s1")
  const transcript = path.join(dir, "t.jsonl")
  writeFileSync(transcript, JSON.stringify(say("a", "Hello.")))
  const server = await startFakeEngine(paths.socketPath, () => {})
  try {
    const started = Date.now()
    const child = spawn(process.execPath, [path.join(CLAUDE_DIR, "hook-narrate.mjs")], { env, stdio: ["pipe", "pipe", "pipe"] })
    child.stdin.end(JSON.stringify({ session_id: "s1", transcript_path: transcript }))
    assert.equal(await new Promise((resolve) => child.on("exit", resolve)), 0)
    assert.ok(Date.now() - started < 4000)
  } finally {
    server.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("prompt hook instructs the assistant only while voice mode is on", async () => {
  const t = await narrationSetup()
  try {
    const context = async () => JSON.parse(await t.hook("hook-prompt.mjs")).hookSpecificOutput.additionalContext
    markStreaming(t.paths, "s1")
    assert.match(await context(), /Before every tool call/)
    assert.equal(isStreaming(t.paths, "s1"), false)
    writeClaudeState(t.paths, { enabled: true, mode: "full" }, "s1")
    assert.match(await context(), /after the turn finishes/)
    writeClaudeState(t.paths, { enabled: false, mode: "full" }, "s1")
    assert.equal(await t.hook("hook-prompt.mjs"), "")
  } finally {
    t.close()
  }
})

test("narration waits for a sentence that is saved just after the hook starts", async () => {
  const t = await narrationSetup()
  try {
    t.write([prompt("go")])
    const running = t.hook("hook-narrate.mjs", { tool_use_id: "t" })
    await new Promise((resolve) => setTimeout(resolve, 250))
    t.write([prompt("go"), say("a", "Running the date command."), toolUse])
    await running
    assert.deepEqual(t.spoken, ["Running the date command."])
  } finally {
    t.close()
  }
})

test("bridge streams the text being written, and the hooks then stay silent", async () => {
  const t = await narrationSetup()
  const { env } = t
  const events = t.messages
  const child = spawn(process.execPath, [path.join(CLAUDE_DIR, "bridge.mjs"), "s1"], { env, stdio: ["pipe", "pipe", "pipe"] })
  let stdout = ""
  child.stdout.on("data", (chunk) => (stdout += chunk))
  try {
    await waitFor(() => stdout.includes("speech_endpoint") && events.some((event) => event.type === "listen"))
    const endpoint = JSON.parse(stdout.split("\n").find((line) => line.includes("speech_endpoint")))
    const post = async (token, body) =>
      (await fetch(`http://127.0.0.1:${endpoint.port}/`, { method: "POST", headers: { "x-ai-talks-token": token }, body: JSON.stringify(body) })).status
    const body = {
      session: "s1",
      events: [
        { type: "stream_start", id: "x" },
        { type: "stream_delta", id: "x", delta: "Opening the page." },
        { type: "shutdown" },
        { type: "stream_end", id: "x" },
      ],
    }
    assert.equal(await post("wrong", body), 403)
    assert.equal(isStreaming(t.paths, "s1"), false)
    assert.equal(await post(endpoint.token, body), 204)
    await waitFor(() => events.some((event) => event.type === "stream_end"))
    assert.deepEqual(events.map((event) => event.type), ["listen", "stream_start", "stream_delta", "stream_end"])
    assert.equal(isStreaming(t.paths, "s1"), true)

    t.write([prompt("go"), say("a", "Opening the page."), toolUse])
    await t.hook("hook-narrate.mjs", { tool_use_id: "t" })
    await t.hook("hook-stop.mjs", { last_assistant_message: "All done." })
    assert.deepEqual(t.spoken, [])
    // The marker covers one turn only: without streaming, the hooks speak again.
    await t.hook("hook-stop.mjs", { last_assistant_message: "Next reply." })
    assert.deepEqual(t.spoken, ["Next reply."])
  } finally {
    const exited = new Promise((resolve) => child.on("exit", resolve))
    child.kill("SIGTERM")
    await exited
    t.close()
  }
})

test("a marker left by a bridge that is gone does not silence the hooks", async () => {
  const t = await narrationSetup()
  try {
    const dir = path.join(t.paths.dataDir, "claude-spoken", "s1")
    mkdirSync(dir, { recursive: true })
    for (const pid of ["", "999999999"]) {
      writeFileSync(path.join(dir, "streaming"), pid)
      assert.equal(isStreaming(t.paths, "s1"), false)
    }
  } finally {
    t.close()
  }
})

test("the installed copy uses the engine folder recorded by the installer", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "ai-talks-repo-"))
  const addEngine = (dir) => {
    mkdirSync(path.join(dir, "engine", "ai_talks"), { recursive: true })
    writeFileSync(path.join(dir, "engine", "ai_talks", "__main__.py"), "")
    return dir
  }
  try {
    const plugin = path.join(home, ".claude", "skills", "ai-talks")
    mkdirSync(plugin, { recursive: true })
    const installed = path.join(home, ".local", "share", "ai-talks", "app")
    assert.equal(findRepo(home, {}, "linux", plugin), installed)
    addEngine(installed)
    assert.equal(findRepo(home, {}, "linux", plugin), installed)
    const custom = addEngine(path.join(home, "custom"))
    writeFileSync(path.join(plugin, "install.json"), JSON.stringify({ home: custom }))
    assert.equal(findRepo(home, {}, "linux", plugin), custom)
    assert.equal(findRepo(home, {}, "linux", path.join(custom, "claude")), custom)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
