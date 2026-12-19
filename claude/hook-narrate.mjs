#!/usr/bin/env node
// Claude Code PreToolUse hook: in stream mode, speak what the assistant wrote before this tool call,
// unless the mod already streamed it.
// Prints nothing and always exits 0, so it can never block or change a tool call.
import { ClaudeLog, voiceTalkPaths } from "./ipc.mjs"
import { readHookInput, speak } from "./speak.mjs"
import { claimSpoken, isStreaming, readClaudeState } from "./state.mjs"
import { stepAssistantTexts, waitForToolUse } from "./transcript.mjs"

const paths = voiceTalkPaths()
const log = new ClaudeLog(paths.logDir)

try {
  const input = await readHookInput()
  const state = readClaudeState(paths, input.session_id)
  if (state.enabled && state.mode === "stream") {
    // Subagents share the main transcript; only the main conversation is narrated.
    if (!input.agent_id && !isStreaming(paths, input.session_id)) {
      const transcript = String(input.transcript_path ?? "")
      if (input.tool_use_id && !(await waitForToolUse(transcript, input.tool_use_id))) {
        log.write("narration: the tool call is not in the transcript yet")
      }
      const fresh = stepAssistantTexts(transcript, input.tool_use_id).filter((entry) =>
        claimSpoken(paths, input.session_id, entry.id),
      )
      if (fresh.length) log.write(`narration claims ${fresh.map((entry) => entry.id).join(" ")} before ${input.tool_name}`)
      if (fresh.length) await speak(paths, log, "narration", fresh.map((entry) => entry.text).join("\n"))
    }
  }
} catch (error) {
  log.write(`narration error: ${String(error)}`)
}
process.exit(0)
