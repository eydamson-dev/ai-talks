# AGENTS.md: AI Talks

Instructions for every AI coding tool in this repository. Claude Code loads this file through
`CLAUDE.md`. Keep it short: every session reads it. User documentation is in `README.md`.

## What this project is

Hands-free voice conversation for OpenCode and Claude Code. One local Python engine owns all the
audio; two thin plugins connect it to the coding tools. Speech runs on the user's own machine.

| Path | What it is |
|---|---|
| `engine/ai_talks/` | Python daemon: microphone, speech detection, speech to text, text to speech, playback |
| `opencode/` | OpenCode V2 plugin (TypeScript): `src/index.ts` server, `src/tui.tsx` terminal button, `gui/init.ts` desktop button |
| `claude/` | Claude Code plugin (plain `.mjs`, no dependencies): `hooks/register.js` mod, `bridge.mjs` listener, `hook-*.mjs` hooks |
| `install.sh`, `install.ps1`, `uninstall.sh`, `uninstall.ps1`, `scripts/setup.*` | Installers for users, and the engine setup they call |
| `scripts/package.sh`, `scripts/release-notes.sh` | Release tools, not shipped to users |
| `CHANGELOG.md` | What changed for users; its sections become the release notes |

## Commands

There is no CI, so run the checks for what you changed, and all of them before a pull request.

```bash
# First time in a clone: plugin dependencies only, nothing else on the machine changes
(cd opencode && pnpm install)

# Engine (needs the venv that scripts/setup.sh creates)
(cd engine && PYTHONPATH=. ~/.local/share/ai-talks/venv/bin/python -m unittest discover -s tests)

# OpenCode plugin. The main typecheck does not cover gui/, so it has its own.
(cd opencode && pnpm typecheck && pnpm exec tsc -p gui --noEmit && pnpm test)

# Claude Code plugin
(cd claude && npm test)

# Shell scripts
for f in install.sh uninstall.sh scripts/*.sh; do bash -n "$f" || echo "FAILED: $f"; done
```

One test file: `python -m unittest tests.test_speech` (same folder and `PYTHONPATH`), or
`node --test test/<file>`. The speech detection test that needs a recording is skipped unless
`AI_TALKS_TEST_SPEECH_WAV` points to one.

`src/tui.tsx` has `@ts-nocheck`, so the typecheck proves nothing about it. Say in the pull request
when the buttons, real audio or Windows were not tested by hand.

## How it fits together

- The plugins start the engine when it is needed (`python -m ai_talks`) and share it. They exchange
  one JSON object per line over a Unix socket on Linux, or over TCP on `127.0.0.1` on Windows,
  where every message must carry the token from `engine.json`.
- Plugin to engine: `listen`, `stop_listening`, `say`, `stream_start`, `stream_delta`, `stream_end`,
  `cancel_speech`, `status`, `ping`, `shutdown`.
- Engine to plugin: `listening`, `stopped`, `speech_started`, `speech_ended`, `no_speech`,
  `transcript`, `barge_in`, `speaking_started`, `speaking_finished`, `speech_cancelled`, `status`,
  `pong`, `error`.
- In Claude Code the mod streams the reply to the bridge while it is written. The hooks are the
  fallback for turns that were not streamed.

### Keep these in step

| When you change | Change it here too |
|---|---|
| A message or event | `engine/ai_talks/daemon.py` and both plugins |
| The engine client or the paths | `opencode/src/engine.ts` and `claude/ipc.mjs` (separate copies on purpose); paths also in `engine/ai_talks/config.py` |
| What the assistant is told in voice mode | `opencode/src/index.ts` (context hook) and `claude/hook-prompt.mjs` |
| A setting | `engine/ai_talks/config.py` or the plugin that reads it, and the settings table in `README.md` |
| A `/talk` option | `opencode/src/command.ts`, `claude/control.mjs`, the hints in `claude/hooks/register.js` and `claude/skills/talk/SKILL.md`, `README.md` |
| `install.sh` | `install.ps1`, and both uninstallers if something new is left on the machine |
| `uninstall.sh` | `uninstall.ps1` (same behaviour and options) |
| A new top-level file users need | the file lists in `scripts/package.sh`, `install.sh` and `install.ps1` |
| `opencode/package.json` dependencies | `opencode/pnpm-lock.yaml` (the installers use a frozen lockfile) |

