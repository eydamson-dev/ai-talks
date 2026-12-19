export type TalkMode = "stream" | "full"

export type TalkIntent =
  | { kind: "toggle" }
  | { kind: "on" }
  | { kind: "off" }
  | { kind: "mode"; mode: TalkMode }
  | { kind: "invalid"; arg: string }

export function parseTalkCommand(raw: string): TalkIntent {
  let text = (raw ?? "").trim().toLowerCase()
  // Some clients pass the whole typed line; accept both args-only and full text.
  text = text.replace(/^\/voice-talk:talk(?:\s+|$)/, "").trim()
  text = text.replace(/^\/talk(?:\s+|$)/, "").trim()
  text = text.replace(/^talk(?:\s+|$)/, "").trim()
  if (!text) return { kind: "toggle" }
  if (text === "on" || text === "start") return { kind: "on" }
  if (text === "off" || text === "stop") return { kind: "off" }
  if (text === "stream" || text === "streaming") return { kind: "mode", mode: "stream" }
  if (text === "full" || text === "turn" || text === "complete") return { kind: "mode", mode: "full" }
  return { kind: "invalid", arg: text }
}
