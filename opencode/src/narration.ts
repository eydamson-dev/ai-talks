function extractString(input: unknown, keys: string[]): string | null {
  if (!input || typeof input !== "object") return null
  const record = input as Record<string, unknown>
  for (const key of keys) {
    const value = record[key]
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return null
}

const GERUNDS: Record<string, string> = {
  be: "being",
  begin: "beginning",
  commit: "committing",
  cut: "cutting",
  debug: "debugging",
  do: "doing",
  get: "getting",
  go: "going",
  lie: "lying",
  plan: "planning",
  put: "putting",
  run: "running",
  see: "seeing",
  set: "setting",
  submit: "submitting",
  stop: "stopping",
}

const ACTION_VERBS = new Set([
  "add",
  "adjust",
  "answer",
  "ask",
  "build",
  "call",
  "capture",
  "change",
  "check",
  "clean",
  "clear",
  "click",
  "close",
  "compare",
  "compile",
  "complete",
  "confirm",
  "continue",
  "copy",
  "create",
  "debug",
  "delete",
  "deploy",
  "describe",
  "download",
  "drive",
  "edit",
  "enhance",
  "examine",
  "explain",
  "extend",
  "fetch",
  "figure",
  "find",
  "finish",
  "fix",
  "grab",
  "grep",
  "install",
  "implement",
  "improve",
  "inspect",
  "investigate",
  "keep",
  "kill",
  "launch",
  "list",
  "load",
  "look",
  "make",
  "mention",
  "monitor",
  "move",
  "navigate",
  "open",
  "parse",
  "patch",
  "pause",
  "play",
  "prepare",
  "print",
  "read",
  "record",
  "refactor",
  "reload",
  "remove",
  "render",
  "rename",
  "replace",
  "respond",
  "restart",
  "review",
  "run",
  "save",
  "search",
  "see",
  "send",
  "set",
  "show",
  "simplify",
  "speak",
  "start",
  "stop",
  "summarize",
  "take",
  "tell",
  "test",
  "trace",
  "transcribe",
  "try",
  "tune",
  "update",
  "use",
  "validate",
  "verify",
  "wait",
  "watch",
  "write",
])

function toGerund(verb: string): string {
  const lower = verb.toLowerCase()
  if (lower.endsWith("ing")) return lower
  if (GERUNDS[lower]) return GERUNDS[lower]
  if (lower.endsWith("ie")) return `${lower.slice(0, -2)}ying`
  if (lower.endsWith("e") && !lower.endsWith("ee") && lower.length > 2) {
    return `${lower.slice(0, -1)}ing`
  }
  return `${lower}ing`
}

/** Gerundize the verb part of a word, keeping leading/trailing punctuation and prefixes like "re-". */
function gerundizeWord(word: string): string {
  const match = word.match(/^([^A-Za-z]*)([A-Za-z][A-Za-z-]*)([^A-Za-z-]*)$/)
  if (!match) return word
  const [, lead, core, trail] = match
  const parts = core.split("-")
  const last = parts.pop()
  if (!last) return word
  parts.push(toGerund(last))
  return `${lead}${parts.join("-")}${trail}`
}

const LEADING_ADVERBS = new Set([
  "actually",
  "also",
  "already",
  "carefully",
  "first",
  "just",
  "now",
  "quickly",
  "really",
  "still",
  "then",
])

/** Put a clause in the first person present continuous ("I'm opening it, taking a screenshot"). */
function gerundClause(text: string, forceLeadingVerb = false): string {
  const clean = text.trim()
  if (!clean) return clean
  const words = clean.split(/\s+/)
  const wordAt = (index: number) =>
    words[index]?.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "").toLowerCase() ?? ""
  let verbIndex = 0
  if (forceLeadingVerb) {
    while (verbIndex < words.length - 1 && LEADING_ADVERBS.has(wordAt(verbIndex))) verbIndex += 1
  }
  if (forceLeadingVerb || ACTION_VERBS.has(wordAt(verbIndex))) {
    words[verbIndex] = gerundizeWord(words[verbIndex]!)
  }
  let out = words.join(" ")
  out = out.replace(/(,\s*(?:and\s+)?|\band\s+)([A-Za-z]+)\b/g, (match, prefix, verb: string) => {
    const lower = verb.toLowerCase()
    if (!ACTION_VERBS.has(lower)) return match
    return `${prefix}${gerundizeWord(verb)}`
  })
  return out
}

