// AI Talks mod: a voice button in the band above the prompt, /talk control, and transcripts
// injected into the session as the user's spoken message. Works in the terminal and VS Code.

let enabled = false
let streaming = false
let busy = false
// Names the voice state of this running Claude Code. It is new at every start, so voice starts off.
let voiceKey = ""

// The bridge's local endpoint for the text being written, and what is still to be sent to it.
let speech = null
let pending = []
let sending = false
// Claude Code may show a sentence between two steps as a short thinking note instead of text.
const MAX_NOTE_LENGTH = 400

async function sendPending($) {
  if (sending) return
  sending = true
  try {
    const session = await $.session.id()
    while (pending.length && speech) {
      const events = []
      for (const event of pending.splice(0)) {
        const last = events[events.length - 1]
        if (event.type === "stream_delta" && last?.type === "stream_delta" && last.id === event.id) last.delta += event.delta
        else events.push({ ...event })
      }
      await $.http.fetch(`http://127.0.0.1:${speech.port}/`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-ai-talks-token": speech.token },
        body: JSON.stringify({ session, events }),
        timeoutMs: 3000,
      })
    }
  } catch {
    pending = []
  } finally {
    sending = false
  }
}

function speak($, event) {
  if (!speech) return
  pending.push(event)
  void sendPending($)
}

async function runControl($, args) {
  const result = await $.process.run(["node", `${$.plugin.root}/control.mjs`, "--session", await $.session.id(), "--key", voiceKey, args], {
    cwd: $.plugin.root,
    env: await $.process.hookEnv(),
    timeoutMs: 15000,
  })
  return result.stdout ?? ""
}

async function refresh($) {
  try {
    const out = await runControl($, "status")
    const next = /voice mode is on/i.test(out)
    const changed = next !== enabled
    enabled = next
    streaming = next && /\(stream\)/i.test(out)
    return changed
  } catch {
    return false
  }
}

// Talking stops the running turn: the engine stops the voice itself, this stops the work.
let runningTurn = null
let interrupting = null
let interrupted = false

const INTERRUPTED_CONTEXT =
  "The user started talking, so your previous turn was stopped partway. A command that was running may still be running in the background. Do what they say first. If they ask you to stop, stop that command too. Continue unfinished work only if it still fits what they said, and check its state before you rely on it."
const RESUME_PROMPT =
  "AI Talks stopped your turn because it heard a sound, but nobody said anything. A command that was running may still be running in the background. Check the state of the step that was stopped and continue where you left off."

function interruptTurn($) {
  if (!runningTurn || interrupting) return
  const turnId = runningTurn
  pending = []
  interrupting = $.turn
    .abort({ turnId })
    .then(() => {
      if (runningTurn === turnId) {
        interrupted = true
        runningTurn = null
      }
    })
    .catch(() => {}) // the turn ended by itself
    .finally(() => {
      interrupting = null
    })
}

async function submitPrompt($, prompt) {
  try {
    const result = await $.prompt.submit(prompt)
    if (result && result.drop) {
      // The session was interrupted; try once more while it is idle.
      await new Promise((resolve) => $.clock.after(1500, resolve))
      await $.prompt.submit(prompt)
    }
  } catch {}
}

async function submitTranscript($, text) {
  await interrupting
  const context = interrupted ? [INTERRUPTED_CONTEXT] : undefined
  interrupted = false
  await submitPrompt($, { text, asUser: true, ...(context && { context }) })
}

async function resumeAfterNoise($) {
  await interrupting
  if (!interrupted) return
  interrupted = false
  await submitPrompt($, { text: RESUME_PROMPT })
}

