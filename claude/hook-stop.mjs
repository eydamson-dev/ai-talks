#!/usr/bin/env node
// Claude Code Stop hook: speak the assistant's final reply through the AI Talks engine.
import { createHash } from "node:crypto"
import { ClaudeLog, aiTalksPaths } from "./ipc.mjs"
import { readHookInput, speak } from "./speak.mjs"
import { claimSpoken, clearSpoken, isStreaming, readClaudeState } from "./state.mjs"
import { lastAssistantEntry } from "./transcript.mjs"

const paths = aiTalksPaths()
const log = new ClaudeLog(paths.logDir)

try {
  const input = await readHookInput()
  const state = readClaudeState(paths, input.session_id)
  if (state.enabled) {
    if (!input.stop_hook_active) {
      const entry = lastAssistantEntry(String(input.transcript_path ?? ""))
      // The transcript can lag behind the turn, so the reply in the hook input wins.
      const final = typeof input.last_assistant_message === "string" ? input.last_assistant_message.trim() : ""
      const text = final || entry?.text || ""
      // Already narrated when the turn ended on a tool call.
      const streamed = state.mode === "stream" && isStreaming(paths, input.session_id)
      const sameAsEntry = !!entry && entry.text === text
      const textId = text
        ? `text-${createHash("sha256").update(text).digest("hex").slice(0, 32)}`
        : ""
      let spoken = streamed
      if (text && !spoken) {
        if (sameAsEntry && !claimSpoken(paths, input.session_id, entry.id)) spoken = true
        if (!spoken && !claimSpoken(paths, input.session_id, textId)) spoken = true
      }
      if (text && !spoken) await speak(paths, log, "stop hook", text)
      clearSpoken(paths, input.session_id, sameAsEntry ? entry.id : textId || entry?.id)
    }
  }
} catch (error) {
  log.write(`stop hook error: ${String(error)}`)
}
process.exit(0)