function firstPersonProgress(text: string): string {
  const clean = text.trim()
  if (/^i(?:'m|\s+am)\b/i.test(clean)) return clean
  const first = clean.split(/\s+/)[0]?.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, "").toLowerCase() ?? ""
  if (ACTION_VERBS.has(first)) {
    return `I'm ${gerundClause(clean)}`
  }
  return `I'm working on ${clean[0]!.toLowerCase()}${clean.slice(1)}`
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
    if (text.length > 72) {
      const cut = text.lastIndexOf(" ", 70)
      text = text.slice(0, cut > 40 ? cut : 70).trim()
    }
    text = firstPersonProgress(text)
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
  if (/overview/.test(name)) return "I'm opening the Overview tab and taking a screenshot."
  if (/read|inspect|solution-tab/.test(name)) return "I'm reading the solution page tabs."
  if (/dashboard|menu|t1/.test(name)) return "I'm checking the dashboard and menu."
  if (/solution/.test(name)) return "I'm checking the solution page."
  if (/\.wav|audio|tts|say/.test(name)) return "I'm checking the audio output."
  return "I'm running a browser step for the demo."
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
    return c.includes(" stop")
      ? "I'm closing the demo browser."
      : "I'm starting the visible demo browser."
  }
  if (/ai-talks\/logs|opencode-plugin\.log|engine\.log/.test(c)) {
    return "I'm checking the voice conversation logs."
  }
  if (/\bai_talks\b|\bengine\.sock\b|\bparecord\b|\bpw-play\b/.test(c) && /\bkill|pkill|rm\b/.test(c)) {
    return "I'm restarting the voice engine."
  }
  if (/\b(tsc|typecheck|unittest|node --test)\b|\b(pnpm|npm|yarn)\b.*\b(test|typecheck|lint|--test)\b/.test(c)) {
    return "I'm running the tests and type checks."
  }
  if (/\bgit\b/.test(c)) return "I'm checking the repository status."
  if (/\b(ai_talks|ai-talks|parecord|pw-play|pactl)\b/.test(c)) {
    return "I'm checking the voice engine and audio devices."
  }
  if (/\b(docker|psql)\b/.test(c)) return "I'm checking the database and running services."
  if (/\b(opencode|api)\b/.test(c) && /\b(reload|post|get)\b/.test(c)) {
    return "I'm checking or updating the OpenCode session."
  }
  if (/docs\/implementation|milestone-reports|plans\/m13/.test(c)) {
    return "I'm reading the milestone plans and reports."
  }
  if (/\b(curl|wget)\b/.test(c)) return "I'm checking the app's responses."
  if (/\bpython3?\b/.test(c) && /demo|browser|screen/.test(c)) {
    return "I'm running a browser step for the demo."
  }
  return null
}

function describeFileTool(tool: string, input: unknown): string | null {
  const file = extractString(input, ["filePath", "file_path", "path", "file"])
  const name = file ? baseName(file) : null
  if (/\b(read|view|open_file)\b/.test(tool)) {
    return name ? `I'm reading ${name}.` : null
  }
  if (/\b(write|edit|patch|apply)\b/.test(tool)) {
    return name ? `I'm updating ${name}.` : null
  }
  if (/\b(grep|glob|search|find)\b/.test(tool)) {
    const pattern = extractString(input, ["pattern", "query", "q"])
    if (pattern && /^[\w .-]{2,30}$/.test(pattern)) return `I'm searching for "${pattern}".`
    return null
  }
  return null
}

