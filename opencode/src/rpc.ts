import { Rpc } from "@opencode/plugin/rpc"

const sessionInput = {
  type: "object",
  properties: {
    sessionID: { type: "string" },
    directory: { type: "string" },
  },
  required: ["sessionID"],
  additionalProperties: false,
} as const

const stateOutput = {
  type: "object",
  properties: {
    listening: { type: "boolean" },
    sessionID: { type: "string" },
  },
  required: ["listening", "sessionID"],
  additionalProperties: false,
} as const

export const VoiceTalkRpc = Rpc.define({
  id: "voice-talk",
  methods: {
    status: {
      input: sessionInput,
      output: stateOutput,
    },
    toggle: {
      input: sessionInput,
      output: stateOutput,
    },
  },
  events: {
    changed: {
      schema: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          listening: { type: "boolean" },
        },
        required: ["sessionID", "listening"],
        additionalProperties: false,
      },
    },
  },
})