## Rules

- **Voice starts off.** The microphone opens only after the user asks for it. Never save "on"
  across restarts or share it between Claude Code windows.
- **Speech stays local.** Do not send audio or transcripts to an outside service.
- **Hooks never block Claude Code.** They print nothing except the prompt hook's context, catch
  their errors, exit 0 and do not wait for speech to finish.
- **Speak prose only.** The engine strips Markdown and skips code blocks. OpenCode's spoken thoughts also
  skip paths, code, URLs and secrets; keep it that way.
- **Keep old names working.** Existing `VOICE_TALK_*` fallbacks and `voice_talk_*` cleanup stay,
  for people who update from 0.2.1 or earlier.
- **Keep both platforms.** Linux is tested; Windows has never been run on real hardware, so do not
  claim that it works. macOS is not supported.
- **Ask before touching the live setup.** `install.sh`, `uninstall.sh`, their `.ps1` versions and
  `claude/install-claude.mjs` edit the user's real OpenCode and Claude Code settings. Test them with
  a temporary `HOME`. `uninstall.sh --dry-run` is safe.
- Never commit models, recordings, logs or `dist/`.

## Style

- Python: standard library `unittest`, type hints, `from __future__ import annotations`.
- TypeScript runs directly in Node: write the `.ts` ending in imports, and use no enums or other
  syntax that needs compiling. No semicolons, double quotes, two spaces.
- Comments say why, not what. Add a test with each bug fix.
- Text for users (README, changelog, messages) uses short, plain sentences.

## Traps

- **Your change has no effect.** Claude Code runs a copy in `~/.claude/skills/ai-talks`, so `claude/`
  must be installed again and Claude Code restarted. OpenCode needs a restart. A running engine keeps
  the old code until it exits, 15 seconds after voice is off everywhere.
- **OpenCode loads the plugin once per location.** Several instances run at once. The engine accepts
  speech only from the connection that last owned listening, so a stale instance cannot double it.
- **Claude hooks are not that connection.** Their `say` must include `client: "claude-hook"`, or the
  engine drops it without an error.
- **Claude hooks can run before the transcript is saved.** Wait for the hook's `tool_use_id`; in the
  Stop hook prefer `last_assistant_message`.
- **The transcript repeats old messages.** Accept only `type: "assistant"` entries from the current
  step. Made-up transcripts hide this, so test with the shape of a real one.
- **`speaking_finished` is not "done".** It comes once per sentence and never for cancelled speech.
  To know that text was queued, send `ping` and wait for `pong`.
- **Echo cancellation needs a matching pair.** Record from `ai_talks_source` and play to
  `ai_talks_sink`, or the assistant hears itself.

Logs are in `~/.local/share/ai-talks/logs`: `engine.log`, `opencode-plugin.log`, `claude.log`.

## Git and releases

- **Update `main` first.** Before starting any work, fetch and fast-forward `main`; check
  `origin/main` again before opening or merging a pull request.
- Branch from `main` as `<type>/<short-description>` and open a pull request. Use Conventional
  Commits; the pull request title becomes the squash commit. The owner merges.
- No AI attribution in commits or pull requests.
- This repository is public: no secrets, personal paths or machine names.
- **Changelog:** a change that users will notice adds a line under `## [Unreleased]` in
  `CHANGELOG.md`, in the same pull request. Say what it means for the user, not which code changed.
  Skip it for tests, refactoring and internal docs.
- **Release only when the owner asks.** Users get tagged releases, never `main`. The steps are in
  `README.md` under "Making a release". The version is in four files: `opencode/package.json`,
  `opencode/plugin.toml`, `claude/package.json` and `claude/.claude-plugin/plugin.json`.
