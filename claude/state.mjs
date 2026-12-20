// Voice-mode state shared by the Claude Code mod, bridge, Stop hook and /talk control.
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"

export function claudeStatePath(paths) {
  return process.env.AI_TALKS_CLAUDE_STATE ?? path.join(paths.dataDir, "claude-voice.json")
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8")) ?? {}
  } catch {
    return {}
  }
}

function writeJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`)
  try {
    chmodSync(file, 0o600)
  } catch {}
}

const safeName = (id) => String(id || "unknown").replace(/[^\w-]/g, "_")

// Voice mode is on or off per running Claude Code, under a key the mod makes at start, so it always
// starts off. Hooks only know the session id, which changes on /clear and resume: that id's file
// points at the key.
const sessionsDir = (paths) => path.join(paths.dataDir, "claude-sessions")
const sessionFile = (paths, id) => path.join(sessionsDir(paths), `${safeName(id)}.json`)
const voiceKey = (paths, session) => readJson(sessionFile(paths, session)).voice ?? session

/** Voice state of a session (or of a key). The speaking mode is one setting shared by all sessions. */
export function readClaudeState(paths, session) {
  return {
    enabled: readJson(sessionFile(paths, voiceKey(paths, session))).enabled === true,
    mode: readJson(claudeStatePath(paths)).mode === "full" ? "full" : "stream",
  }
}

export function writeClaudeState(paths, state, session) {
  const file = sessionFile(paths, voiceKey(paths, session))
  if (state.enabled) writeJson(file, { enabled: true })
  else rmSync(file, { force: true })
  writeJson(claudeStatePath(paths), { mode: state.mode })
}

/** Let the hooks of a session find the voice state kept under key. */
export function linkSession(paths, session, key) {
  if (session !== key && voiceKey(paths, session) !== key) writeJson(sessionFile(paths, session), { voice: key })
}

/** Claude Code is closing: forget its voice state and the sessions that pointed at it. */
export function forgetVoice(paths, key) {
  try {
    for (const name of readdirSync(sessionsDir(paths))) {
      const file = path.join(sessionsDir(paths), name)
      if (name === `${safeName(key)}.json` || readJson(file).voice === key) rmSync(file, { force: true })
    }
  } catch {}
}

// One empty file per spoken message. Creating it is atomic, so parallel hooks never speak a text twice.
function spokenDir(paths, sessionId) {
  return path.join(paths.dataDir, "claude-spoken", safeName(sessionId))
}

/** True the first time a message is claimed, false when it was already spoken. */
export function claimSpoken(paths, sessionId, id) {
  const dir = spokenDir(paths, sessionId)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    writeFileSync(path.join(dir, String(id).replace(/[^\w-]/g, "_")), "", { flag: "wx" })
    return true
  } catch (error) {
    if (error?.code === "EEXIST") return false
    throw error
  }
}

function streamMarker(paths, sessionId) {
  return path.join(spokenDir(paths, sessionId), "streaming")
}

/** The bridge is speaking this turn as it is written, so the hooks have nothing to say. */
export function markStreaming(paths, sessionId) {
  mkdirSync(spokenDir(paths, sessionId), { recursive: true, mode: 0o700 })
  writeFileSync(streamMarker(paths, sessionId), String(process.pid))
}

export function isStreaming(paths, sessionId) {
  try {
    process.kill(Number(readFileSync(streamMarker(paths, sessionId), "utf8")) || NaN, 0)
    return true
  } catch {
    return false
  }
}

/** Forget a streaming marker left by an interrupted or finished turn. */
export function clearStreaming(paths, sessionId) {
  try {
    rmSync(streamMarker(paths, sessionId), { force: true })
  } catch {}
}

/** Forget a finished turn's messages, except the last one. */
export function clearSpoken(paths, sessionId, keepId) {
  const dir = spokenDir(paths, sessionId)
  const keep = String(keepId ?? "").replace(/[^\w-]/g, "_")
  try {
    for (const name of readdirSync(dir)) if (name !== keep) rmSync(path.join(dir, name), { force: true })
  } catch {}
}