/** Turn a concrete progress phrase into a continuation phrase such as "I'm still checking...". */
export function continuePhrase(progress: string): string | null {
  const text = progress.trim().replace(/[.!?]+$/, "")
  if (!text) return null
  const mine = text.match(/^i'm\s+(.+)$/i)
  if (mine?.[1]?.trim()) {
    return `I'm still ${mine[1]!.trim()}.`
  }
  const lower = text[0]!.toLowerCase() + text.slice(1)
  if (
    /^(opening|taking|checking|reading|running|driving|looking|updating|searching|working|reviewing|preparing|starting|stopping|inspecting|restarting|closing)\b/.test(
      lower,
    )
  ) {
    return `I'm still ${lower}.`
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
 * Turn one reasoning sentence into a short spoken thought in the first person
 * present continuous ("I'm checking the tests", "I think the cache is stale"),
 * or null to skip.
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
    /^(i\s+think(?:\s+that)?|i\s+believe(?:\s+that)?|i\s+suspect(?:\s+that)?|i\s+see(?:\s+that)?|i\s+notice(?:\s+that)?|i\s+found(?:\s+that)?|it\s+looks\s+like|it\s+seems(?:\s+like)?|it\s+appears(?:\s+(?:that|to\s+be))?|the\s+(?:problem|issue|cause|reason|trouble)\s+is|this\s+(?:means|suggests|explains)|that\s+(?:means|suggests|explains)|maybe|probably|perhaps|likely)\s+(.+)$/i,
  )
  if (explanatory) {
    let lead = explanatory[1]!.trim()
    if (/^i\s+believe/i.test(lead)) lead = "I think"
    else if (/^i\s+(?:see|notice)/i.test(lead)) lead = "It looks like"
    else if (/^i\s+(?:think|suspect|found)\s+that$/i.test(lead)) lead = lead.replace(/\s+that$/i, "")
    else lead = `${lead[0]!.toUpperCase()}${lead.slice(1)}`
    const rest = explanatory[2]!.trim().replace(/[.?!]+$/, "")
    if (!rest || /^(not|avoid|never|ignore)\b/i.test(rest)) return null
    if (/^maybe$/i.test(lead) && wordCount(rest) < 2) return null
    return finishThoughtPhrase(`${lead} ${rest}`)
  }
  const match = text.match(
    /^(?:i(?:'ll|\s+(?:need to|should|will|can|have to|am going to|want to))|we(?:'ll|\s+(?:need to|should|will|can|have to|are going to|want to))|let me|let's|need to|have to|next(?:,?\s+i(?:'ll|\s+will))?|first(?:,?\s+i(?:'ll|\s+will))?|then(?:,?\s+i(?:'ll|\s+will))?)\s+(.+)$/i,
  )
  if (!match) return null
  let rest = (match[1] ?? "").trim().replace(/[.?!]+$/, "")
  rest = rest.replace(/^[-*•]\s*/, "").replace(/:\s*\d+[.)]?$/, "").trim()
  rest = rest.replace(/^(?:maybe|perhaps|probably|likely)\s+/i, "").trim()
  if (!rest || /^(not|avoid|never|ignore)\b/i.test(rest)) return null
  if (!/^[A-Za-z]/.test(rest)) return null
  rest = rest[0]!.toLowerCase() + rest.slice(1)
  const phrase = finishThoughtPhrase(gerundClause(rest, true))
  if (!phrase) return null
  return `I'm ${phrase[0]!.toLowerCase()}${phrase.slice(1)}`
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
        return `I'm checking ${new URL(url).hostname}.`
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
        return `I'm looking up ${new URL(url).hostname}.`
      } catch {
        // ignore malformed URLs
      }
    }
    return null
  }
  return null
}

const PHRASE_STOP_WORDS = new Set([
  "a",
  "about",
  "am",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "i",
  "i'm",
  "im",
  "in",
  "is",
  "it",
  "just",
  "maybe",
  "might",
  "my",
  "now",
  "of",
  "on",
  "or",
  "perhaps",
  "possibly",
  "probably",
  "some",
  "something",
  "still",
  "that",
  "the",
  "this",
  "to",
  "with",
])

