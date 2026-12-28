<p align="center">
  <img src="assets/banner.svg" alt="AI Talks: stop typing, start talking with your AI" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/OpenCode-V2-7fd6ff?style=flat-square&labelColor=071122" alt="OpenCode V2">
  <img src="https://img.shields.io/badge/Claude_Code-2.1.299%2B-7fd6ff?style=flat-square&labelColor=071122" alt="Claude Code 2.1.299 or later">
  <img src="https://img.shields.io/badge/Linux-tested-7fd6ff?style=flat-square&labelColor=071122" alt="Linux: tested">
  <img src="https://img.shields.io/badge/Windows-not_yet_tested_on_hardware-9fb4c7?style=flat-square&labelColor=071122" alt="Windows: not yet tested on hardware">
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#uninstall">Uninstall</a> ·
  <a href="#commands">Commands</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#claude-code">Claude Code</a> ·
  <a href="#configuration">Configuration</a>
</p>

AI Talks gives **OpenCode** and **Claude Code** a voice. Speak your prompt, hear the reply
while it is being written, and cut in whenever you like. Speech recognition and the voice
both run on your own machine.

## Install

**Linux** needs Node.js 18 or newer with `npm`, Python 3.10 or newer with `venv`, `curl`, and the PipeWire
and PulseAudio tools (`pw-play`, `pactl`, `parecord`):

```bash
curl -fsSL https://github.com/eydamson-dev/ai-talks/releases/latest/download/install.sh | bash
```

**Windows** needs Node.js 18 or newer, Python 3.10 or newer, and the Microsoft Visual C++ runtime:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://github.com/eydamson-dev/ai-talks/releases/latest/download/install.ps1 -UseBasicParsing | iex"
```

If something is missing, the installer stops before it downloads anything and shows the command that adds
it. It ends by checking that the voice works on your computer.

Restart OpenCode or Claude Code, type `/talk`, and start speaking. Voice is off until you type
that or click the voice button.

**What gets installed**

| | What it does | Download |
|---|---|---|
| [**Hex**](https://anoma.ly/hex) | Turns your speech into text, on your computer | about 730 MB for its speech model |
| **Kokoro** | The voice that reads replies aloud | about 350 MB |
| **AI Talks** | The voice engine and the plugins for OpenCode and Claude Code | small, plus its Python packages |

Hex is a separate app. Quit it whenever you like; voice mode uses faster-whisper while Hex is not
running. If you already have it, the installer uses yours. To install without it, set
`AI_TALKS_SKIP_HEX=1` first and AI Talks uses faster-whisper instead.

**To update**, run the same command again. It gets the latest release and keeps your settings and voice models.

<details>
<summary><b>Install options and details</b></summary>

The installer downloads the latest [release](https://github.com/eydamson-dev/ai-talks/releases), installs the engine, voice models and Hex
(when available), and enables the OpenCode plugin. You don't need git or a copy of this project.

The installers also set up Claude Code when the `claude` command is on PATH. To do it by hand,
run `node claude/install-claude.mjs` in the [program folder](#where-things-live).

To change what the installer does, set these in the same terminal first, with `export NAME=value` on
Linux or `$env:NAME = "value"` on Windows:

| Variable | Purpose |
|---|---|
| `AI_TALKS_HOME` | Install into a different folder |
| `AI_TALKS_ARCHIVE_URL` | Install from a different source archive (`.tar.gz` on Linux, `.zip` on Windows) |
| `OPENCODE_CONFIG` | Edit a different OpenCode config file |
| `AI_TALKS_SKIP_HEX=1` | Skip Hex and use faster-whisper |

If your OpenCode config is generated from dotfiles, add the `opencode` folder inside the program
folder to the plugins list there too, or the next render removes it.

</details>

## Uninstall

**Linux:**

```bash
curl -fsSL https://github.com/eydamson-dev/ai-talks/releases/latest/download/uninstall.sh | bash
```

This removes AI Talks from both OpenCode and Claude Code, stops the voice engine and deletes the
program folder. It asks before it deletes the voice models or turns off Hex.

To use an option, add it at the end like this: `| bash -s -- --dry-run`

| Option | What it does |
|---|---|
| `--opencode` | Remove it from OpenCode only |
| `--claude` | Remove it from Claude Code only |
| `--dry-run` | Show what would happen, change nothing |
| `--help` | List every option |

**Windows:**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://github.com/eydamson-dev/ai-talks/releases/latest/download/uninstall.ps1 -UseBasicParsing | iex"
```

