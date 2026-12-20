// @ts-nocheck -- solid-js and @opentui/solid are host-provided at runtime.
/** @jsxImportSource @opentui/solid */
import { Plugin } from "@opencode/plugin/tui"
import { createSignal, onCleanup } from "solid-js"
import { AiTalksRpc } from "./rpc.ts"

type VoiceState = { listening?: boolean; sessionID?: string }

export default Plugin.define({
  id: "ai-talks-tui",
  async setup(context) {
    const rpc = context.client.rpc(AiTalksRpc)
    const [states, setStates] = createSignal<Record<string, boolean>>({})
    const known = new Set<string>()
    const pending = new Set<string>()
    const revisions = new Map<string, number>()
    const bump = (sessionID: string) => {
      if (!sessionID) return
      revisions.set(sessionID, (revisions.get(sessionID) ?? 0) + 1)
    }

    const apply = (sessionID: string, listening: boolean) => {
      setStates((prev) => (prev[sessionID] === listening ? prev : { ...prev, [sessionID]: listening }))
    }

    const refresh = async (sessionID: string) => {
      const revision = revisions.get(sessionID) ?? 0
      try {
        const result = (await rpc.status({ sessionID })) as VoiceState
        if ((revisions.get(sessionID) ?? 0) !== revision) return
        apply(sessionID, result?.listening === true)
      } catch {
        // Server unavailable; keep the last known state.
      }
    }

    const toggle = async (sessionID: string, directory?: string) => {
      const key = sessionID || `draft:${directory ?? ""}`
      if (pending.has(key)) return
      pending.add(key)
      bump(sessionID)
      try {
        const result = (await rpc.toggle({ sessionID, directory })) as VoiceState
        const listening = result?.listening === true
        const resolved = result?.sessionID || sessionID
        if (resolved) {
          bump(resolved)
          known.add(resolved)
          apply(resolved, listening)
        }
        if (!sessionID && resolved) {
          try {
            context.ui.router.navigate({ type: "session", sessionID: resolved })
          } catch {
            // The new session still exists even if navigating to it failed.
          }
        }
        context.ui.toast.show({
          message: listening ? "Voice mode on." : "Voice mode off.",
          variant: listening ? "success" : "info",
        })
      } catch (error) {
        context.ui.toast.show({ message: `AI Talks unavailable: ${String(error)}`, variant: "error" })
      } finally {
        pending.delete(key)
      }
    }

    const button = (sessionID: string, directory?: string) => {
      if (sessionID && !known.has(sessionID)) {
        known.add(sessionID)
        void refresh(sessionID)
      }
      const on = sessionID !== "" && states()[sessionID] === true
      return (
        <box flexDirection="row" gap={1} onMouseUp={() => void toggle(sessionID, directory)}>
          <text fg={on ? context.theme.text.feedback.info.base : context.theme.text.muted}>
            {on ? "AI Talks: voice on" : "AI Talks: voice off"}
          </text>
        </box>
      )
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
      append: "session.composer.top",
      render: (input) => {
        if (!input.sessionID) return null
        return button(input.sessionID)
      },
    })

    // New sessions start on the draft/home prompt before they have an id.
    context.ui.slot({
      append: "prompt.footer.status",
      render: (input) => {
        if (input.sessionID) return null
        const directory = (context.location as { directory?: string } | undefined)?.directory
        return button("", directory)
      },
    })

    onCleanup(() => {
      clearInterval(timer)
      unsubscribe?.()
    })
  },
})
