#!/usr/bin/env bash
# One-command installer for AI Talks.
#
#   curl -fsSL https://raw.githubusercontent.com/eydamson-dev/ai-talks/main/install.sh | bash
#
# or from a checkout: bash install.sh
#
# Environment:
#   AI_TALKS_HOME       where to install the checkout (default ~/projects/ai-talks)
#   AI_TALKS_REPO_URL   repository to clone when run outside a checkout
#   OPENCODE_CONFIG     OpenCode config file to edit (default ~/.config/opencode/opencode.json)
#   VOICE_TALK_SKIP_HEX=1  skip installing Hex and use the faster-whisper fallback
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "AI Talks install.sh is for Linux. On Windows run install.ps1 (macOS is not supported yet)." >&2
  exit 1
fi

REPO_URL="${AI_TALKS_REPO_URL:-https://github.com/eydamson-dev/ai-talks.git}"
DEST="${AI_TALKS_HOME:-$HOME/projects/ai-talks}"
OPENCODE_CONFIG="${OPENCODE_CONFIG:-$HOME/.config/opencode/opencode.json}"

log() { printf '==> %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
require() { command -v "$1" >/dev/null 2>&1 || die "missing required command: $1"; }

# -- Resolve the checkout --------------------------------------------------------
script_dir=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
if [[ -n "$script_dir" && -f "$script_dir/engine/voice_talk/__main__.py" ]]; then
  ROOT="$script_dir"
elif [[ -f "$DEST/engine/voice_talk/__main__.py" ]]; then
  ROOT="$DEST"
else
  require git
  log "cloning AI Talks into $DEST"
  mkdir -p "$(dirname "$DEST")"
  git clone "$REPO_URL" "$DEST"
  ROOT="$DEST"
fi

require python3
require curl
require pnpm

# -- Engine, models and optional Hex --------------------------------------------
log "installing the AI Talks engine (Python venv, models, Hex if available)"
bash "$ROOT/scripts/setup.sh"

# -- OpenCode plugin dependencies -----------------------------------------------
log "installing the OpenCode plugin dependencies"
(cd "$ROOT/opencode" && pnpm install)

# -- Enable the plugin in OpenCode ----------------------------------------------
log "enabling the plugin in $OPENCODE_CONFIG"
python3 - "$OPENCODE_CONFIG" "$ROOT/opencode" <<'PY'
import json
import pathlib
import sys

config_path = pathlib.Path(sys.argv[1]).expanduser()
plugin_path = str(pathlib.Path(sys.argv[2]).expanduser().resolve())
config_path.parent.mkdir(parents=True, exist_ok=True)

data = {}
if config_path.exists() and config_path.read_text().strip():
    try:
        data = json.loads(config_path.read_text())
    except json.JSONDecodeError as exc:
        raise SystemExit(
            f"error: {config_path} is not valid JSON ({exc}); add \"{plugin_path}\" to its plugins list by hand"
        )
if not isinstance(data, dict):
    raise SystemExit(f"error: {config_path} must contain a JSON object")
plugins = data.setdefault("plugins", [])
if not isinstance(plugins, list):
    raise SystemExit(f"error: plugins in {config_path} is not a list")

if plugin_path not in plugins:
    plugins.append(plugin_path)
    config_path.write_text(json.dumps(data, indent=2) + "\n")
    print(f"added {plugin_path} to {config_path}")
else:
    print(f"{plugin_path} is already enabled")
PY

# -- Claude Code support --------------------------------------------------------
if [[ -d "$ROOT/claude" ]]; then
  log "installing Claude Code support"
  if command -v claude >/dev/null 2>&1; then
    node "$ROOT/claude/install-claude.mjs" || log "warning: Claude Code setup failed; run node $ROOT/claude/install-claude.mjs by hand"
  else
    log "Claude Code not on PATH; after installing it run: node $ROOT/claude/install-claude.mjs"
  fi
fi

# -- Audio tools ----------------------------------------------------------------
for cmd in parecord pw-play pactl; do
  command -v "$cmd" >/dev/null 2>&1 || log "warning: $cmd not found; audio capture/playback needs PipeWire or PulseAudio tools"
done

log "AI Talks is installed. Restart OpenCode, then type /talk in a session."
