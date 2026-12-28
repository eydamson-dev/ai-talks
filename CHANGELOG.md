# Changelog

What changed for people who use AI Talks, newest first. Each version's section is also its
[release notes](https://github.com/eydamson-dev/ai-talks/releases).

Write new lines under **Unreleased**, grouped as Added, Changed, Fixed or Removed.
Keep each entry on one line, because GitHub shows line breaks in release notes as they are.

## [Unreleased]

### Fixed

- Quitting Hex now sticks: AI Talks no longer starts it at login or restarts it when voice mode starts. Voice mode uses faster-whisper until you start Hex again.

## [0.2.3] - 2026-12-22

### Added

- An uninstaller for Windows, `uninstall.ps1`, with the same options and care as the Linux one.

### Fixed

- The installers check what your computer is missing before they download anything, and show the command that adds it. On a fresh Windows the install used to succeed although the voice could never start.
- `pnpm` is no longer something you have to install yourself.
- Installing again after a failed run now works, instead of failing on a half made Python environment.
- Hex now installs on Ubuntu.
- Installing with Python 3.10 or 3.11 works.
- The Windows install is many times faster.
- A download that was cut off is no longer kept as a voice model.
- A Claude Code settings file that cannot be read is left alone instead of being replaced.

## [0.2.2] - 2026-12-20

### Added

- OpenCode in the terminal has a voice button above the prompt, also on a new session.
- OpenCode speaks short thoughts while it works: what it is checking, what it found and what it suspects.

### Changed

- Spoken updates repeat themselves less: similar ones are skipped, related ones are joined, and sentences start in different ways.
- Settings are now named `AI_TALKS_*`. The earlier `VOICE_TALK_*` names still work.

### Fixed

- Replies are no longer spoken twice when OpenCode has the plugin loaded more than once.
- You can cut in at any time while the assistant keeps talking.
- `/talk full` in OpenCode speaks only the final reply, without progress updates.
- The voice button no longer shows "on" when listening could not start, and turns off if the engine stops.
- Interrupting Claude Code no longer silences its later replies.
- The uninstaller removes an old copy of the program and leaves no empty entries in Claude Code's settings.

## [0.2.1] - 2026-12-19

### Changed

- Claude Code starts with voice off in every window. Click the voice button or type `/talk` to turn it on.
- Each Claude Code window has its own on and off.
- Claude Code speaks while it writes by default, like OpenCode. Type `/talk full` to hear only the final reply.

## [0.2.0] - 2026-12-19

First release: hands-free voice conversation for OpenCode and Claude Code.

### Added

- Speak your prompt, hear the reply while it is written, and cut in by talking.
- Speech recognition with Hex, or faster-whisper when Hex is not available, and the Kokoro voice. All of it runs on your computer.
- Installers for Linux and Windows (Windows is not yet tested on real hardware), and an uninstaller for Linux.

[Unreleased]: https://github.com/eydamson-dev/ai-talks/compare/v0.2.3...HEAD
[0.2.3]: https://github.com/eydamson-dev/ai-talks/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/eydamson-dev/ai-talks/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/eydamson-dev/ai-talks/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/eydamson-dev/ai-talks/releases/tag/v0.2.0
