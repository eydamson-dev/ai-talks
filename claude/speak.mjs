// Hand text to the AI Talks engine without waiting for it to be spoken: the engine queues sentences.
import { EngineClient } from "./ipc.mjs"

export async function speak(paths, log, label, text, timeoutMs = 1500) {
  const client = new EngineClient(paths, log, { autoSpawn: false })
  let timer
  try {
    const accepted = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("engine did not answer")), timeoutMs)
      client.onEvent((event) => {
        if (event.type === "pong") resolve()
        if (event.type === "engine_disconnected") reject(new Error("engine disconnected"))
      })
    })
    accepted.catch(() => {})
    const id = `claude-${Date.now()}`
    await Promise.race([client.connect(), accepted])
    await client.send({ type: "say", id, text, client: "claude-hook" })
    // The engine handles messages in order, so a pong means the text is queued.
    await client.send({ type: "ping" })
    await accepted
    log.write(`${label} sent ${text.length} chars (${id})`)
    return true
  } catch (error) {
    log.write(`${label} skipped: ${String(error)}`)
    return false
  } finally {
    clearTimeout(timer)
    client.close()
  }
}

export async function readHookInput() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")
}
