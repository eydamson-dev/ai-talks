import { Plugin } from "@opencode/plugin"
import { buildHotwords, buildVocabulary } from "./vocab.ts"
import { parseTalkCommand, type TalkIntent, type TalkMode } from "./command.ts"
import { EngineClient, type EngineEvent, PluginLog, aiTalksPaths } from "./engine.ts"
import {
  avoidRepeatedStart,
  bridgePhrase,
  continuationPhrase,
  describeTool,
  isSimilarPhrase,
  mergeThoughts,
  summarizeThought,
  takeThoughtSentences,
} from "./narration.ts"
import { AiTalksRpc } from "./rpc.ts"

/** Read a process setting, accepting the earlier VOICE_TALK_* name too. */
function envSetting(name: string): string | undefined {
  return process.env[`AI_TALKS_${name}`] ?? process.env[`VOICE_TALK_${name}`]
}

interface StepState {
  messageID: string
  finish?: string
  texts: Map<number, string>
}

interface ActiveVoice {
  sessionID: string
  mode: TalkMode
  executing: boolean
  currentMessageIDs: Set<string>
  mutedMessages: Set<string>
  seenTextParts: Set<string>
  steps: StepState[]
  toolNames: Map<string, string>
  lastAssistantOutputAt: number
  lastProgressAt: number
  lastProgressText: string
  /** Last filler/progress sentence spoken, so the same one is never repeated back to back. */
  lastSpokenPhrase: string
  /** Recent narration lines, used to skip near-duplicate updates. */
  spokenHistory: string[]
  /** The progress phrase a "Still ..." continuation was already spoken for. */
  continuationSpokenFor: string
  lastAudibleAt: number
  thinkingFillCount: number
  thoughtBuffer: string
  thoughtCandidates: string[]
  lastThoughtSpoken: string
  interruptPromise: Promise<unknown> | null
}

interface SessionEventData {
  sessionID?: string
  assistantMessageID?: string
  ordinal?: number
  delta?: string
  text?: string
  finish?: string
  reason?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
}

const EVENT_TYPES = [
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.step.started",
  "session.step.ended",
  "session.text.delta",
  "session.text.ended",
  "session.reasoning.started",
  "session.reasoning.delta",
  "session.reasoning.ended",
  "session.tool.input.started",
  "session.tool.called",
  "session.idle",
  "session.deleted",
] as const