It does the same as the Linux one. To use an option, run it like this:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create((irm https://github.com/eydamson-dev/ai-talks/releases/latest/download/uninstall.ps1 -UseBasicParsing))) -DryRun"
```

The options are `-OpenCode`, `-Claude`, `-DryRun` and `-Help`, plus the ones `-Help` lists.

Hex itself and its speech model stay installed on both systems. The uninstaller shows how to remove them.

## What you get

| | |
|---|---|
| 🎙️ **Hands-free** | Just talk. It notices when you start and stop, and sends your words as a prompt. |
| ⚡ **Replies as they stream** | You hear the first phrase while the rest is still being written. |
| ✋ **Cut in any time** | Start talking and the voice stops. Your words become the next prompt. |
| 🧭 **Spoken progress** | A short sentence before each step, so you know what the agent is doing. |
| 🔇 **Ignores noise** | Typing, clicks and rumble are filtered out by a local speech detector. |
| 🔊 **Works with speakers** | Echo cancellation on Linux. Use headphones on Windows. |

<details>
<summary><b>Feature details</b></summary>

- Hands-free capture: VAD detects when you start and stop talking and the local
  speech recognizer transcribes; the plugin injects the result as a normal user
  prompt. Hex (local Parakeet Unified English) is preferred and the project's
  terms are synced into its vocabulary at `/talk`; when Hex is unavailable, it
  falls back to faster-whisper.
- Streaming sentences: clauses and short sentences are synthesized and played
  while the reply is still being generated (first clause around 16 words, or at
  the first comma after a few words); Markdown is stripped and fenced code
  blocks are skipped.
- Spoken progress: while voice mode is in `stream` mode the assistant is
  instructed to narrate in the first person present tense (“I'm checking the
  tests”, “I think the config is stale”) before each tool call; the plugin also
  speaks a short fallback phrase from tool events (for example “I'm checking the
  page.”) if the assistant does not narrate first. Your reasoning is narrated
  too: actions (“I'm checking the tests.”), findings (“I found the mismatch.”)
  and hypotheses (“It looks like the config is stale.”) are summarized as short
  spoken thoughts while the agent works. Near-duplicate updates are skipped,
  related short thoughts are merged into one sentence, and repeated sentence
  starts are varied across recent updates (“I also think…”, “It might be
  that…” instead of repeating “Maybe…”).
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

</details>

## Commands

| Command | What it does |
|---|---|
| `/talk` | Turn voice mode on or off |
| `/talk on` · `/talk off` | Turn it on or off directly |
| `/talk stream` | Speak the reply while it is written |
| `/talk full` | Speak only the final reply |

You can also click the voice button: in the composer footer in OpenCode Desktop, or above the
prompt in Claude Code. Voice is off whenever you start, so the microphone only opens when you ask for
it, and replies are spoken as they stream unless you choose `full`.

## How it works

<p align="center">
  <img src="assets/flow.svg" alt="Your voice goes through a speech check and speech to text to your coding agent; its reply goes through text to speech to your speakers. Talking stops the voice." width="100%">
</p>

One local engine handles all the audio, and both tools share it.

<details>
<summary><b>Under the hood</b></summary>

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

</details>

<details>
<summary><b>Speech recognition (dictation)</b></summary>

- **Hex dictation is included on both Linux and Windows.** The installers install Hex (local
  Parakeet Unified English), download its model and turn on vocabulary biasing; each `/talk`
  syncs the project's terms. On Linux `setup.sh` uses Hex's Linux installer and its systemd
  service; on Windows `setup.ps1` uses Hex's official Windows installer
  (`install-windows.ps1`, per-user, no admin) and starts the Hex tray app. Hex is not set to
  start at login, and quitting it sticks: voice mode only uses Hex while it is running and
  falls back to faster-whisper otherwise. Set `AI_TALKS_HEX_AUTOSTART=1` if you want voice
  mode to start Hex for you, `AI_TALKS_SKIP_HEX=1` to skip installing it, or
  `AI_TALKS_STT_BACKEND=hex|whisper` to force a backend.
- Hex itself also supports macOS (not yet wired into AI Talks); faster-whisper is the
  cross-platform fallback.

</details>

## Platform notes

| | Linux | Windows |
|---|---|---|
| Capture | PipeWire/PulseAudio (`parecord`) | Default input via `sounddevice` |
| Playback | `pw-play` | Default output via `sounddevice` |
| Echo cancellation | PipeWire `module-echo-cancel` | Not available; use headphones |
| Engine IPC | Unix socket `engine.sock` | Loopback TCP + random token in `engine.json` |
| Speech recognition (included) | **Hex dictation** (Parakeet + vocabulary biasing), faster-whisper fallback | **Hex dictation** (official installer), faster-whisper fallback |

Linux is the tested platform. Windows support (including Hex and the audio/IPC
paths) is implemented and covered by unit tests, but has not yet been smoke-tested
on Windows hardware. macOS is not supported yet (its audio needs a separate
CoreAudio path).

## Where things live

| | Linux | Windows |
|---|---|---|
| Program folder | `~/.local/share/ai-talks/app` | `%LOCALAPPDATA%\ai-talks\app` |
| Data folder (models, logs) | `~/.local/share/ai-talks` | `%LOCALAPPDATA%\ai-talks` |
| Runtime folder | `$XDG_RUNTIME_DIR/ai-talks` | `%LOCALAPPDATA%\ai-talks\run` |
| Claude Code plugin | `~/.claude/skills/ai-talks` | `%USERPROFILE%\.claude\skills\ai-talks` |
| OpenCode config | `~/.config/opencode/opencode.json` | `%APPDATA%\opencode\opencode.json` or `%USERPROFILE%\.config\opencode\opencode.json` |

These are the defaults. To use a different program folder, set `AI_TALKS_HOME` before installing.

## Claude Code

Works in the terminal and the VS Code extension. The installers set it up when `claude` is on
your PATH; to do it by hand, run `node claude/install-claude.mjs` in the program
folder and restart Claude Code.

<details>
<summary><b>How the Claude Code plugin works</b></summary>

AI Talks is a Claude Code **plugin** (`claude/`) for the terminal and the VS Code
extension (Claude Code v2.1.299 or later, which loads the voice button mod):

- a **mod** (`hooks/register.js`) draws a **voice button in the band above the
  prompt** (`AI Talks: voice off/on`); clicking it toggles voice mode;
- the mod registers **`/talk`** with the same options as OpenCode, plus
  `/talk toggle` and `/talk status`;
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
- voice is on or off for each running Claude Code by itself and always starts off
  (`claude-sessions/` in the data folder); the speaking mode is remembered in `claude-voice.json`.

The installer replaces any older standalone `/talk` skill, Stop hook or MCP server entry with
the plugin, enabled as `ai-talks@skills-dir`. To try it for one session without installing, run
`claude --plugin-dir claude` in the program folder.

Talking interrupts Claude: as soon as the engine is sure it hears speech, the voice
stops and the mod ends the running turn (`$.turn.abort`); your words become the next
prompt. A command that was already running moves to the background. If it was only
noise (`no_speech`), the mod asks Claude to continue where it stopped.

Claude Code limitation: `/talk full` speaks only the final reply. The engine, Python models and Hex
setup are the same as for OpenCode.

</details>

## Configuration

The defaults work without any setup. To change something, put it in a settings file.

**Linux**

1. Create the file `~/.config/environment.d/ai-talks.conf`.
2. Add one setting per line. This example picks a different voice and makes it a little faster:

   ```ini
   AI_TALKS_VOICE=am_michael
   AI_TALKS_SPEED=1.1
   ```

3. Log out and back in, then turn voice mode on.

This works on desktops that start through systemd, such as current GNOME and KDE Plasma. To try a
setting once without saving it, turn voice mode off everywhere, wait 15 seconds for the engine to
stop, and start your tool from a terminal with the setting in front:

```bash
AI_TALKS_VOICE=am_michael claude
```

**Windows**

Run this in PowerShell, then close and reopen OpenCode or Claude Code:

```powershell
setx AI_TALKS_VOICE am_michael
```

OpenCode and Claude Code share one engine, so a setting applies to both. The older
`VOICE_TALK_*` names from 0.2.1 and earlier are still accepted.

<details>
<summary><b>All settings and logs</b></summary>

| Variable | Default | Purpose |
|---|---|---|
| `AI_TALKS_VOICE` | `af_heart` | Kokoro voice |
| `AI_TALKS_SPEED` | `1.0` | Kokoro speaking rate |
| `AI_TALKS_STT_BACKEND` | `auto` | `auto` (Hex then Whisper fallback), `hex`, or `whisper` |
| `AI_TALKS_HEX_MODEL` | `parakeet_unified_en` | Hex transcription model id |
| `AI_TALKS_HEX_LANGUAGE` | `en` | Hex language query |
| `AI_TALKS_HEX_VOCABULARY` | on | set `0` to skip syncing project terms into Hex's vocabulary |
| `AI_TALKS_HEX_AUTOSTART` | off | set `1` to let the engine start Hex when voice mode starts |
| `AI_TALKS_HEX_DATA_DIR` | OS default for Hex | where Hex stores `local-api.json` |
| `AI_TALKS_HEX_BIN` | `hex` | Hex CLI used for vocabulary sync |
| `AI_TALKS_SILERO_MODEL` | `models/silero_vad.onnx` in the data folder | Silero VAD model used to ignore non-voice sounds |
| `AI_TALKS_SPEECH_THRESHOLD` | `0.35` | Silero speech probability threshold |
| `AI_TALKS_SPEECH_CONFIRM_MS` | `192` | speech audio needed before barge-in or transcription |
| `AI_TALKS_SPEECH_MIN_RUN_MS` | `128` | unbroken speech frame or the utterance is treated as noise |
| `AI_TALKS_WHISPER_MODEL` | `small.en` | faster-whisper fallback model (`base.en` is faster, less accurate) |
| `AI_TALKS_VAD_MIN` | `100` | minimum RMS threshold for speech |
| `AI_TALKS_VAD_NOISE_FACTOR` | `3.0` | noise-floor multiplier |
| `AI_TALKS_END_SILENCE_MS` | `1500` | silence before an utterance ends (1.5 seconds) |
| `AI_TALKS_BARGE_IN_FRAMES` | `3` | 100 ms speech frames needed to interrupt playback |
| `AI_TALKS_BARGE_IN_GUARD_MS` | `400` | ignore audio right after TTS playback starts (echo-canceller settling) |
| `AI_TALKS_BARGE_IN_THRESHOLD_FACTOR` | `1.1` | extra RMS threshold multiplier while TTS plays, so echo leaks do not interrupt |
| `AI_TALKS_IDLE_EXIT_SECONDS` | `15` | idle exit with voice mode off (`0` disables) |
| `AI_TALKS_CONFIRM` | on | set `0` in the OpenCode process env to skip spoken on/off confirmations |
| `AI_TALKS_DEBUG` | unset | set `1` in the OpenCode process env to log playback events |
| `AI_TALKS_HOME` | program folder | where the plugin finds the engine |
| `AI_TALKS_PYTHON` | Python in the data folder's `venv` | engine interpreter |
| `AI_TALKS_DATA_DIR` | data folder | data, model and log directory |
| `AI_TALKS_RUNTIME_DIR` | runtime folder | directory holding the socket or state file |
| `AI_TALKS_SOCKET` | `engine.sock` in the runtime folder | engine socket (Linux only) |
| `AI_TALKS_STATE` | `engine.json` in the runtime folder | engine port and token file (Windows only) |
| `AI_TALKS_KOKORO_MODEL` | `models/kokoro-v1.0.onnx` in the data folder | Kokoro model file |
| `AI_TALKS_KOKORO_VOICES` | `models/voices-v1.0.bin` in the data folder | Kokoro voices file |
| `AI_TALKS_MIN_SPEECH_MS` | `350` | speech needed before an utterance is kept |
| `AI_TALKS_MAX_UTTERANCE_MS` | `60000` | longest utterance before a forced end |
| `AI_TALKS_BRIDGE` | on | set `0` in the OpenCode process env to skip the short acknowledgement of a transcript |

Folder names are explained in [Where things live](#where-things-live). The logs are
`engine.log`, `opencode-plugin.log` and `claude.log`, in `logs` inside the data folder.

</details>

## Limitations

- English only, with both Hex and the faster-whisper fallback
  (`AI_TALKS_WHISPER_MODEL=base.en` makes the fallback faster but less accurate).
- Windows has no built-in echo cancellation; use headphones if the assistant's
  voice triggers the microphone. Voice mode uses the Hex tray app while it is
  running and falls back to faster-whisper otherwise.
- macOS is not supported yet (Hex itself supports macOS, but AI Talks' audio and
  plugin are not wired for it yet).
- Permission prompts and form questions are not spoken or answered by voice yet.
- One active voice session at a time; starting `/talk` in another session moves
  the mic there.
- Claude Code needs v2.1.299 or later, in the terminal or VS Code.

## Development

You only need git if you want to work on the code:

```bash
git clone https://github.com/eydamson-dev/ai-talks.git
cd ai-talks
bash install.sh
```

Run from a clone, the installer uses the clone in place, and the uninstaller never deletes it. On
Windows, run `install.ps1` instead.

<details>
<summary><b>Running the tests</b></summary>

Run these in your clone.

Engine, on Linux:

```bash
cd engine
PYTHONPATH=. ~/.local/share/ai-talks/venv/bin/python -m unittest discover -s tests
```

Engine, on Windows (PowerShell):

```powershell
cd engine
$env:PYTHONPATH = "."
& "$env:LOCALAPPDATA\ai-talks\venv\Scripts\python.exe" -m unittest discover -s tests
```

Plugins, on either system:

```bash
cd opencode
pnpm exec tsc --noEmit
node --test test/*.test.ts

cd ../claude
node --test test/*.test.mjs
```

</details>

<details>
<summary><b>Making a release</b></summary>

Users only get tagged releases, never the main branch. What changed is written in
[CHANGELOG.md](CHANGELOG.md), and each version's section becomes its release notes.

1. In `CHANGELOG.md`, rename **Unreleased** to the new version and date, add an empty **Unreleased**
   above it, and update the links at the bottom.
2. Raise the version in `opencode/package.json`, `opencode/plugin.toml`, `claude/package.json` and
   `claude/.claude-plugin/plugin.json`.
3. Merge that to `main`, then run this from an up-to-date `main` with the new version:

```bash
version=v0.3.0
notes="$(bash scripts/release-notes.sh "$version")" &&
  git tag "$version" && git push origin "$version" &&
  bash scripts/package.sh "$version" &&
  gh release create "$version" dist/* --verify-tag --title "AI Talks ${version#v}" --notes "$notes"
```

It stops before tagging if the changelog has no notes for that version.

</details>
