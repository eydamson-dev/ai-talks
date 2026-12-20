import { test } from "node:test"
import assert from "node:assert/strict"
import {
  avoidRepeatedStart,
  bridgePhrase,
  continuationPhrase,
  continuePhrase,
  describeTool,
  isSimilarPhrase,
  mergeThoughts,
  summarizeThought,
  takeThoughtSentences,
} from "../src/narration.ts"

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
    "I'm opening the solutions page, taking a screenshot.",
  )
})

test("names the file for file tools and stays silent when unknown", () => {
  assert.equal(describeTool("read", { filePath: "/home/me/project/README.md" }), "I'm reading README.md.")
  assert.equal(describeTool("edit", { filePath: "/tmp/index.ts" }), "I'm updating index.ts.")
  assert.equal(describeTool("read", {}), null)
  assert.equal(describeTool("browser.tabs.open", {}), null)
  assert.equal(describeTool("bash", {}), null)
  assert.equal(describeTool("something_unknown", {}), null)
})

test("browser tool with a URL names only the host", () => {
  assert.equal(
    describeTool("browser.tabs.open", { url: "http://localhost:3000/solutions" }),
    "I'm checking localhost.",
  )
})

test("describes shell commands concretely instead of generically", () => {
  assert.equal(
    describeTool("bash", { command: "git status --short && git branch --show-current" }),
    "I'm checking the repository status.",
  )
  assert.equal(
    describeTool("shell", { command: "docker ps --format '{{.Names}}'" }),
    "I'm checking the database and running services.",
  )
  assert.equal(
    describeTool("bash", { command: "node .claude/skills/demo-milestone/browser.cjs start" }),
    "I'm starting the visible demo browser.",
  )
  assert.equal(
    describeTool("bash", { command: "node .runs/demo/overview.cjs" }),
    "I'm opening the Overview tab and taking a screenshot.",
  )
  assert.equal(
    describeTool("bash", { command: "pnpm exec tsc --noEmit && node --test test/*.test.ts" }),
    "I'm running the tests and type checks.",
  )
  assert.equal(
    describeTool("shell", { command: "tail -20 ~/.local/share/ai-talks/logs/opencode-plugin.log" }),
    "I'm checking the voice conversation logs.",
  )
  assert.equal(
    describeTool("shell", { command: "opencode api get /api/session/abc" }),
    "I'm checking or updating the OpenCode session.",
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
  assert.equal(
    continuePhrase("I'm checking the repository state."),
    "I'm still checking the repository state.",
  )
  assert.equal(continuePhrase("Driving the demo browser."), "I'm still driving the demo browser.")
  assert.equal(
    continuePhrase("I'm opening the Overview tab and taking a screenshot."),
    "I'm still opening the Overview tab and taking a screenshot.",
  )
  assert.equal(continuePhrase(""), null)
})

test("a continuation filler is spoken once per progress phrase and never twice in a row", () => {
  const progress = "Reading the solution page tabs."
  assert.equal(continuationPhrase(progress, "", ""), "I'm still reading the solution page tabs.")
  assert.equal(continuationPhrase(progress, "I'm still reading the solution page tabs.", ""), null)
  assert.equal(continuationPhrase(progress, "I'm updating README.md.", progress), null)
  assert.equal(continuationPhrase(progress, "I'm updating README.md.", ""), "I'm still reading the solution page tabs.")
  assert.equal(continuationPhrase("", "", ""), null)
  assert.equal(continuationPhrase("Finished.", "", ""), null)
})

test("thought summaries describe actions in the first person present continuous", () => {
  const { sentences } = takeThoughtSentences(
    "The user asks me to test the connectivity button. I need to open the browser, click the Test connectivity button, and read the result. Then I'll explain what happened.",
  )
  assert.equal(sentences.length, 3)
  assert.equal(summarizeThought(sentences[0]!), null)
  assert.equal(
    summarizeThought(sentences[1]!),
    "I'm opening the browser, clicking the Test connectivity button, and reading the result.",
  )
  assert.equal(summarizeThought(sentences[2]!), "I'm explaining what happened.")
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
  assert.equal(
    summarizeThought("Let's verify the tests after the rename."),
    "I'm verifying the tests after the rename.",
  )
  assert.equal(
    summarizeThought("I need to check the engine logs because the socket may be stale."),
    "I'm checking the engine logs because the socket may be stale.",
  )
})

test("verbs outside the common list are still gerundized", () => {
  assert.equal(
    summarizeThought("I'll implement the repeated-thought suppression."),
    "I'm implementing the repeated-thought suppression.",
  )
  assert.equal(summarizeThought("I'll enhance the narration."), "I'm enhancing the narration.")
  assert.equal(summarizeThought("I need to double-check the output."), "I'm double-checking the output.")
  assert.equal(summarizeThought("Let's enhance: 1."), null)
  assert.equal(summarizeThought("I'll maybe check the logs."), "I'm checking the logs.")
  assert.equal(summarizeThought("I'll also check the logs."), "I'm also checking the logs.")
  assert.equal(summarizeThought("Maybe simpler."), null)
})

test("related thoughts are merged instead of starting the same way twice", () => {
  assert.equal(
    mergeThoughts(
      "I think the cache is stale.",
      "I think the plugin reloaded twice.",
    ),
    "I think the cache is stale and the plugin reloaded twice.",
  )
  assert.equal(
    mergeThoughts(
      "I think the cache is stale.",
      "I'm clearing the cached entry.",
    ),
    "I think the cache is stale, so I'm clearing the cached entry.",
  )
  assert.equal(
    mergeThoughts(
      "I'm checking the logs.",
      "I'm checking the tests.",
    ),
    "I'm checking the logs and the tests.",
  )
  assert.equal(mergeThoughts("I think the cache is stale.", "I'm checking the logs."), "I think the cache is stale, so I'm checking the logs.")
  assert.equal(mergeThoughts("I think one thing.", "I think it sounds wrong."), "I think one thing and it sounds wrong.")
})

test("repeated starts are reworded when two updates share a lead", () => {
  assert.equal(
    avoidRepeatedStart("I think the plugin reloaded twice.", "I think the cache is stale."),
    "I also think the plugin reloaded twice.",
  )
  assert.equal(
    avoidRepeatedStart("I'm checking the tests.", "I'm checking the logs."),
    "I'm also checking the tests.",
  )
  assert.equal(
    avoidRepeatedStart("It looks like the config is stale.", "It looks like the socket closed."),
    "It also looks like the config is stale.",
  )
  assert.equal(
    avoidRepeatedStart("Maybe the app needs a reload.", "I think the cache is stale."),
    "Maybe the app needs a reload.",
  )
  assert.equal(
    avoidRepeatedStart("Maybe the route is empty.", [
      "I'm checking the layout.",
      "Maybe the key is missing.",
    ]),
    "It might be that the route is empty.",
  )
  assert.equal(
    avoidRepeatedStart("I think the plugin reloaded twice.", [
      "I'm checking the layout.",
      "I think the cache is stale.",
    ]),
    "I also think the plugin reloaded twice.",
  )
  assert.equal(
    avoidRepeatedStart("Maybe the route is empty.", [
      "Maybe the key is missing.",
      "It might be that the cache is stale.",
    ]),
    "Possibly the route is empty.",
  )
})

test("similar narration lines are detected so they are not repeated", () => {
  assert.equal(
    isSimilarPhrase(
      "I'm checking the voice engine and audio devices.",
      "I'm still checking the voice engine and audio devices.",
    ),
    true,
  )
  assert.equal(
    isSimilarPhrase("I'm inspecting the engine listener.", "I'm checking the voice engine and audio devices."),
    false,
  )
  assert.equal(isSimilarPhrase("I'm checking the tests.", "I'm reading the engine logs."), false)
  assert.equal(isSimilarPhrase("I'm checking the tests.", "I'm running the tests and type checks."), true)
})

test("thought summaries skip paths, code, URLs and secrets", () => {
  assert.equal(summarizeThought("I need to edit /home/me/secret.txt now."), null)
  assert.equal(summarizeThought("I'll check https://example.com/page"), null)
  assert.equal(summarizeThought("I need to read `foo`"), null)
  assert.equal(summarizeThought("I'll use token=abc123 for this"), null)
  assert.equal(summarizeThought("I shouldn't mention this to the user."), null)
  assert.equal(summarizeThought("I won't touch the database yet."), null)
})
