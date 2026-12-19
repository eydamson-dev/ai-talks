import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { buildHotwords, buildVocabulary } from "../src/vocab.ts"

test("builds vocabulary from the project folder and docs instead of Kayna terms", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "vocab-test-"))
  try {
    writeFileSync(path.join(dir, "README.md"), "# Widget Store\n\nWidgets and Customer orders are managed here.\n")
    writeFileSync(path.join(dir, "AGENTS.md"), "# Agent rules\n\nUse CheckoutService and BillingRules.\n")
    const prompt = buildHotwords(dir)
    assert.match(prompt, /vocab test/i)
    assert.match(prompt, /Widget/)
    assert.match(prompt, /CheckoutService/)
    assert.doesNotMatch(prompt, /Kayna/i)
    assert.ok(prompt.length <= 480)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("always includes generic developer words", () => {
  const prompt = buildHotwords(undefined)
  assert.match(prompt, /pull request/i)
  assert.match(prompt, /API/)
})

test("builds a deduplicated term list for the engine vocabulary", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "vocab-test-"))
  try {
    writeFileSync(path.join(dir, "README.md"), "# Widget Store\n\nWidgets and Customer orders are managed here.\n")
    writeFileSync(path.join(dir, "AGENTS.md"), "# Agent rules\n\nUse CheckoutService and BillingRules.\n")
    const terms = buildVocabulary(dir)
    assert.ok(terms.some((term) => /Widget/.test(term)))
    assert.ok(terms.some((term) => /CheckoutService/.test(term)))
    assert.ok(terms.includes("pull request"))
    assert.equal(new Set(terms.map((term) => term.toLowerCase())).size, terms.length)
    assert.ok(!terms.some((term) => /Kayna/i.test(term)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
