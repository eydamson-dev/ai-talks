import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

type VoiceState = { listening?: boolean; sessionID?: string }

function voiceState(value: unknown): VoiceState {
  if (!value || typeof value !== "object") return {}
  const record = value as Record<string, unknown>
  if (record.output && typeof record.output === "object") return record.output as VoiceState
  if (record.data && typeof record.data === "object") return record.data as VoiceState
  return record as VoiceState
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Tabs = ctx.GetService("Tabs")
  const Toast = ctx.GetService("Toast")
  const states: Record<string, boolean> = {}
  const known = new Set<string>()
  const pending = new Set<string>()
  const revisions: Record<string, number> = {}
  const changed = ctx.CreateSignal()

  function bump(sessionId: string) {
    if (!sessionId) return
    revisions[sessionId] = (revisions[sessionId] ?? 0) + 1
  }

  async function refresh(sessionId: string) {
    const revision = revisions[sessionId] ?? 0
    try {
      const res = await Server.RpcAsync<unknown>("ai-talks", "status", {
        sessionID: sessionId,
      })
      if (!res.ok) return
      if ((revisions[sessionId] ?? 0) !== revision) return
      const listening = voiceState(res.json).listening === true
      if (states[sessionId] !== listening) {
        states[sessionId] = listening
        changed.Fire()
      }
    } catch {
      // The server may not be running yet; the next poll tries again.
    }
  }

  function ensure(sessionId: string) {
    if (known.has(sessionId)) return
    known.add(sessionId)
    void refresh(sessionId)
  }

  async function toggle(sessionId: string, directory?: string) {
    const key = sessionId || `draft:${directory ?? ""}`
    if (pending.has(key)) return
    pending.add(key)
    bump(sessionId)
    try {
      const res = await Server.RpcAsync<unknown>("ai-talks", "toggle", {
        sessionID: sessionId,
        directory,
      })
      if (res.ok) {
        const state = voiceState(res.json)
        const listening = state.listening === true
        const resolved = state.sessionID || sessionId
        if (resolved) {
          bump(resolved)
          states[resolved] = listening
          known.add(resolved)
        }
        changed.Fire()
        if (!sessionId && resolved) {
          try {
            Tabs.Open({ sessionId: resolved })
          } catch {
            // The new session still exists even if focusing its tab failed.
          }
        }
        if (listening) {
          Toast.Success(
            "Voice on",
            sessionId
              ? "Listening hands-free in this session."
              : "Listening hands-free in a new session.",
          )
        } else {
          Toast.Info("Voice off", "Hands-free voice mode stopped.")
        }
      } else {
        Toast.Error("AI Talks unavailable", res.error ?? "Could not reach the plugin.")
      }
    } catch (error) {
      Toast.Error("AI Talks unavailable", String(error))
    } finally {
      pending.delete(key)
    }
  }

  const timer = setInterval(() => {
    for (const sessionId of known) void refresh(sessionId)
  }, 2000)
  task.signal.addEventListener("abort", () => clearInterval(timer))

  ctx.AddSlot({
    id: "voice-toggle",
    at: "composer.toolbar",
    order: 100,
    render: (view, props) => {
      const sessionId = props.sessionId ?? ""
      if (sessionId) ensure(sessionId)
      const listening = sessionId !== "" && states[sessionId] === true
      return view.Memo(
        `voice-toggle:${sessionId || "draft"}`,
        `${sessionId || "draft"}:${listening ? 1 : 0}:${changed.Version()}`,
        () =>
          ui.row(
            {
              grow: 1000,
              shrink: true,
              minW: 28,
              h: 28,
              justify: "end",
              align: "center",
            },
            [
              ui.iconButton({
                icon: "waveform",
                variant: listening ? "primary" : "ghost",
                size: "small",
                w: 28,
                h: 28,
                pad: 0,
                label: listening ? "Turn voice mode off" : "Turn voice mode on",
                help: listening ? "Voice mode on" : "Voice mode off",
                pressed: listening,
                onPress: view.Handler(() => toggle(sessionId, props.directory)),
              }),
            ],
          ),
      )
    },
  })
})
