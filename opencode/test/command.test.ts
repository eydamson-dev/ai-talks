import { test } from "node:test"
import assert from "node:assert/strict"
import { parseTalkCommand } from "../src/command.ts"

test("empty and bare command toggle", () => {
  assert.deepEqual(parseTalkCommand(""), { kind: "toggle" })
  assert.deepEqual(parseTalkCommand("   "), { kind: "toggle" })
  assert.deepEqual(parseTalkCommand("/talk"), { kind: "toggle" })
  assert.deepEqual(parseTalkCommand("talk"), { kind: "toggle" })
  assert.deepEqual(parseTalkCommand("/voice-talk:talk"), { kind: "toggle" })
})

test("subcommands with or without the command prefix", () => {
  assert.deepEqual(parseTalkCommand("off"), { kind: "off" })
  assert.deepEqual(parseTalkCommand("/talk off"), { kind: "off" })
  assert.deepEqual(parseTalkCommand("stop"), { kind: "off" })
  assert.deepEqual(parseTalkCommand("ON"), { kind: "on" })
  assert.deepEqual(parseTalkCommand("/talk stream"), { kind: "mode", mode: "stream" })
  assert.deepEqual(parseTalkCommand("full"), { kind: "mode", mode: "full" })
  assert.deepEqual(parseTalkCommand("/voice-talk:talk stream"), { kind: "mode", mode: "stream" })
})

test("unknown arguments are reported", () => {
  assert.deepEqual(parseTalkCommand("maybe"), { kind: "invalid", arg: "maybe" })
})
