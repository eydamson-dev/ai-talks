// Read assistant texts from a Claude Code JSONL transcript.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"

function textFromContent(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content
    .filter((block) => block && typeof block === "object" && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n")
}

function readEntries(transcriptPath) {
  let raw
  try {
    raw = readFileSync(transcriptPath, "utf8")
  } catch {
    return []
  }
  const entries = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue
    try {
      entries.push(JSON.parse(line))
    } catch {
      // a line that is still being written
    }
  }
  return entries
}

function assistantEntry(entry) {
  // Only real messages: "api-request-blob" entries also carry an assistant message, a copy of an earlier one.
  if (entry?.type !== "assistant" || entry.isSidechain) return null
  const text = textFromContent(entry.message?.content).trim()
  return text ? withId(entry, text) : null
}

// The id follows the message and its words, so an entry that is saved again keeps its id.
function withId(entry, text) {
  return { id: createHash("sha256").update(`${entry.message?.id ?? entry.uuid ?? ""}\n${text}`).digest("hex").slice(0, 32), text }
}

// Claude Code sometimes saves a sentence between two steps as a short thinking note instead of text.
const MAX_NOTE_LENGTH = 400
function noteEntry(entry) {
  if (entry?.type !== "assistant" || entry.isSidechain || !Array.isArray(entry.message?.content)) return null
  const text = entry.message.content
    .map((block) => (block?.type === "thinking" && typeof block.thinking === "string" ? block.thinking : ""))
    .join("\n")
    .trim()
  return text && text.length <= MAX_NOTE_LENGTH ? withId(entry, text) : null
}

function isUserEntry(entry) {
  return entry?.type === "user" && !entry.isMeta && !entry.isSidechain
}

function hasToolUse(entry, toolUseId) {
  const content = entry?.message?.content
  return Array.isArray(content) && content.some((block) => block?.type === "tool_use" && block.id === toolUseId)
}

/**
 * Wait until the transcript holds this tool call. Claude Code saves it slightly after the hook starts, and the
 * text before the call is saved first. Gives up after timeoutMs; returns whether the call was found.
 */
export async function waitForToolUse(transcriptPath, toolUseId, timeoutMs = 800) {
  if (!toolUseId) return false
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      if (readFileSync(transcriptPath, "utf8").includes(`"id":"${toolUseId}"`)) return true
    } catch {}
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

/** The newest assistant text as { id, text }, or null. */
export function lastAssistantEntry(transcriptPath) {
  const entries = readEntries(transcriptPath)
  for (let i = entries.length - 1; i >= 0; i--) {
    const found = assistantEntry(entries[i])
    if (found) return found
  }
  return null
}

/**
 * What the assistant wrote for this step: between the previous user message or tool result and the tool call.
 * Never looks further back, so an earlier sentence cannot be spoken again.
 */
export function stepAssistantTexts(transcriptPath, toolUseId) {
  const entries = readEntries(transcriptPath)
  let end = toolUseId ? entries.findLastIndex((entry) => hasToolUse(entry, toolUseId)) : -1
  if (end < 0) end = entries.length - 1
  let start = end
  while (start >= 0 && !isUserEntry(entries[start])) start--
  const step = entries.slice(start + 1, end + 1)
  const texts = step.map(assistantEntry).filter(Boolean)
  return texts.length ? texts : step.map(noteEntry).filter(Boolean)
}
