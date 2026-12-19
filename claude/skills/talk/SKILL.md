---
name: talk
description: Toggle AI Talks voice mode for this Claude Code session (on, off, stream, full, toggle or status).
argument-hint: "[on|off|stream|full]"
disable-model-invocation: true
---

Voice mode control:

!`node "${CLAUDE_PLUGIN_ROOT}/control.mjs" --session "${CLAUDE_SESSION_ID}" $ARGUMENTS`

Reply with one short sentence reporting the AI Talks voice mode status above. Do not call any tools.
