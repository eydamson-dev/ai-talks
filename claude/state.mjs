// Voice-mode state shared by the Claude Code mod, bridge, Stop hook and /talk control.
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"

export function claudeStatePath(paths) {
  return process.env.AI_TALKS_CLAUDE_STATE ?? path.join(paths.dataDir, "claude-voice.json")
}

export function readClaudeState(paths) {
  try {
    const data = JSON.parse(readFileSync(claudeStatePath(paths), "utf8"))
    return { enabled: Boolean(data?.enabled), mode: data?.mode === "stream" ? "stream" : "full" }
  } catch {
    return { enabled: false, mode: "full" }
  }
}

export function writeClaudeState(paths, state) {
  const file = claudeStatePath(paths)
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeFileSync(file, `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`)
  try {
    chmodSync(file, 0o600)
  } catch {}
  return file
}

// One empty file per spoken message. Creating it is atomic, so parallel hooks never speak a text twice.
function spokenDir(paths, sessionId) {
  return path.join(paths.dataDir, "claude-spoken", String(sessionId || "unknown").replace(/[^\w-]/g, "_"))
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

/** Forget a finished turn's messages, except the last one. */
export function clearSpoken(paths, sessionId, keepId) {
  const dir = spokenDir(paths, sessionId)
  const keep = String(keepId ?? "").replace(/[^\w-]/g, "_")
  try {
    for (const name of readdirSync(dir)) if (name !== keep) rmSync(path.join(dir, name), { force: true })
  } catch {}
}
