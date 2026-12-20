#!/usr/bin/env node
// Spawned by the Claude Code mod: listens through the AI Talks engine while voice mode is on
// and prints each transcript to stdout as one JSON line. It also takes the assistant's text from the
// mod while it is being written (POST on 127.0.0.1, with a token) and streams it to the engine.
import { randomBytes } from "node:crypto"
import { createServer } from "node:http"
import { ClaudeLog, EngineClient, aiTalksPaths } from "./ipc.mjs"
import { forgetVoice, markStreaming, readClaudeState } from "./state.mjs"

const paths = aiTalksPaths()
// Which voice state to follow: the key of the Claude Code that started this bridge.
const key = process.argv[2]
const log = new ClaudeLog(paths.logDir)

function emit(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

let enabled = false
let starting = false
let client = null
let stopping = false

function ensureClient() {
  if (client) return client
  const c = new EngineClient(paths, log)
  c.onEvent((event) => {
    if (event.type === "transcript") {
      const text = typeof event.text === "string" ? event.text.trim() : ""
      if (!text) return
      if (event.session !== undefined && event.session !== "claude") return
      emit({ type: "transcript", text })
      return
    }
    // The user starts talking; later either a transcript or no_speech (noise) follows.
    if (event.type === "speech_started" || event.type === "no_speech") {
      if (event.session !== undefined && event.session !== "claude") return
      emit({ type: event.type })
      return
    }
    if (event.type === "engine_disconnected") {
      log.write("bridge engine disconnected")
    }
  })
  client = c
  return c
}

async function startListening() {
  if (enabled || starting) return
  enabled = true
  starting = true
  try {
    const c = ensureClient()
    await c.connect()
    await c.send({ type: "listen", session: "claude", client: "claude" })
    log.write("bridge voice mode on")
  } catch (error) {
    enabled = false
    log.write(`bridge start failed: ${String(error)}`)
  } finally {
    starting = false
  }
}

async function stopListening() {
  if (!enabled) return
  enabled = false
  const c = client
  client = null
  if (c) {
    if (c.socket && !c.socket.destroyed) {
      try {
        await c.send({ type: "cancel_speech" })
        await c.send({ type: "stop_listening" })
      } catch {}
    }
    c.close()
  }
  log.write("bridge voice mode off")
}

let syncing = false
async function syncState() {
  if (stopping || syncing) return
  syncing = true
  try {
    const wanted = readClaudeState(paths, key).enabled
    if (wanted && !enabled) await startListening()
    else if (!wanted && enabled) await stopListening()
    else if (wanted && enabled && client && !client.socket && !client.connecting && !starting) {
      await stopListening()
      await startListening()
    }
  } finally {
    syncing = false
  }
}

const token = randomBytes(24).toString("hex")
const SPEECH_TYPES = new Set(["stream_start", "stream_delta", "stream_end"])
const speechServer = createServer(async (req, res) => {
  const reply = (status) => res.writeHead(status).end()
  if (req.method !== "POST" || req.headers["x-ai-talks-token"] !== token) return reply(403)
  try {
    let body = ""
    for await (const chunk of req) {
      body += chunk
      if (body.length > 1_000_000) return reply(413)
    }
    const { session, events } = JSON.parse(body)
    const state = readClaudeState(paths, key)
    if (!enabled || !client || !state.enabled || state.mode !== "stream") return reply(409)
    for (const event of events) {
      if (!SPEECH_TYPES.has(event?.type)) continue
      await client.send({ type: event.type, id: String(event.id), delta: String(event.delta ?? "") })
      if (event.type === "stream_start") {
        markStreaming(paths, session)
        log.write(`speech stream started (${event.id})`)
      }
    }
    reply(204)
  } catch (error) {
    log.write(`speech stream failed: ${String(error)}`)
    reply(500)
  }
})
speechServer.listen(0, "127.0.0.1", () => emit({ type: "speech_endpoint", port: speechServer.address().port, token }))

const timer = setInterval(() => {
  void syncState()
}, 300)

async function shutdown() {
  stopping = true
  clearInterval(timer)
  forgetVoice(paths, key)
  await stopListening()
  process.exit(0)
}
process.on("SIGINT", () => void shutdown())
process.on("SIGTERM", () => void shutdown())