export function register(on) {
  on("session.start", async ($, e, next) => {
    voiceKey = `${await $.session.id()}-${Date.now()}`
    try {
      await $.command.register({
        name: "talk",
        description: "Toggle AI Talks voice mode for this session (/talk [on|off|stream|full])",
        argumentHint: "[on|off|stream|full]",
      })
    } catch {}
    await refresh($)
    $.ui.invalidate("ui.render")

    // Keep the button in step with /talk, and the voice state with the session id (/clear changes it).
    $.clock.every(1500, async () => {
      if (await refresh($)) $.ui.invalidate("ui.render")
    })

    // Listen while voice mode is on; each transcript line becomes the user's spoken prompt.
    void (async () => {
      const bridge = $.process.spawn({
        argv: ["node", `${$.plugin.root}/bridge.mjs`, voiceKey],
        cwd: $.plugin.root,
      })
      let buffer = ""
      try {
        for await (const chunk of bridge) {
          if (chunk.stream !== "stdout" || !chunk.text) continue
          buffer += chunk.text
          let newline = buffer.indexOf("\n")
          while (newline !== -1) {
            const line = buffer.slice(0, newline).trim()
            buffer = buffer.slice(newline + 1)
            if (line) {
              try {
                const message = JSON.parse(line)
                if (message && message.type === "speech_endpoint") {
                  speech = { port: message.port, token: message.token }
                }
                if (message && message.type === "speech_started") interruptTurn($)
                if (message && message.type === "no_speech") void resumeAfterNoise($)
                if (message && message.type === "transcript" && typeof message.text === "string" && message.text.trim()) {
                  void submitTranscript($, message.text.trim())
                }
              } catch {}
            }
            newline = buffer.indexOf("\n")
          }
        }
      } catch {}
      speech = null
    })()

    return next(e)
  })

  on("turn.start", ($, e, next) => {
    if (e.agentId === undefined) {
      runningTurn = e.turnId
      interrupted = false
    }
    return next(e)
  })
  on("turn.complete", ($, e, next) => {
    if (e.turnId === runningTurn) runningTurn = null
    return next(e)
  })

  // Speak the reply while it is written. Every chunk is passed on first and unchanged.
  on("turn.step", async function* ($, e, next) {
    if (!streaming || !speech || e.agentId) return yield* next(e)
    const prefix = `claude-${e.turnId}-${e.index}`
    let open = null
    let wrote = false
    let note = ""
    const close = () => {
      if (open) speak($, { type: "stream_end", id: open })
      open = null
    }
    const speakNote = () => {
      const text = note.trim()
      note = ""
      if (wrote || !text || text.length > MAX_NOTE_LENGTH) return
      wrote = true
      const id = `${prefix}-note`
      speak($, { type: "stream_start", id })
      speak($, { type: "stream_delta", id, delta: text })
      speak($, { type: "stream_end", id })
    }
    const stream = next(e)
    try {
      for await (const chunk of stream) {
        yield chunk
        if (chunk.kind === "text" && chunk.text) {
          const id = `${prefix}-${chunk.index}`
          if (open !== id) {
            close()
            open = id
            speak($, { type: "stream_start", id })
          }
          wrote = true
          speak($, { type: "stream_delta", id, delta: chunk.text })
        } else if (chunk.kind === "thinking") {
          note += chunk.text
        } else if (chunk.kind === "tool") {
          close()
          speakNote()
        }
      }
      return await stream.result
    } finally {
      close()
    }
  })

  on("command.run", { command: "talk" }, async ($, e) => {
    const arg = (e.args || "").trim() || "toggle"
    let output = ""
    try {
      output = (await runControl($, arg)).trim()
    } catch (error) {
      return { text: `AI Talks: ${String(error)}` }
    }
    await refresh($)
    $.ui.invalidate("ui.render")
    return { text: output || "AI Talks voice mode updated." }
  })

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    if (e.props && e.props.hasSurvey) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const toggle = async () => {
      if (busy) return
      busy = true
      try {
        await runControl($, "toggle")
        await refresh($)
        $.ui.invalidate("ui.render")
      } catch {
      } finally {
        busy = false
      }
    }
    return Box({
      flexDirection: "row",
      columnGap: 1,
      children: [
        Button({
          key: "ai-talks-voice",
          label: enabled ? "AI Talks: voice on" : "AI Talks: voice off",
          plain: true,
          dimColor: !enabled,
          onPress: toggle,
        }),
        Text({ children: [enabled ? "listening · /talk off to stop" : "click or /talk on to start"] }),
      ],
    })
  })
}