function phraseTokens(phrase: string): Set<string> {
  const words = phrase
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, " ")
    .split(/\s+/)
    .map((word) => word.replace(/^i'm$/, "im"))
    .filter((word) => word && !PHRASE_STOP_WORDS.has(word))
  return new Set(
    words.map((word) => {
      let stem = word
      if (stem.length > 3 && stem.endsWith("s") && !stem.endsWith("ss")) stem = stem.slice(0, -1)
      if (stem.length > 4 && stem.endsWith("ing")) {
        stem = stem.slice(0, -3)
        if (stem.length > 2 && stem[stem.length - 1] === stem[stem.length - 2]) {
          stem = stem.slice(0, -1)
        }
      }
      return stem
    }),
  )
}

function splitThoughtLead(phrase: string): { lead: string; rest: string } | null {
  const clean = phrase.trim().replace(/[.!?]+$/, "")
  const match = clean.match(
    /^(i'm\s+(?:also\s+)?[a-z-]+ing|i\s+wonder\s+if|i\s+(?:also\s+)?(?:think|suspect|found|believe|noticed)|it\s+might\s+be\s+that|it\s+(?:also\s+)?(?:looks|seems)\s+like|maybe|possibly|perhaps|probably|likely|the\s+(?:issue|problem|cause|reason)\s+is)\b[\s,:]*(.+)$/i,
  )
  if (!match) return null
  const lead = match[1]?.trim() ?? ""
  const rest = match[2]?.trim() ?? ""
  if (!lead || !rest) return null
  return { lead, rest }
}

function leadGroup(lead: string): string {
  const lower = lead.toLowerCase().replace(/\s+/g, " ").trim()
  if (/^(maybe|possibly|perhaps|probably|likely|it might be that|i wonder if)$/.test(lower)) {
    return "maybe"
  }
  return lower
    .replace(/^i'm also /, "i'm ")
    .replace(/^i also /, "i ")
    .replace(/^it also (looks|seems) like$/, "it $1 like")
}

function withPeriod(text: string): string {
  const clean = text.trim().replace(/[.!?]+$/, "")
  return `${clean[0]!.toUpperCase()}${clean.slice(1)}.`
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

/**
 * Merge two short, related thoughts into one natural update so repeated
 * starts ("I think ... I think ...") are not spoken as separate lines.
 */
export function mergeThoughts(first: string, second: string): string | null {
  const a = first.trim()
  const b = second.trim()
  if (!a || !b || isSimilarPhrase(a, b)) return null
  const left = splitThoughtLead(a)
  const right = splitThoughtLead(b)
  if (!left || !right) return null
  const aBody = a.replace(/[.!?]+$/, "")
  const bBody = b.replace(/[.!?]+$/, "")
  let merged: string | null = null
  if (left.lead.toLowerCase() === right.lead.toLowerCase()) {
    merged = `${left.lead} ${left.rest} and ${right.rest}`
  } else if (
    /^(i think|i suspect|i believe|it looks like|it seems like|maybe|the issue is|the problem is)$/i.test(
      left.lead,
    ) &&
    /^i'm\s+[a-z-]+ing$/i.test(right.lead)
  ) {
    merged = `${aBody}, so ${bBody}`
  }
  if (!merged) return null
  if (wordCount(merged) > 30) return null
  return withPeriod(merged)
}

/** Reword a repeated lead so recent updates don't all start the same way. */
export function avoidRepeatedStart(phrase: string, previous: string | readonly string[]): string {
  if (!phrase || !previous) return phrase
  const next = splitThoughtLead(phrase)
  if (!next) return phrase
  const history = Array.isArray(previous) ? previous : [previous as string]
  const group = leadGroup(next.lead)
  const matches = history
    .map((entry) => (typeof entry === "string" ? splitThoughtLead(entry) : null))
    .filter((entry): entry is { lead: string; rest: string } => !!entry && leadGroup(entry.lead) === group)
  if (matches.length === 0) return phrase
  if (group === "maybe") {
    const alternatives = ["It might be that", "Possibly", "Perhaps", "I wonder if"]
    const alt = alternatives[(matches.length - 1) % alternatives.length]!
    return withPeriod(`${alt} ${next.rest}`)
  }
  const originalLead = next.lead
  let rewritten: string | null = null
  if (/^i'm\s+/i.test(originalLead)) rewritten = `${originalLead.replace(/^i'm/i, "I'm also")} ${next.rest}`
  else if (/^i\s+/i.test(originalLead)) rewritten = `${originalLead.replace(/^i/i, "I also")} ${next.rest}`
  else if (/^it\s+/i.test(originalLead)) rewritten = `${originalLead.replace(/^it/i, "It also")} ${next.rest}`
  else if (/^the\s+/i.test(originalLead)) rewritten = `${originalLead} also ${next.rest}`
  if (!rewritten) return phrase
  return withPeriod(rewritten)
}

/** True when two narration phrases say essentially the same thing. */
export function isSimilarPhrase(a: string, b: string): boolean {
  const left = phraseTokens(a)
  const right = phraseTokens(b)
  if (left.size === 0 || right.size === 0) {
    return a.trim().toLowerCase() === b.trim().toLowerCase()
  }
  let common = 0
  for (const token of left) if (right.has(token)) common += 1
  if (common === 0) return false
  const containment = common / Math.min(left.size, right.size)
  const union = left.size + right.size - common
  return containment >= 0.75 || common / union >= 0.6
}
