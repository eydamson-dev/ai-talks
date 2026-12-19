import fs from "node:fs"
import path from "node:path"

const BASE_TERMS = [
  "git",
  "commit",
  "branch",
  "pull request",
  "merge",
  "API",
  "database",
  "migration",
  "test",
  "build",
  "deploy",
  "server",
  "client",
  "component",
  "function",
  "file",
  "terminal",
]

const STOP = new Set([
  "The",
  "This",
  "That",
  "These",
  "Those",
  "Then",
  "Than",
  "When",
  "Where",
  "What",
  "Which",
  "While",
  "With",
  "From",
  "For",
  "And",
  "But",
  "Not",
  "Are",
  "Was",
  "Were",
  "Will",
  "Would",
  "Could",
  "Should",
  "Must",
  "May",
  "Can",
  "Do",
  "Does",
  "Did",
  "Have",
  "Has",
  "Had",
  "You",
  "Your",
  "Our",
  "They",
  "Their",
  "Use",
  "Only",
  "Every",
  "Never",
  "Always",
  "Each",
  "All",
  "Some",
  "Any",
  "One",
  "Two",
  "Run",
  "Set",
  "Add",
  "See",
  "Read",
  "Make",
  "Keep",
  "Write",
  "Edit",
  "Readme",
])

function uniqueWords(text: string): string[] {
  const words =
    text.match(/\b[A-Za-z][A-Za-z0-9+#._-]{2,24}\b/g)?.map((word) => word.replace(/[._-]+$/g, "")) ?? []
  const out: string[] = []
  const seen = new Set<string>()
  for (const word of words) {
    if (word.length < 4) continue
    if (STOP.has(word)) continue
    if (seen.has(word.toLowerCase())) continue
    seen.add(word.toLowerCase())
    out.push(word)
    if (out.length >= 28) break
  }
  return out
}

function projectTerms(directory: string | undefined): string[] {
  const terms: string[] = []
  if (directory) {
    const folder = path.basename(directory).replace(/[-_.]+/g, " ").trim()
    if (folder) terms.push(folder)
    for (const name of ["README.md", "AGENTS.md"]) {
      try {
        const text = fs.readFileSync(path.join(directory, name), "utf8").slice(0, 16000)
        terms.push(...uniqueWords(text))
      } catch {
        // The project may not have that file.
      }
    }
  }
  terms.push(...BASE_TERMS)
  return terms
}

/** Individual terms for engines that take a vocabulary list (Hex). */
export function buildVocabulary(directory: string | undefined): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const term of projectTerms(directory)) {
    const cleaned = term.replace(/\s+/g, " ").trim()
    const key = cleaned.toLowerCase()
    if (cleaned.length < 2 || cleaned.length > 48 || seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= 80) break
  }
  return out
}

/** Build a short speech-recognition vocabulary prompt for the current project. */
export function buildHotwords(directory: string | undefined): string {
  const parts: string[] = ["Voice coding assistant."]
  if (directory) {
    const folder = path.basename(directory).replace(/[-_.]+/g, " ").trim()
    if (folder) parts.push(folder)
    for (const name of ["README.md", "AGENTS.md"]) {
      try {
        const text = fs.readFileSync(path.join(directory, name), "utf8").slice(0, 16000)
        const terms = uniqueWords(text)
        if (terms.length) parts.push(terms.join(", "))
      } catch {
        // The project may not have that file.
      }
    }
  }
  parts.push(BASE_TERMS.join(", "))
  return parts.join(". ").slice(0, 480)
}
