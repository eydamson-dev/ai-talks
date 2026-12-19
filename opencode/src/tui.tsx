// @ts-nocheck -- solid-js and @opentui/solid are host-provided at runtime.
/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { createSignal, onCleanup } from "solid-js"
import { VoiceTalkRpc } from "./rpc.ts"

type VoiceState = { listening?: boolean; sessionID?: string }

export default Plugin.define({
  id: "voice-talk-tui",
  async setup(context) {
    const rpc = context.client.rpc(VoiceTalkRpc)
    const [states, setStates] = createSignal<Record<string, boolean>>({})
    const known = new Set<string>()

    const apply = (sessionID: string, listening: boolean) => {
      setStates((prev) => (prev[sessionID] === listening ? prev : { ...prev, [sessionID]: listening }))
    }

    const refresh = async (sessionID: string) => {
      try {
        const result = (await rpc.status({ sessionID })) as VoiceState
        apply(sessionID, result?.listening === true)
      } catch {
        // Server unavailable; keep the last known state.
      }
    }

    const toggle = async (sessionID: string) => {
      try {
        const result = (await rpc.toggle({ sessionID })) as VoiceState
        const listening = result?.listening === true
        apply(sessionID, listening)
        context.ui.toast.show({
          message: listening ? "Voice mode on." : "Voice mode off.",
          variant: listening ? "success" : "info",
        })
      } catch (error) {
        context.ui.toast.show({ message: `AI Talks unavailable: ${String(error)}`, variant: "error" })
      }
    }

    let unsubscribe: (() => void) | undefined
    try {
      unsubscribe = rpc.events.on("changed", (event: unknown) => {
        const data = (event as { data?: VoiceState })?.data
        if (!data?.sessionID) return
        known.add(data.sessionID)
        apply(data.sessionID, data.listening === true)
      })
    } catch {
      // Polling below still keeps the button current.
    }

    const timer = setInterval(() => {
      for (const sessionID of known) void refresh(sessionID)
    }, 2000)

    context.ui.slot({
      append: "prompt.footer.status",
      render: (input) => {
        const sessionID = input.sessionID
        if (!sessionID) return null
        if (!known.has(sessionID)) {
          known.add(sessionID)
          void refresh(sessionID)
        }
        const on = states()[sessionID] === true
        return (
          <box flexDirection="row" gap={1} onMouseUp={() => void toggle(sessionID)}>
            <text fg={context.theme.text.muted}>voice</text>
            <text fg={on ? context.theme.text.feedback.info.base : context.theme.text.muted}>
              {on ? "on" : "off"}
            </text>
          </box>
        )
      },
    })

    onCleanup(() => {
      clearInterval(timer)
      unsubscribe?.()
    })
  },
})
