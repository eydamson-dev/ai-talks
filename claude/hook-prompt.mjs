#!/usr/bin/env node
// Claude Code UserPromptSubmit hook: tell the assistant that its text is being read aloud.
import { aiTalksPaths } from "./ipc.mjs"
import { readHookInput } from "./speak.mjs"
import { clearStreaming, readClaudeState } from "./state.mjs"

const COMMON =
  "Reply in short, plain spoken sentences. Do not use Markdown, lists, code blocks, file paths or URLs unless the user asks. Keep answers brief and direct."
const STREAM = `Voice mode is active: your text is read aloud and the user hears silence whenever you work without text. Before every tool call, write one short sentence saying in plain words what you are about to do or what you just found. This includes looking at a screenshot or an image. Name the actual task; never use filler such as 'reading the files', 'running a command' or 'still working on it'. Do not repeat in the final reply what you already said. ${COMMON}`
const FULL = `Voice mode is active: your final reply is read aloud after the turn finishes. ${COMMON}`

try {
  const paths = aiTalksPaths()
  const input = await readHookInput()
  if (input.session_id) clearStreaming(paths, input.session_id)
  const state = readClaudeState(paths, input.session_id)
  if (state.enabled) {
    const additionalContext = state.mode === "stream" ? STREAM : FULL
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext } }))
  }
} catch {}