export default Plugin.define({
  id: "ai-talks",
  async setup(ctx) {
    const paths = aiTalksPaths()
    const log = new PluginLog(paths.logDir)
    const engine = new EngineClient(paths, log)

    let active: ActiveVoice | null = null
    let assistantSpeaking = false
    let voiceStateChanged: ((sessionID: string) => void) | null = null
    let contextHook: { dispose(): Promise<void> | void } | undefined
    const lastMode = new Map<string, TalkMode>()
    const controller = new AbortController()

    log.write(`plugin loaded (engine dir ${paths.engineDir})`)

    void ctx.session
      .hook("context", (event) => {
        const voice = active
        if (!voice || event.sessionID !== voice.sessionID) return
        const text =
          voice.mode === "stream"
            ? "Voice mode is active: your text is read aloud sentence by sentence and the user can interrupt you. Reply in short, plain spoken sentences. Do not use Markdown, lists, code blocks, file paths or URLs unless the user asks. The user hears silence whenever you work without text, so think out loud in the first person and present tense: say what you are doing and thinking as you go, like 'I'm inspecting the audio setup' or 'I think the stale process is blocking the socket', never plans such as 'I'll check' or 'Let's inspect'. Before and after each tool call, say in plain words what you are doing or changing and what you found or suspect and what you think is next. Share the substance of your reasoning briefly, not just the action: the cause you suspect, the tradeoff you are weighing, or the result you just saw. Do not narrate tool mechanics such as 'reading the files' or 'running a command'. Do not repeat a point or action you already narrated in different words. Never use generic filler such as 'Still working on it'. Keep answers brief and direct."
            : "Voice mode is active: your final reply is read aloud after the turn finishes. Reply in short, plain spoken sentences. Do not use Markdown, lists, code blocks, file paths or URLs unless the user asks. Keep answers brief and direct."
        event.system.push({ type: "text", text })
      })
      .then((registration) => {
        contextHook = registration
      })
      .catch((error) => log.write(`context hook registration failed: ${String(error)}`))

    const send = async (message: Record<string, unknown>): Promise<boolean> => {
      try {
        await engine.send(message)
        return true
      } catch (error) {
        log.write(`engine send failed (${String(message.type)}): ${String(error)}`)
        return false
      }
    }

    const startListening = async (sessionID: string, mode: TalkMode): Promise<boolean> => {
      const previousSessionID = active?.sessionID
      if (active) {
        await send({ type: "stop_listening" })
        active = null
      }
      lastMode.set(sessionID, mode)
      assistantSpeaking = false
      const voice: ActiveVoice = {
        sessionID,
        mode,
        executing: false,
        currentMessageIDs: new Set(),
        mutedMessages: new Set(),
        seenTextParts: new Set(),
        steps: [],
        toolNames: new Map(),
        lastAssistantOutputAt: 0,
        lastProgressAt: 0,
        lastProgressText: "",
        lastSpokenPhrase: "",
        spokenHistory: [],
        continuationSpokenFor: "",
        lastAudibleAt: Date.now(),
        thinkingFillCount: 0,
        thoughtBuffer: "",
        thoughtCandidates: [],
        lastThoughtSpoken: "",
        interruptPromise: null,
      }
      const hotwords = buildHotwords(ctx.location.directory)
      const vocabulary = buildVocabulary(ctx.location.directory)
      const accepted = await send({
        type: "listen",
        session: sessionID,
        mode,
        client: "opencode",
        hotwords,
        vocabulary,
      })
      if (!accepted) {
        log.write(`voice start failed (session ${sessionID})`)
        if (previousSessionID) voiceStateChanged?.(previousSessionID)
        return false
      }
      active = voice
      log.write(
        `voice on (session ${sessionID}, mode ${mode}, hotwords=${hotwords.length} chars, vocabulary=${vocabulary.length} terms)`,
      )
      if (previousSessionID && previousSessionID !== sessionID) {
        voiceStateChanged?.(previousSessionID)
      }
      voiceStateChanged?.(sessionID)
      if (envSetting("CONFIRM") !== "0") {
        await send({ type: "say", id: "voice-confirm-on", text: "Voice mode on." })
      }
      return true
    }

    const stopListening = async (sessionID: string, announce: boolean) => {
      const voice = active
      if (!voice || voice.sessionID !== sessionID) return
      active = null
      assistantSpeaking = false
      await send({ type: "cancel_speech" })
      await send({ type: "stop_listening" })
      log.write(`voice off (session ${sessionID})`)
      voiceStateChanged?.(sessionID)
      if (announce && envSetting("CONFIRM") !== "0") {
        await send({ type: "say", id: "voice-confirm-off", text: "Voice mode off." })
      }
    }

    let controlChain: Promise<void> = Promise.resolve()
    const withControlLock = <T>(task: () => Promise<T>): Promise<T> => {
      const result = controlChain.then(task, task)
      controlChain = result.then(
        () => undefined,
        () => undefined,
      )
      return result
    }

    const applyIntentNow = async (sessionID: string, intent: TalkIntent) => {
      if (intent.kind === "invalid") {
        log.write(`invalid /talk argument: ${intent.arg}`)
        return
      }
      const isActiveHere = active?.sessionID === sessionID
      if (intent.kind === "off") {
        await stopListening(sessionID, true)
        return
      }
      if (intent.kind === "on") {
        if (isActiveHere) return
        const mode = lastMode.get(sessionID) ?? active?.mode ?? "stream"
        await startListening(sessionID, mode)
        return
      }
      if (intent.kind === "mode") {
        lastMode.set(sessionID, intent.mode)
        if (isActiveHere) {
          if (active) active.mode = intent.mode
          log.write(`voice mode switched to ${intent.mode} (session ${sessionID})`)
          return
        }
        await startListening(sessionID, intent.mode)
        return
      }
      // toggle
      if (isActiveHere) {
        await stopListening(sessionID, true)
      } else {
        const mode = lastMode.get(sessionID) ?? active?.mode ?? "stream"
        await startListening(sessionID, mode)
      }
    }

    const applyIntent = (sessionID: string, intent: TalkIntent) =>
      withControlLock(() => applyIntentNow(sessionID, intent))

    try {
      const registration = await ctx.rpc.register(AiTalksRpc, {
        status: async (input) => {
          const sessionID = String((input as { sessionID?: string } | undefined)?.sessionID ?? "")
          return { sessionID, listening: sessionID !== "" && active?.sessionID === sessionID }
        },
        toggle: async (input) =>
          withControlLock(async () => {
            const data = (input ?? {}) as { sessionID?: string; directory?: string }
            let sessionID = String(data.sessionID ?? "")
            if (!sessionID) {
              const directory =
                typeof data.directory === "string" && data.directory
                  ? data.directory
                  : ctx.location.directory
              try {
                const created = await ctx.session.create({ location: { directory } })
                sessionID = String((created as { id?: string } | undefined)?.id ?? "")
                log.write(`created session ${sessionID} from draft for voice mode`)
              } catch (error) {
                log.write(`session create failed: ${String(error)}`)
              }
              if (!sessionID) return { sessionID: "", listening: false }
            }
            if (active?.sessionID === sessionID) {
              await stopListening(sessionID, true)
            } else {
              await applyIntentNow(sessionID, { kind: "toggle" })
            }
            return { sessionID, listening: active?.sessionID === sessionID }
          }),
      })
      voiceStateChanged = (sessionID: string) => {
        void registration.events
          .emit("changed", { sessionID, listening: active?.sessionID === sessionID })
          .catch((error) => log.write(`rpc changed emit failed: ${String(error)}`))
      }
    } catch (error) {
      log.write(`rpc registration failed: ${String(error)}`)
    }

    const handleEngineEvent = (event: EngineEvent) => {
      const voice = active
      if (!voice) return
      if (event.type === "speech_started") {
        if (event.session !== undefined && event.session !== voice.sessionID) return
        log.write(`speech started (executing=${voice.executing})`)
        if (voice.executing && !voice.interruptPromise) {
          const sessionID = voice.sessionID
          voice.interruptPromise = ctx.session
            .interrupt({ sessionID })
            .then((result) => {
              log.write(`speech interrupt result: ${JSON.stringify(result)}`)
            })
            .catch((error) => {
              log.write(`speech interrupt failed: ${String(error)}`)
            })
        }
        return
      }
      if (event.type === "barge_in") {
        if (event.session !== undefined && event.session !== voice.sessionID) return
        assistantSpeaking = false
        for (const messageID of voice.currentMessageIDs) voice.mutedMessages.add(messageID)
        log.write(`barge-in received (session ${voice.sessionID}, executing=${voice.executing})`)
        if (voice.executing) {
          const sessionID = voice.sessionID
          voice.interruptPromise = ctx.session
            .interrupt({ sessionID })
            .then((result) => {
              log.write(`interrupt result: ${JSON.stringify(result)}`)
            })
            .catch((error) => {
              log.write(`interrupt failed: ${String(error)}`)
            })
        }
        return
      }
      if (event.type === "transcript") {
        if (event.session !== undefined && event.session !== voice.sessionID) return
        const text = typeof event.text === "string" ? event.text.trim() : ""
        if (!text) return
        const bargeIn = event.barge_in === true
        log.write(`transcript received (chars=${text.length}, barge_in=${bargeIn})`)
        voice.thoughtBuffer = ""
        voice.thoughtCandidates = []
        voice.lastThoughtSpoken = ""
        const sessionID = voice.sessionID
        const pendingInterrupt = voice.interruptPromise
        voice.interruptPromise = null
        void (async () => {
          try {
            if (pendingInterrupt) await pendingInterrupt
            else if (voice.executing) {
              log.write("interrupting running turn before prompt")
              await ctx.session.interrupt({ sessionID })
            }
            if (!active || active.sessionID !== sessionID) return
            await ctx.session.prompt({ sessionID, text, delivery: "steer" })
            if (!active || active.sessionID !== sessionID) return
            if (envSetting("BRIDGE") !== "0") {
              const phrase = bridgePhrase(text)
              log.write(`bridge ack sent (chars=${phrase.length})`)
              const now = Date.now()
              active.lastAudibleAt = now
              active.thinkingFillCount = 0
              await send({ type: "say", id: `bridge-${now}`, text: phrase })
            }
            log.write(`prompt submitted (session ${sessionID})`)
          } catch (error) {
            log.write(`prompt submit failed: ${String(error)}`)
          }
        })()
        return
      }
      if (event.type === "listening") {
        log.write(
          `engine listening (echo_cancel=${String(event.echo_cancel)}, source=${String(event.source)})`,
        )
        return
      }
      if (event.type === "speaking_started" || event.type === "speaking_finished") {
        const id = String(event.id ?? "")
        if (
          !id.startsWith("progress-") &&
          !id.startsWith("voice-confirm") &&
          !id.startsWith("bridge-")
        ) {
          assistantSpeaking = event.type === "speaking_started"
          if (!assistantSpeaking) {
            voice.lastAssistantOutputAt = Date.now()
            voice.lastAudibleAt = Date.now()
          }
        } else if (event.type === "speaking_finished") {
          voice.lastAudibleAt = Date.now()
        }
        if (envSetting("DEBUG") === "1") {
          log.write(`engine ${event.type} id=${id}`)
        }
        return
      }
      if (event.type === "error") {
        log.write(`engine error: ${String(event.message)}`)
        return
      }
      if (event.type === "engine_disconnected") {
        const sessionID = voice.sessionID
        log.write(`engine disconnected (session ${sessionID})`)
        active = null
        assistantSpeaking = false
        voiceStateChanged?.(sessionID)
        return
      }
    }

    engine.onEvent(handleEngineEvent)

    const isRecentPhrase = (voice: ActiveVoice, phrase: string) =>
      voice.spokenHistory.some((earlier) => earlier === phrase || isSimilarPhrase(earlier, phrase))

    const rememberPhrase = (voice: ActiveVoice, phrase: string) => {
      voice.lastSpokenPhrase = phrase
      voice.spokenHistory.push(phrase)
      if (voice.spokenHistory.length > 6) voice.spokenHistory.shift()
    }

    const narrateTool = (voice: ActiveVoice, callID: string, name: string, input: unknown) => {
      if (voice.mode !== "stream") return
      const phrase = describeTool(name, input)
      if (!phrase) return
      const now = Date.now()
      if (now - voice.lastProgressAt < 2200) return
      if (voice.lastProgressText === phrase) return
      if (isRecentPhrase(voice, phrase)) return
      voice.lastProgressAt = now
      voice.lastProgressText = phrase
      voice.continuationSpokenFor = ""
      rememberPhrase(voice, phrase)
      voice.lastAudibleAt = now
      voice.thinkingFillCount = 0
      voice.thoughtBuffer = ""
      voice.thoughtCandidates = []
      voice.lastThoughtSpoken = ""
      log.write(`progress narration id=${callID} name=${name || "?"} text=${JSON.stringify(phrase)}`)
      void send({ type: "say", id: `progress-${callID}`, text: phrase })
    }

    const handleSessionEvent = (event: EngineEvent) => {
      const voice = active
      if (!voice) return
      const data = (event.data ?? {}) as SessionEventData
      if (data.sessionID !== voice.sessionID) return
      switch (event.type) {
        case "session.execution.started": {
          log.write(`execution started (session ${voice.sessionID})`)
          voice.executing = true
          voice.interruptPromise = null
          voice.currentMessageIDs.clear()
          voice.mutedMessages.clear()
          voice.steps = []
          voice.seenTextParts.clear()
          voice.toolNames.clear()
          voice.lastAssistantOutputAt = 0
          voice.lastProgressAt = 0
          voice.lastProgressText = ""
          voice.lastSpokenPhrase = ""
          voice.spokenHistory = []
          voice.continuationSpokenFor = ""
          voice.lastAudibleAt = Date.now()
          voice.thinkingFillCount = 0
          voice.thoughtBuffer = ""
          voice.thoughtCandidates = []
          voice.lastThoughtSpoken = ""
          return
        }
        case "session.tool.input.started": {
          const callID = data.id ?? ""
          const name = data.name ?? ""
          if (callID && name) voice.toolNames.set(callID, name)
          return
        }
        case "session.tool.called": {
          const callID = data.id ?? ""
          const messageID = data.assistantMessageID ?? ""
          if (messageID && voice.mutedMessages.has(messageID)) return
          voice.thoughtBuffer = ""
          voice.thoughtCandidates = []
          voice.lastThoughtSpoken = ""
          const name = voice.toolNames.get(callID) ?? ""
          narrateTool(voice, callID || `tool-${Date.now()}`, name, data.input)
          return
        }
        case "session.reasoning.started": {
          voice.thoughtBuffer = ""
          voice.thoughtCandidates = []
          return
        }
        case "session.reasoning.delta": {
          const messageID = data.assistantMessageID ?? ""
          const delta = data.delta ?? ""
          if (!messageID || !delta || voice.mutedMessages.has(messageID)) return
          voice.lastAssistantOutputAt = 0
          voice.thoughtBuffer += delta
          if (voice.thoughtBuffer.length > 1200) voice.thoughtBuffer = voice.thoughtBuffer.slice(-600)
          const { sentences, rest } = takeThoughtSentences(voice.thoughtBuffer)
          voice.thoughtBuffer = rest
          for (const sentence of sentences) {
            const summary = summarizeThought(sentence)
            if (!summary) continue
            voice.thoughtCandidates.push(summary)
            if (voice.thoughtCandidates.length > 4) voice.thoughtCandidates.shift()
          }
          return
        }
        case "session.reasoning.ended": {
          if (voice.thoughtBuffer.trim()) {
            const summary = summarizeThought(`${voice.thoughtBuffer.trim()}.`)
            if (summary) {
              voice.thoughtCandidates.push(summary)
              if (voice.thoughtCandidates.length > 4) voice.thoughtCandidates.shift()
            }
            voice.thoughtBuffer = ""
          }
          if (voice.thoughtCandidates.length === 0 && typeof data.text === "string" && data.text.trim()) {
            const { sentences } = takeThoughtSentences(data.text)
            for (const sentence of sentences) {
              const summary = summarizeThought(sentence)
              if (!summary) continue
              voice.thoughtCandidates.push(summary)
              if (voice.thoughtCandidates.length > 4) voice.thoughtCandidates.shift()
            }
          }
          return
        }
        case "session.step.started": {
          const messageID = data.assistantMessageID ?? ""
          voice.steps.push({ messageID, texts: new Map() })
          if (messageID) voice.currentMessageIDs.add(messageID)
          return
        }
        case "session.text.delta": {
          const messageID = data.assistantMessageID ?? ""
          const ordinal = data.ordinal ?? 0
          const delta = data.delta ?? ""
          if (!messageID || !delta) return
          voice.currentMessageIDs.add(messageID)
          voice.thoughtBuffer = ""
          voice.thoughtCandidates = []
          if (voice.mode !== "stream") return
          const stepIndex = Math.max(0, voice.steps.length - 1)
          const partID = `${stepIndex}:${messageID}:${ordinal}`
          if (voice.mutedMessages.has(messageID)) {
            voice.seenTextParts.add(partID)
            return
          }
          if (!voice.seenTextParts.has(partID)) {
            voice.seenTextParts.add(partID)
            void send({ type: "stream_start", id: partID })
          }
          voice.lastAssistantOutputAt = Date.now()
          voice.lastAudibleAt = Date.now()
          voice.thinkingFillCount = 0
          void send({ type: "stream_delta", id: partID, delta })
          return
        }
        case "session.text.ended": {
          const messageID = data.assistantMessageID ?? ""
          const ordinal = data.ordinal ?? 0
          const text = data.text ?? ""
          if (!messageID) return
          voice.currentMessageIDs.add(messageID)
          voice.thoughtBuffer = ""
          voice.thoughtCandidates = []
          let step = voice.steps[voice.steps.length - 1]
          if (!step) {
            step = { messageID, texts: new Map() }
            voice.steps.push(step)
          }
          step.texts.set(ordinal, text)
          if (voice.mode !== "stream") return
          const stepIndex = Math.max(0, voice.steps.length - 1)
          const partID = `${stepIndex}:${messageID}:${ordinal}`
          if (voice.mutedMessages.has(messageID)) {
            if (voice.seenTextParts.has(partID)) void send({ type: "stream_end", id: partID })
            voice.seenTextParts.add(partID)
            return
          }
          if (voice.seenTextParts.has(partID)) {
            voice.lastAssistantOutputAt = Date.now()
            voice.lastAudibleAt = Date.now()
            voice.thinkingFillCount = 0
            void send({ type: "stream_end", id: partID })
          } else {
            voice.seenTextParts.add(partID)
            if (text.trim()) {
              voice.lastAssistantOutputAt = Date.now()
              voice.lastAudibleAt = Date.now()
              voice.thinkingFillCount = 0
              void send({ type: "say", id: partID, text })
            }
          }
          return
        }
        case "session.step.ended": {
          const messageID = data.assistantMessageID ?? ""
          const step = [...voice.steps].reverse().find((s) => s.messageID === messageID)
          if (step) step.finish = data.finish
          return
        }
        case "session.execution.succeeded": {
          log.write(`execution succeeded (session ${voice.sessionID}, mode ${voice.mode})`)
          voice.executing = false
          voice.interruptPromise = null
          if (voice.mode === "full") {
            let finalStep: StepState | undefined
            for (let i = voice.steps.length - 1; i >= 0; i--) {
              if (voice.steps[i]!.finish === "stop") {
                finalStep = voice.steps[i]
                break
              }
            }
            if (!finalStep && voice.steps.length > 0) finalStep = voice.steps[voice.steps.length - 1]
            if (finalStep && finalStep.texts.size > 0) {
              const ordinals = [...finalStep.texts.keys()].sort((a, b) => a - b)
              const spoken = ordinals.map((o) => finalStep!.texts.get(o) ?? "").join("\n")
              if (spoken.trim()) void send({ type: "say", id: `turn-${Date.now()}`, text: spoken })
              voice.lastAssistantOutputAt = Date.now()
              voice.lastAudibleAt = Date.now()
              voice.thinkingFillCount = 0
            }
          }
          voice.steps = []
          voice.currentMessageIDs.clear()
          return
        }
        case "session.execution.failed":
        case "session.execution.interrupted": {
          voice.executing = false
          voice.interruptPromise = null
          voice.steps = []
          voice.currentMessageIDs.clear()
          return
        }
        case "session.idle": {
          voice.executing = false
          return
        }
        case "session.deleted": {
          const sessionID = voice.sessionID
          void withControlLock(() => stopListening(sessionID, false))
          return
        }
      }
    }

    const thinkingTimer = setInterval(() => {
      const voice = active
      if (!voice || !voice.executing || assistantSpeaking || voice.mode !== "stream") return
      if (voice.thinkingFillCount >= 20) return
      const now = Date.now()
      if (now - voice.lastAudibleAt < 2400) return
      if (now - voice.lastProgressAt < 1800) return
      if (now - voice.lastAssistantOutputAt < 2400) return
      let phrase: string | null = null
      let kind = "progress"
      let continuation = false
      const history = voice.spokenHistory.length > 0 ? voice.spokenHistory : voice.lastSpokenPhrase
      if (voice.thoughtCandidates.length > 0) {
        const candidates = voice.thoughtCandidates.filter(
          (candidate) =>
            candidate !== voice.lastThoughtSpoken &&
            !voice.spokenHistory.some(
              (earlier) => earlier === candidate || isSimilarPhrase(earlier, candidate),
            ),
        )
        voice.thoughtCandidates = []
        let latest: string | null = null
        for (const candidate of candidates) {
          if (!latest) {
            latest = candidate
            continue
          }
          latest = mergeThoughts(latest, candidate) ?? candidate
        }
        if (latest) {
          const rewritten = avoidRepeatedStart(latest, history)
          if (rewritten !== voice.lastSpokenPhrase && !isRecentPhrase(voice, rewritten)) {
            phrase = rewritten
            kind = "thought"
          }
        }
      }
      if (!phrase && voice.lastProgressText) {
        const next = continuationPhrase(
          voice.lastProgressText,
          voice.lastSpokenPhrase,
          voice.continuationSpokenFor,
        )
        if (next && !isRecentPhrase(voice, next)) {
          const rewritten = avoidRepeatedStart(next, history)
          if (rewritten !== voice.lastSpokenPhrase && !isRecentPhrase(voice, rewritten)) {
            phrase = rewritten
            continuation = true
          }
        }
      }
      if (!phrase) return
      voice.thinkingFillCount += 1
      voice.lastProgressAt = now
      voice.lastAudibleAt = now
      rememberPhrase(voice, phrase)
      if (kind === "thought") voice.lastThoughtSpoken = phrase
      if (continuation) voice.continuationSpokenFor = voice.lastProgressText
      log.write(
        `thinking summary sent (session ${voice.sessionID}, count=${voice.thinkingFillCount}, kind=${kind}, text=${JSON.stringify(phrase)})`,
      )
      void send({ type: "say", id: `progress-thinking-${now}`, text: phrase })
    }, 1000)

    void ctx.command
      .transform((editor) => {
        editor.add({
          name: "talk",
          description: "Toggle voice conversation for this session (/talk [on|off|stream|full])",
          execute: async ({ sessionID, prompt }) => {
            const raw = prompt?.text ?? ""
            log.write(`command /talk invoked (raw=${JSON.stringify(raw)})`)
            await applyIntent(sessionID, parseTalkCommand(raw))
          },
        })
      })
      .catch((error) => log.write(`command registration failed: ${String(error)}`))

    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({
          types: [...EVENT_TYPES],
          signal: controller.signal,
        })) {
          handleSessionEvent(event as unknown as EngineEvent)
        }
      } catch (error) {
        if (!controller.signal.aborted) log.write(`event subscription failed: ${String(error)}`)
      }
    })()

    return async () => {
      controller.abort()
      clearInterval(thinkingTimer)
      if (contextHook) {
        try {
          await contextHook.dispose()
        } catch (error) {
          log.write(`context hook dispose failed: ${String(error)}`)
        }
      }
      if (active) {
        await send({ type: "cancel_speech" })
        await send({ type: "stop_listening" })
        active = null
      }
      engine.close()
      log.write("plugin unloaded")
    }
  },
})
