#!/usr/bin/env node
// Control AI Talks voice mode for Claude Code:
//   node control.mjs [--session <id>] [--key <key>] [on|off|toggle|stream|full|status]
// The mod passes its key and the current session id, so that the hooks of that session find the state.
import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { ClaudeLog, aiTalksPaths } from "./ipc.mjs"
import { linkSession, readClaudeState, writeClaudeState } from "./state.mjs"

export function applyControl(arg, paths, session) {
  const intent = String(arg ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\/ai-talks:talk(?:\s+|$)/, "")
    .replace(/^\/talk(?:\s+|$)/, "")
    .replace(/^talk(?:\s+|$)/, "")
    .trim()
  const state = readClaudeState(paths, session)
  let enabled = state.enabled
  let mode = state.mode
  let changed = false
  if (intent === "" || intent === "toggle") {
    enabled = !enabled
    changed = true
  } else if (["on", "start"].includes(intent)) {
    enabled = true
    changed = true
  } else if (["off", "stop"].includes(intent)) {
    enabled = false
    changed = true
  } else if (["stream", "streaming"].includes(intent)) {
    enabled = true
    mode = "stream"
    changed = true
  } else if (["full", "turn", "complete"].includes(intent)) {
    enabled = true
    mode = "full"
    changed = true
  } else if (intent === "status") {
    changed = false
  } else {
    return { ok: false, message: `Unknown argument "${arg}". Use on, off, stream, full, toggle or status.` }
  }
  if (changed) writeClaudeState(paths, { enabled, mode }, session)
  const suffix = enabled ? ` (${mode})` : ""
  return { ok: true, enabled, mode, message: `AI Talks voice mode is ${enabled ? "on" : "off"}${suffix}.` }
}

function isMain() {
  if (!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isMain()) {
  const paths = aiTalksPaths()
  const args = process.argv.slice(2)
  const ids = {}
  while (args[0] === "--session" || args[0] === "--key") ids[args.shift()] = args.shift()
  const arg = args.join(" ")
  if (ids["--key"] && ids["--session"]) linkSession(paths, ids["--session"], ids["--key"])
  const result = applyControl(arg, paths, ids["--key"] ?? ids["--session"])
  new ClaudeLog(paths.logDir).write(`control: ${arg || "toggle"} -> ${result.message}`)
  console.log(result.message)
  process.exit(result.ok ? 0 : 1)
}
