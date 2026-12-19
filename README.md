# AI Talks (formerly Voice Talk)

Voice conversation for coding-agent sessions: hands-free microphone input, spoken
replies, and barge-in while the assistant is talking.

Status: **OpenCode V2 integration is working on Linux and Windows** (macOS is not
supported yet). **Claude Code is supported through a plugin** that works in the
terminal and the VS Code extension: a voice button above the prompt, `/talk`,
spoken replies and voice transcripts as prompts (see [Claude Code](#claude-code)).

## What it does

- `/talk` (opt-in, per session): toggles voice mode on or off for the current session (also available as an icon button in the composer footer in OpenCode Desktop and a `voice on/off` indicator in the TUI).
  - `/talk off` / `/talk stop` — turn voice mode off.
  - `/talk on` / `/talk start` — turn it on.
  - `/talk stream` — speak sentences as they stream (default).
  - `/talk full` — speak only the final reply after the turn finishes.
- Hands-free capture: VAD detects when you start and stop talking and the local
  speech recognizer transcribes; the plugin injects the result as a normal user
  prompt. On Linux, Hex (local Parakeet Unified English) is preferred and the
  project's terms are synced into its vocabulary at `/talk`; elsewhere, or when
  Hex is unavailable, it falls back to faster-whisper.
- Streaming sentences: clauses and short sentences are synthesized and played
  while the reply is still being generated (first clause around 16 words, or at
  the first comma after a few words); Markdown is stripped and fenced code
  blocks are skipped.
- Spoken progress: while voice mode is in `stream` mode the assistant is
  instructed to say one short sentence before each tool call; the plugin also
  speaks a short fallback phrase from tool events (for example “Checking the
  page.”) if the assistant does not narrate first. The same filler sentence is
  never spoken twice in a row, and a “Still …” continuation is spoken once per
  progress phrase.
- Barge-in: start talking while the assistant is speaking and playback stops
  immediately. If the turn is still executing, it is interrupted and your new
  utterance is submitted as the next prompt.
- Non-voice sounds are ignored: a local Silero VAD model confirms that the
  captured audio contains real speech before `speech_started`, barge-in or
  transcription happen. Noise, clicks, typing and rumble are dropped silently.
- Echo cancellation: on Linux a PipeWire `module-echo-cancel` virtual source/sink
  is loaded only while voice mode is on, so desk speakers and the mic can be used
  together; it is removed when voice mode stops. On Windows there is no
  echo-cancel module: use headphones (or an OS-level option) to avoid hearing
  the assistant through the microphone.

## Install (copy and paste)

**Linux** (PipeWire or PulseAudio, Python 3 with `venv`, Node.js with `pnpm`,
`git`, `curl`). It fetches the repository if needed, installs the engine, models
and Hex (when available), installs the OpenCode plugin and enables it:

```bash
curl -fsSL https://raw.githubusercontent.com/eydamson-dev/ai-talks/main/install.sh | bash
```

**Windows** (PowerShell, Python 3, Node.js with `pnpm`, `git`). The same one-line
install, including Hex dictation (x64 or ARM64, via Hex's official installer):

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://raw.githubusercontent.com/eydamson-dev/ai-talks/main/install.ps1 -UseBasicParsing | iex"
```

From a checkout of the repository, run `bash install.sh` (Linux) or
`powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1` (Windows).
Then restart OpenCode and type `/talk` in a session. `/talk stream` (default)
speaks as replies stream, `/talk full` speaks only the final reply, and
`/talk off` stops.

The installers also install and register the Claude Code integration when the
`claude` command is on PATH (`node ~/projects/ai-talks/claude/install-claude.mjs`
does the same by hand). On Linux, set
`VOICE_TALK_SKIP_HEX=1` before the command to skip Hex and use the
faster-whisper fallback. Overrides: `AI_TALKS_HOME` (default
`~/projects/ai-talks`), `AI_TALKS_REPO_URL`, `OPENCODE_CONFIG`. If OpenCode's
global config is rendered from dotfiles, add the plugin path
(`$AI_TALKS_HOME/opencode`, default `~/projects/ai-talks/opencode`) to that
config's source too, or run the installer with `OPENCODE_CONFIG=<that file>`.
On Windows the installer edits `%APPDATA%\opencode\opencode.json` or
`%USERPROFILE%\.config\opencode\opencode.json` depending on which exists.

## Uninstall

On Linux, run `bash uninstall.sh` from the checkout. It removes the plugin from
OpenCode and Claude Code, stops the engine, and asks before it deletes the engine data
(venv and models) or disables the Hex service. `--opencode` or `--claude` removes only
one tool and leaves the shared engine for the other. `--dry-run` shows what would
happen and `--help` lists the rest. The checkout is never deleted, and there is no
Windows uninstaller yet.

The repository folder is `~/projects/ai-talks`. Internal names
(`~/.local/share/voice-talk` on Linux, the `VOICE_TALK_*` environment variables
and the `voice_talk` Python module) keep their original names so existing
installs and configs keep working.

## Speech recognition (dictation)

- **Hex dictation is included on both Linux and Windows.** The installers install Hex (local
  Parakeet Unified English), download its model and turn on vocabulary biasing; each `/talk`
  syncs the project's terms. On Linux `setup.sh` uses Hex's Linux installer and its systemd
  service; on Windows `setup.ps1` uses Hex's official Windows installer
  (`install-windows.ps1`, per-user, no admin) and starts the Hex tray app. When voice mode
  starts, the engine also makes sure Hex is running: it starts `hex.service` on Linux or
  `hex start` on Windows in the background and waits a few seconds for its local API. If Hex
  is missing or still does not answer, it falls back to faster-whisper. Set
  `VOICE_TALK_HEX_AUTOSTART=0` to stop the engine starting Hex, `VOICE_TALK_SKIP_HEX=1` to
  skip installing it, or `VOICE_TALK_STT_BACKEND=hex|whisper` to force a backend.
- Hex itself also supports macOS (not yet wired into AI Talks); faster-whisper is the
  cross-platform fallback.

## Platform notes

| | Linux | Windows |
|---|---|---|
| Capture | PipeWire/PulseAudio (`parecord`) | Default input via `sounddevice` |
| Playback | `pw-play` | Default output via `sounddevice` |
| Echo cancellation | PipeWire `module-echo-cancel` | Not available; use headphones |
| Engine IPC | Unix socket `engine.sock` | Loopback TCP + random token in `engine.json` |
| Speech recognition (included) | **Hex dictation** (Parakeet + vocabulary biasing), faster-whisper fallback | **Hex dictation** (official installer), faster-whisper fallback |
| Data and models | `~/.local/share/voice-talk` | `%LOCALAPPDATA%\ai-talks` |

Linux is the tested platform. Windows support (including Hex and the audio/IPC
paths) is implemented and covered by unit tests, but has not yet been smoke-tested
on Windows hardware. macOS is not supported yet (its audio needs a separate
CoreAudio path).

## Claude Code

AI Talks is a Claude Code **plugin** (`claude/`) for the terminal and the VS Code
extension (Claude Code v2.1.299 or later, which loads the voice button mod):

- a **mod** (`hooks/register.js`) draws a **voice button in the band above the
  prompt** (`AI Talks: voice off/on`); clicking it toggles voice mode;
- the mod registers **`/talk`** with the same options as OpenCode:
  `/talk on`, `/talk off`, `/talk stream`, `/talk full`, `/talk toggle`,
  `/talk status`;
- a background bridge (`bridge.mjs`) listens through the shared AI Talks engine
  while voice mode is on and injects each transcript into the session as the
  user's spoken prompt (`asUser`);
- in `stream` mode the mod passes the reply to the bridge **while it is written**
  (`turn.step`, over 127.0.0.1 with a per-run token) and the engine speaks it phrase by
  phrase, starting with a short first phrase when nothing is playing;
- if the mod did not stream a turn, a **PreToolUse hook** (`hook-narrate.mjs`) speaks
  what the assistant wrote before each tool call, and the Stop hook the final reply;
- a **UserPromptSubmit hook** (`hook-prompt.mjs`) tells the assistant it is being
  read aloud, and in `stream` mode to say one short sentence before each tool call;
- a **Stop hook** (`hook-stop.mjs`) speaks the assistant's final reply; no hook
  waits for the speech to end;
- the voice state is shared through `claude-voice.json`
  (`~/.local/share/voice-talk/` on Linux, `%LOCALAPPDATA%\ai-talks\` on
  Windows).

Install it with `node ~/projects/ai-talks/claude/install-claude.mjs` (the main
installers run it when `claude` is on PATH). It replaces any older standalone
`/talk` skill, Stop hook or MCP server entry with the plugin and installs it at
`~/.claude/skills/ai-talks` (enabled as `ai-talks@skills-dir`, which Claude
Code loads in both the terminal and the VS Code extension). Restart Claude Code
after installing; the button appears above the prompt, and `/talk on` starts
listening. You can also try it for one session without installing with
`claude --plugin-dir ~/projects/ai-talks/claude`.

Talking interrupts Claude: as soon as the engine is sure it hears speech, the voice
stops and the mod ends the running turn (`$.turn.abort`); your words become the next
prompt. A command that was already running moves to the background. If it was only
noise (`no_speech`), the mod asks Claude to continue where it stopped.

Claude Code limitation: `/talk full` speaks only the final reply. The engine, Python models and Hex
setup are the same as for OpenCode.

## Layout

```
ai-talks/
  engine/                  Python voice engine
    voice_talk/
      daemon.py            local-IPC daemon and session state
      listener.py          VAD, capture, barge-in, transcription
      playback.py          Streaming sentence queue, synthesis, playback
      speech.py            Markdown cleanup and sentence splitting
      tts.py               Kokoro wrapper
      stt.py               Hex local API client, faster-whisper fallback, vocabulary sync
      audio.py             PipeWire/PulseAudio (Linux) and sounddevice (Windows) audio
      config.py            paths and env settings
    tests/                 plain unittest suite
    requirements.txt
  opencode/                OpenCode V2 plugin
    src/index.ts           /talk command and session event handling
    src/engine.ts          daemon spawn/connect JSON-lines client
    src/command.ts         /talk argument parser
    test/                  node:test suite
  claude/                  Claude Code plugin (terminal and VS Code)
    .claude-plugin/plugin.json  plugin manifest
    hooks/hooks.json       hooks and mod module
    hooks/register.js      mod: voice button, /talk, transcripts, live speech
    bridge.mjs             transcripts from the engine, live text to it
    hook-narrate.mjs       PreToolUse hook (speaks the text before a tool call)
    hook-prompt.mjs        UserPromptSubmit hook (voice instructions)
    hook-stop.mjs          Stop hook (speaks the final assistant reply)
    speak.mjs              hands text to the engine without waiting
    control.mjs            /talk control (voice state on/off/stream/full/status)
    ipc.mjs                daemon client shared by the bridge, hook and control
    state.mjs              shared voice state file
    transcript.mjs         reads assistant texts from the transcript
    skills/talk/SKILL.md   /ai-talks:talk skill
    install-claude.mjs     installs the plugin and removes the older setup
    test/                  node:test suite
  install.sh               one-command installer for Linux
  install.ps1              one-command installer for Windows
  scripts/setup.sh         Linux venv, models and Hex setup
  scripts/setup.ps1        Windows venv and model setup
```

## Running tests manually

```bash
cd ~/projects/ai-talks/engine
PYTHONPATH=. ~/.local/share/voice-talk/venv/bin/python -m unittest discover -s tests

cd ~/projects/ai-talks/opencode
pnpm exec tsc --noEmit
node --test test/*.test.ts

cd ~/projects/ai-talks/claude
node --test test/*.test.mjs
```

On Windows the engine tests use
`%LOCALAPPDATA%\ai-talks\venv\Scripts\python.exe`.

## Configuration

Environment variables are read by the daemon (prefix `VOICE_TALK_`):

| Variable | Default | Purpose |
|---|---|---|
| `VOICE_TALK_VOICE` | `af_heart` | Kokoro voice |
| `VOICE_TALK_SPEED` | `1.0` | Kokoro speaking rate |
| `VOICE_TALK_STT_BACKEND` | `auto` | `auto` (Hex then Whisper fallback), `hex`, or `whisper` |
| `VOICE_TALK_HEX_MODEL` | `parakeet_unified_en` | Hex transcription model id |
| `VOICE_TALK_HEX_LANGUAGE` | `en` | Hex language query |
| `VOICE_TALK_HEX_VOCABULARY` | on | set `0` to skip syncing project terms into Hex's vocabulary |
| `VOICE_TALK_HEX_AUTOSTART` | on | set `0` to stop the engine starting Hex in the background when voice mode starts |
| `VOICE_TALK_HEX_DATA_DIR` | OS default for Hex | where Hex stores `local-api.json` |
| `VOICE_TALK_HEX_BIN` | `hex` | Hex CLI used for vocabulary sync |
| `VOICE_TALK_SILERO_MODEL` | `~/.local/share/voice-talk/models/silero_vad.onnx` (Linux), `%LOCALAPPDATA%\ai-talks\models\silero_vad.onnx` (Windows) | Silero VAD model used to ignore non-voice sounds |
| `VOICE_TALK_SPEECH_THRESHOLD` | `0.35` | Silero speech probability threshold |
| `VOICE_TALK_SPEECH_CONFIRM_MS` | `192` | speech audio needed before barge-in or transcription |
| `VOICE_TALK_SPEECH_MIN_RUN_MS` | `128` | unbroken speech frame or the utterance is treated as noise |
| `VOICE_TALK_WHISPER_MODEL` | `small.en` | faster-whisper fallback model (`base.en` is faster, less accurate) |
| `VOICE_TALK_VAD_MIN` | `100` | minimum RMS threshold for speech |
| `VOICE_TALK_VAD_NOISE_FACTOR` | `3.0` | noise-floor multiplier |
| `VOICE_TALK_END_SILENCE_MS` | `1500` | silence before an utterance ends (1.5 seconds) |
| `VOICE_TALK_BARGE_IN_FRAMES` | `3` | 100 ms speech frames needed to interrupt playback |
| `VOICE_TALK_BARGE_IN_GUARD_MS` | `800` | ignore audio right after TTS playback starts (echo-canceller settling) |
| `VOICE_TALK_IDLE_EXIT_SECONDS` | `15` | idle exit with voice mode off (`0` disables) |
| `VOICE_TALK_CONFIRM` | on | set `0` in the OpenCode process env to skip spoken on/off confirmations |
| `VOICE_TALK_DEBUG` | unset | set `1` in the OpenCode process env to log playback events |
| `VOICE_TALK_HOME` | `~/projects/ai-talks` | repo location used by the plugin |
| `VOICE_TALK_PYTHON` | `~/.local/share/voice-talk/venv/bin/python` (Linux), `%LOCALAPPDATA%\ai-talks\venv\Scripts\python.exe` (Windows) | engine interpreter |
| `VOICE_TALK_DATA_DIR` | `~/.local/share/voice-talk` (Linux), `%LOCALAPPDATA%\ai-talks` (Windows) | data, model and log directory |
| `VOICE_TALK_RUNTIME_DIR` | `$XDG_RUNTIME_DIR/voice-talk` (Linux), `%LOCALAPPDATA%\ai-talks\run` (Windows) | runtime directory holding the socket or state file |
| `VOICE_TALK_SOCKET` | `$XDG_RUNTIME_DIR/voice-talk/engine.sock` | daemon Unix socket path (Linux) |
| `VOICE_TALK_STATE` | `%LOCALAPPDATA%\ai-talks\run\engine.json` | daemon loopback port and token file (Windows) |
| `VOICE_TALK_KOKORO_MODEL` | `~/.local/share/voice-talk/models/kokoro-v1.0.onnx` (Linux), `%LOCALAPPDATA%\ai-talks\models\kokoro-v1.0.onnx` (Windows) | Kokoro model file |
| `VOICE_TALK_KOKORO_VOICES` | `~/.local/share/voice-talk/models/voices-v1.0.bin` (Linux), `%LOCALAPPDATA%\ai-talks\models\voices-v1.0.bin` (Windows) | Kokoro voices file |
| `VOICE_TALK_MIN_SPEECH_MS` | `350` | speech needed before an utterance is kept |
| `VOICE_TALK_MAX_UTTERANCE_MS` | `60000` | longest utterance before a forced end |
| `VOICE_TALK_BRIDGE` | on | set `0` in the OpenCode process env to skip the short acknowledgement of a transcript |

Logs:

- Linux: `~/.local/share/voice-talk/logs/engine.log`, `~/.local/share/voice-talk/logs/opencode-plugin.log`
- Windows: `%LOCALAPPDATA%\ai-talks\logs\engine.log`, `%LOCALAPPDATA%\ai-talks\logs\opencode-plugin.log`

The daemon listens on `$XDG_RUNTIME_DIR/voice-talk/engine.sock` on Linux, and on a
loopback TCP port recorded (with its random token) in
`%LOCALAPPDATA%\ai-talks\run\engine.json` on Windows.

## How it works

The OpenCode plugin registers the `talk` command and subscribes to session
events. `session.text.delta` / `session.text.ended` feed assistant prose to the
engine for streaming mode; in full mode the plugin collects the final step of a
turn and sends it to `say` once execution succeeds. The engine owns all audio:
the mic listener watches the capture device, sends `transcript` events over the
local IPC connection, and the plugin calls `ctx.session.prompt` with the
transcript. When the listener detects speech while playback is active it cancels
the TTS queue and emits `barge_in`; the plugin calls `ctx.session.interrupt` and
then submits the transcript.

On Linux both capture and playback use PipeWire/PulseAudio command-line tools
(`parecord`, `pw-play`, `pactl`). On Windows they use `sounddevice` on the
default input and output devices. On Windows the engine's IPC is TCP on
`127.0.0.1` with a per-run random token, since Unix sockets and `/tmp` paths are
not reliable there.

## V1 limitations

- English only. On Linux speech recognition uses the local Hex service (Parakeet
  Unified English, with the project vocabulary biased) when available; on Windows
  and as the fallback it uses faster-whisper `small.en`
  (`VOICE_TALK_WHISPER_MODEL=base.en` trades accuracy for speed).
- Windows has no built-in echo cancellation; use headphones if the assistant's
  voice triggers the microphone. Voice mode starts the Hex tray app if it is not
  running and falls back to faster-whisper if Hex cannot answer.
- macOS is not supported yet (Hex itself supports macOS, but AI Talks' audio and
  plugin are not wired for it yet).
- Permission prompts and form questions are not spoken or answered by voice yet.
- One active voice session at a time; starting `/talk` in another session moves
  the mic there.
- Claude Code support is a plugin for the terminal and VS Code (v2.1.299+): final
  replies are spoken at turn end; `/talk stream` and `/talk full` both speak the
  final reply, there is no mid-turn narration and voice cannot interrupt a running
  turn.
