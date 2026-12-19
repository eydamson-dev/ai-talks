#!/usr/bin/env node
// Control AI Talks voice mode for Claude Code:
//   node control.mjs [on|off|toggle|stream|full|status]
import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { ClaudeLog, voiceTalkPaths } from "./ipc.mjs"
import { readClaudeState, writeClaudeState } from "./state.mjs"

export function applyControl(arg, paths) {
  const intent = String(arg ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\/talk(?:\s+|$)/, "")
    .replace(/^talk(?:\s+|$)/, "")
    .trim()
  const state = readClaudeState(paths)
  let enabled = state.enabled
  let mode = state.mode ?? "full"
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
  if (changed) writeClaudeState(paths, { enabled, mode })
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
  const paths = voiceTalkPaths()
  const arg = process.argv.slice(2).join(" ")
  const result = applyControl(arg, paths)
  new ClaudeLog(paths.logDir).write(`control: ${arg || "toggle"} -> ${result.message}`)
  console.log(result.message)
  process.exit(result.ok ? 0 : 1)
}
