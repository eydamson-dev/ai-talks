import { test } from "node:test"
import assert from "node:assert/strict"
import { bridgePhrase, continuationPhrase, continuePhrase, describeTool, summarizeThought, takeThoughtSentences } from "../src/narration.ts"

test("bridge phrases fit common voice turns", () => {
  assert.equal(bridgePhrase("What are you doing?"), "Here's what I'm working on.")
  assert.equal(bridgePhrase("What are you working on?"), "Here's what I'm working on.")
  assert.equal(bridgePhrase("Stop the demo for now"), "Okay.")
  assert.equal(bridgePhrase("Start the demo"), "Okay, starting the demo.")
  assert.equal(bridgePhrase("You tell me why you are thinking"), "Let me check.")
  assert.equal(bridgePhrase("I like that idea"), "Got it.")
})

test("uses a human description from the tool input", () => {
  assert.equal(
    describeTool("bash", { description: "open the solutions page, take a screenshot" }),
    "Open the solutions page, take a screenshot.",
  )
})

test("names the file for file tools and stays silent when unknown", () => {
  assert.equal(describeTool("read", { filePath: "/home/me/project/README.md" }), "Reading README.md.")
  assert.equal(describeTool("edit", { filePath: "/tmp/index.ts" }), "Updating index.ts.")
  assert.equal(describeTool("read", {}), null)
  assert.equal(describeTool("browser.tabs.open", {}), null)
  assert.equal(describeTool("bash", {}), null)
  assert.equal(describeTool("something_unknown", {}), null)
})

test("browser tool with a URL names only the host", () => {
  assert.equal(
    describeTool("browser.tabs.open", { url: "http://localhost:3000/solutions" }),
    "Checking localhost.",
  )
})

test("describes shell commands concretely instead of generically", () => {
  assert.equal(
    describeTool("bash", { command: "git status --short && git branch --show-current" }),
    "Checking the repository status.",
  )
  assert.equal(
    describeTool("shell", { command: "docker ps --format '{{.Names}}'" }),
    "Checking the database and running services.",
  )
  assert.equal(
    describeTool("bash", { command: "node .claude/skills/demo-milestone/browser.cjs start" }),
    "Starting the visible demo browser.",
  )
  assert.equal(
    describeTool("bash", { command: "node .runs/demo/overview.cjs" }),
    "Opening the Overview tab and taking a screenshot.",
  )
  assert.equal(
    describeTool("bash", { command: "pnpm exec tsc --noEmit && node --test test/*.test.ts" }),
    "Running the tests and type checks.",
  )
  assert.equal(
    describeTool("shell", { command: "tail -20 ~/.local/share/ai-talks/logs/opencode-plugin.log" }),
    "Checking the voice conversation logs.",
  )
  assert.equal(
    describeTool("shell", { command: "opencode api get /api/session/abc" }),
    "Checking or updating the OpenCode session.",
  )
  assert.equal(describeTool("shell", { command: "ls -la" }), null)
})

test("skips todo bookkeeping and empty names", () => {
  assert.equal(describeTool("todowrite", { description: "Plan the steps" }), null)
  assert.equal(describeTool("", {}), null)
})

test("truncates long descriptions at a word boundary", () => {
  const phrase = describeTool("bash", {
    description:
      "open the administration dashboard in the browser and then navigate through every settings section carefully",
  })
  assert.ok(phrase)
  assert.ok(phrase.length <= 85)
  assert.ok(phrase.endsWith("."))
})

test("continue phrases reuse the concrete action", () => {
  assert.equal(continuePhrase("Checking the repository state."), "Still checking the repository state.")
  assert.equal(continuePhrase("Driving the demo browser."), "Still driving the demo browser.")
  assert.equal(
    continuePhrase("Opening the Overview tab and taking a screenshot."),
    "Still opening the Overview tab and taking a screenshot.",
  )
  assert.equal(continuePhrase(""), null)
})

test("a continuation filler is spoken once per progress phrase and never twice in a row", () => {
  const progress = "Reading the solution page tabs."
  assert.equal(continuationPhrase(progress, "", ""), "Still reading the solution page tabs.")
  assert.equal(continuationPhrase(progress, "Still reading the solution page tabs.", ""), null)
  assert.equal(continuationPhrase(progress, "Updating README.md.", progress), null)
  assert.equal(continuationPhrase(progress, "Updating README.md.", ""), "Still reading the solution page tabs.")
  assert.equal(continuationPhrase("", "", ""), null)
  assert.equal(continuationPhrase("Finished.", "", ""), null)
})

test("thought summaries describe the next action without echoing the user", () => {
  const { sentences } = takeThoughtSentences(
    "The user asks me to test the connectivity button. I need to open the browser, click the Test connectivity button, and read the result. Then I'll explain what happened.",
  )
  assert.equal(sentences.length, 3)
  assert.equal(summarizeThought(sentences[0]!), null)
  assert.equal(
    summarizeThought(sentences[1]!),
    "I'll open the browser, click the Test connectivity button, and read the result.",
  )
  assert.equal(summarizeThought(sentences[2]!), "I'll explain what happened.")
})

test("thought summaries explain findings and hypotheses as well as plans", () => {
  assert.equal(
    summarizeThought("I think the failing test is caused by the stale module name."),
    "I think the failing test is caused by the stale module name.",
  )
  assert.equal(
    summarizeThought("I believe that the plugin reloaded twice."),
    "I think the plugin reloaded twice.",
  )
  assert.equal(
    summarizeThought("It looks like the config still points to the old path."),
    "It looks like the config still points to the old path.",
  )
  assert.equal(
    summarizeThought("I see that the socket already exists."),
    "It looks like the socket already exists.",
  )
  assert.equal(
    summarizeThought("The issue is a duplicate listener on the same session."),
    "The issue is a duplicate listener on the same session.",
  )
  assert.equal(summarizeThought("This suggests the cache is stale."), "This suggests the cache is stale.")
  assert.equal(summarizeThought("I found the mismatch in the install script."), "I found the mismatch in the install script.")
  assert.equal(summarizeThought("Maybe the desktop app needs a reload."), "Maybe the desktop app needs a reload.")
  assert.equal(summarizeThought("Let's verify the tests after the rename."), "Let's verify the tests after the rename.")
  assert.equal(
    summarizeThought("I need to check the engine logs because the socket may be stale."),
    "I'll check the engine logs because the socket may be stale.",
  )
})

test("thought summaries skip paths, code, URLs and secrets", () => {
  assert.equal(summarizeThought("I need to edit /home/me/secret.txt now."), null)
  assert.equal(summarizeThought("I'll check https://example.com/page"), null)
  assert.equal(summarizeThought("I need to read `foo`"), null)
  assert.equal(summarizeThought("I'll use token=abc123 for this"), null)
  assert.equal(summarizeThought("I shouldn't mention this to the user."), null)
  assert.equal(summarizeThought("I won't touch the database yet."), null)
})
