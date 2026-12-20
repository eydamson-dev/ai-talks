function extractString(input: unknown, keys: string[]): string | null {
  if (!input || typeof input !== "object") return null
  const record = input as Record<string, unknown>
  for (const key of keys) {
    const value = record[key]
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return null
}

function extractDescription(input: unknown): string | null {
  if (!input || typeof input !== "object") return null
  const record = input as Record<string, unknown>
  for (const key of ["description", "summary", "title", "explanation"]) {
    const value = record[key]
    if (typeof value !== "string") continue
    let text = value.replace(/\s+/g, " ").trim()
    if (text.length < 4) continue
    text = text.replace(/[.;:,!\s]+$/, "")
    if (!text) continue
    if (/[`{}<>]/.test(text)) continue
    if (text.length > 80) {
      const cut = text.lastIndexOf(" ", 78)
      text = text.slice(0, cut > 40 ? cut : 78).trim()
    }
    text = text[0]!.toUpperCase() + text.slice(1)
    if (!/[.!?]$/.test(text)) text += "."
    return text
  }
  return null
}

function baseName(value: string): string | null {
  if (value.length > 80 || /^https?:\/\//i.test(value)) return null
  const base = value.split(/[\\/]/).filter(Boolean).pop()
  if (!base || base.length > 48) return null
  return base
}

/** Short spoken phrase that acknowledges a voice turn while the model starts. */
export function bridgePhrase(text: string): string {
  const t = text.toLowerCase()
  if (/\b(stop|wait|hold on|never\s?mind|cancel)\b/.test(t)) return "Okay."
  if (/\bstart\b.*\bdemo\b/.test(t)) return "Okay, starting the demo."
  if (/\bstop\b.*\bdemo\b/.test(t)) return "Okay, stopping the demo."
  if (/\bdo what i (asked|requested)\b/.test(t)) return "Okay, doing that now."
  if (/\bwhat('s| is)?\s+(happening|going on)\b/.test(t)) return "Here's what's happening."
  if (/\bwhat\s+are\s+you\s+(working on|doing|thinking about)\b/.test(t)) {
    return "Here's what I'm working on."
  }
  if (/\b(what|why|how|when|where|who|which|could you|can you|would you|do you|does|did|is it|are you|should)\b/.test(t)) {
    return "Let me check."
  }
  if (/\b(make|change|add|remove|show|open|start|stop|tell|explain|describe|demo|run)\b/.test(t)) {
    return "Okay, one moment."
  }
  return "Got it."
}

function describeDemoScript(script: string): string {
  const name = (baseName(script) ?? "").toLowerCase()
  if (/overview/.test(name)) return "Opening the Overview tab and taking a screenshot."
  if (/read|inspect|solution-tab/.test(name)) return "Reading the solution page tabs."
  if (/dashboard|menu|t1/.test(name)) return "Checking the dashboard and menu."
  if (/solution/.test(name)) return "Checking the solution page."
  if (/\.wav|audio|tts|say/.test(name)) return "Checking the audio output."
  return "Running a browser step for the demo."
}

function describeCommand(input: unknown): string | null {
  const command = extractString(input, ["command"])
  if (!command) return null
  const c = command.toLowerCase()

  if (/\.runs\/demo\/\S+\.cjs/.test(c)) {
    const match = c.match(/\.runs\/demo\/(\S+\.cjs)/)
    if (match) return describeDemoScript(match[1]!)
  }
  if (/\bbrowser\.cjs\b/.test(c)) {
    return c.includes(" stop") ? "Closing the demo browser." : "Starting the visible demo browser."
  }
  if (/ai-talks\/logs|opencode-plugin\.log|engine\.log/.test(c)) {
    return "Checking the voice conversation logs."
  }
  if (/\bai_talks\b|\bengine\.sock\b|\bparecord\b|\bpw-play\b/.test(c) && /\bkill|pkill|rm\b/.test(c)) {
    return "Restarting the voice engine."
  }
  if (/\b(tsc|typecheck|unittest|node --test)\b|\b(pnpm|npm|yarn)\b.*\b(test|typecheck|lint|--test)\b/.test(c)) {
    return "Running the tests and type checks."
  }
  if (/\bgit\b/.test(c)) return "Checking the repository status."
  if (/\b(ai_talks|ai-talks|parecord|pw-play|pactl)\b/.test(c)) {
    return "Checking the voice engine and audio devices."
  }
  if (/\b(docker|psql)\b/.test(c)) return "Checking the database and running services."
  if (/\b(opencode|api)\b/.test(c) && /\b(reload|post|get)\b/.test(c)) {
    return "Checking or updating the OpenCode session."
  }
  if (/docs\/implementation|milestone-reports|plans\/m13/.test(c)) {
    return "Reading the milestone plans and reports."
  }
  if (/\b(curl|wget)\b/.test(c)) return "Checking the app's responses."
  if (/\bpython3?\b/.test(c) && /demo|browser|screen/.test(c)) {
    return "Running a browser step for the demo."
  }
  return null
}

function describeFileTool(tool: string, input: unknown): string | null {
  const file = extractString(input, ["filePath", "file_path", "path", "file"])
  const name = file ? baseName(file) : null
  if (/\b(read|view|open_file)\b/.test(tool)) {
    return name ? `Reading ${name}.` : null
  }
  if (/\b(write|edit|patch|apply)\b/.test(tool)) {
    return name ? `Updating ${name}.` : null
  }
  if (/\b(grep|glob|search|find)\b/.test(tool)) {
    const pattern = extractString(input, ["pattern", "query", "q"])
    if (pattern && /^[\w .-]{2,30}$/.test(pattern)) return `Searching for "${pattern}".`
    return null
  }
  return null
}

/** Turn a concrete progress phrase into a continuation phrase such as "Still checking...". */
export function continuePhrase(progress: string): string | null {
  const text = progress.trim().replace(/[.!?]+$/, "")
  if (!text) return null
  const lower = text[0]!.toLowerCase() + text.slice(1)
  if (
    /^(opening|taking|checking|reading|running|driving|looking|updating|searching|working|reviewing|preparing|starting|stopping|inspecting|restarting|closing)\b/.test(
      lower,
    )
  ) {
    return `Still ${lower}.`
  }
  return null
}

/**
 * A continuation filler for one progress phrase: at most once per phrase and never
 * the same sentence twice in a row.
 */
export function continuationPhrase(
  progress: string,
  lastSpokenPhrase: string,
  continuationSpokenFor: string,
): string | null {
  if (!progress || continuationSpokenFor === progress) return null
  const phrase = continuePhrase(progress)
  if (!phrase || phrase === lastSpokenPhrase) return null
  return phrase
}

/** Split complete sentences from streamed reasoning text. */
export function takeThoughtSentences(text: string): { sentences: string[]; rest: string } {
  const sentences: string[] = []
  let rest = text
  for (;;) {
    const match = rest.match(/^(.*?[.!?])(?:\s+|$)/s)
    if (!match) break
    const sentence = match[1]?.trim()
    if (!sentence) break
    sentences.push(sentence)
    rest = rest.slice(match[0].length).trimStart()
  }
  return { sentences, rest }
}

function finishThoughtPhrase(text: string, maxWords = 26): string | null {
  const clean = text.trim().replace(/[.?!]+$/, "")
  if (!clean) return null
  let words = clean.split(/\s+/).filter(Boolean)
  if (words.length > maxWords) words = words.slice(0, maxWords)
  while (
    words.length > 3 &&
    /^(a|an|the|of|to|and|or|in|on|for|about|with|from|that|which|as|at|by)$/i.test(words[words.length - 1]!)
  ) {
    words.pop()
  }
  if (words.length < 2) return null
  const phrase = words.join(" ")
  return `${phrase[0]!.toUpperCase()}${phrase.slice(1)}.`
}

/**
 * Turn one reasoning sentence into a short spoken thought: a plan such as
 * "I'll check the tests", a finding or a hypothesis, or null to skip.
 */
export function summarizeThought(sentence: string): string | null {
  let text = sentence
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (!text) return null
  if (/https?:\/\/|\/home\/|~\/|\.runs\/|[{}<>]|sk-[A-Za-z0-9]|password|token=/i.test(text)) return null
  if (/^(the user|user|the person|they)\b/i.test(text)) return null
  if (/\b(the user (asks|wants|said|is asking|is requesting)|user's (message|request))\b/i.test(text)) return null
  text = text.replace(/^(?:okay|alright|so|now|next|first|then|hmm|well)[,\s]+/i, "")
  if (/^(?:i|we)\s+(?:shouldn't|should not|won't|will not|don't|do not|cannot|can't|must not|mustn't|need not|never)\b/i.test(text)) {
    return null
  }
  const explanatory = text.match(
    /^(i\s+think(?:\s+that)?|i\s+believe(?:\s+that)?|i\s+suspect(?:\s+that)?|i\s+see(?:\s+that)?|i\s+notice(?:\s+that)?|i\s+found(?:\s+that)?|it\s+looks\s+like|it\s+seems(?:\s+like)?|it\s+appears(?:\s+(?:that|to\s+be))?|the\s+(?:problem|issue|cause|reason|trouble)\s+is|this\s+(?:means|suggests|explains)|that\s+(?:means|suggests|explains)|maybe|probably|perhaps|likely|let's)\s+(.+)$/i,
  )
  if (explanatory) {
    let lead = explanatory[1]!.trim()
    if (/^i\s+believe/i.test(lead)) lead = "I think"
    else if (/^i\s+(?:see|notice)/i.test(lead)) lead = "It looks like"
    else if (/^i\s+(?:think|suspect|found)\s+that$/i.test(lead)) lead = lead.replace(/\s+that$/i, "")
    else lead = `${lead[0]!.toUpperCase()}${lead.slice(1)}`
    const rest = explanatory[2]!.trim().replace(/[.?!]+$/, "")
    if (!rest || /^(not|avoid|never|ignore)\b/i.test(rest)) return null
    return finishThoughtPhrase(`${lead} ${rest}`)
  }
  const match = text.match(
    /^(?:i(?:'ll|\s+(?:need to|should|will|can|have to|am going to|want to))|we(?:'ll|\s+(?:need to|should|will|can|have to|are going to|want to))|let me|need to|have to|next(?:,?\s+i(?:'ll|\s+will))?|first(?:,?\s+i(?:'ll|\s+will))?|then(?:,?\s+i(?:'ll|\s+will))?)\s+(.+)$/i,
  )
  if (!match) return null
  let rest = (match[1] ?? "").trim().replace(/[.?!]+$/, "")
  if (!rest || /^(not|avoid|never|ignore)\b/i.test(rest)) return null
  rest = rest[0]!.toLowerCase() + rest.slice(1)
  const phrase = finishThoughtPhrase(rest)
  if (!phrase) return null
  return `I'll ${phrase[0]!.toLowerCase()}${phrase.slice(1)}`
}

/** Short spoken summary of what a tool call is about to do, or null if unknown. */
export function describeTool(name: string, input: unknown): string | null {
  const tool = (name ?? "").trim().toLowerCase()
  if (/^todo/.test(tool)) return null
  const description = extractDescription(input)
  if (description) return description
  const command = describeCommand(input)
  if (command) return command
  const filePhrase = describeFileTool(tool, input)
  if (filePhrase) return filePhrase
  if (/browser|playwright|chrome|navigate|screenshot|snapshot|tab/.test(tool)) {
    const url = extractString(input, ["url"])
    if (url) {
      try {
        return `Checking ${new URL(url).hostname}.`
      } catch {
        // ignore malformed URLs
      }
    }
    return null
  }
  if (/webfetch|websearch|web_search/.test(tool)) {
    const url = extractString(input, ["url"])
    if (url) {
      try {
        return `Looking up ${new URL(url).hostname}.`
      } catch {
        // ignore malformed URLs
      }
    }
    return null
  }
  return null
}
