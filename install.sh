#!/usr/bin/env bash
# One-command installer and updater for AI Talks. Run it again to update.
#
#   curl -fsSL https://github.com/eydamson-dev/ai-talks/releases/latest/download/install.sh | bash
#
# It downloads the latest release (no git) into ~/.local/share/ai-talks/app.
# From a git checkout, "bash install.sh" uses that checkout instead.
#
# Environment:
#   AI_TALKS_HOME         where to install (default ~/.local/share/ai-talks/app)
#   AI_TALKS_ARCHIVE_URL  .tar.gz of the source to install (default: the latest release)
#   OPENCODE_CONFIG       OpenCode config file to edit (default ~/.config/opencode/opencode.json)
#   AI_TALKS_SKIP_HEX=1 skip installing Hex and use the faster-whisper fallback
set -euo pipefail

log() { printf '==> %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# Everything missing is found before anything is downloaded, and named in one command.
preflight() {
  local missing=() apt=() dnf=() pacman=() command=""
  need() { missing+=("$1"); apt+=($2); dnf+=($3); pacman+=($4); }
  if ! have python3; then
    need python3 "python3 python3-venv" python3 python
  elif ! python3 -c 'import sys; sys.exit(sys.version_info < (3, 10))'; then
    die "Python 3.10 or newer is needed (found $(python3 -V 2>&1))"
  elif ! python3 -c 'import ensurepip, venv' >/dev/null 2>&1; then
    need "the Python venv module" python3-venv python3 python
  fi
  have curl || need curl curl curl curl
  have tar || need tar tar tar tar
  if ! have node; then
    need "Node.js 18 or newer" nodejs nodejs nodejs
  elif ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 18 ? 0 : 1)' 2>/dev/null; then
    die "Node.js 18 or newer is needed (found $(node -v 2>&1 | head -n 1)): https://nodejs.org"
  fi
  # pnpm itself is not needed: npm can run it without installing anything.
  have pnpm || have npm || need npm npm nodejs-npm npm
  have pactl || need pactl pulseaudio-utils pulseaudio-utils libpulse
  have parecord || need parecord pulseaudio-utils pulseaudio-utils libpulse
  have pw-play || need pw-play pipewire-bin pipewire-utils pipewire
  [[ ${#missing[@]} -eq 0 ]] && return 0

  packages() { printf '%s\n' "$@" | awk '!seen[$0]++' | paste -sd ' ' -; }
  if have apt-get; then command="sudo apt-get update && sudo apt-get install -y $(packages "${apt[@]}")"
  elif have dnf; then command="sudo dnf install -y $(packages "${dnf[@]}")"
  elif have pacman; then command="sudo pacman -S --needed $(packages "${pacman[@]}")"
  fi
  local list
  list="$(printf ', %s' "${missing[@]}")"
  die "this computer is missing: ${list:2}. Nothing was installed.
${command:+Run this, then run the installer again:

  $command}"
}

# Everything runs from main, so bash has read the whole script before it starts. That keeps a
# cut-off download from running halfway and lets an update replace this file.
main() {
[[ "$(uname -s)" == "Linux" ]] || die "install.sh is for Linux. On Windows run install.ps1 (macOS is not supported yet)."

ARCHIVE_URL="${AI_TALKS_ARCHIVE_URL:-https://github.com/eydamson-dev/ai-talks/releases/latest/download/ai-talks.tar.gz}"
DEST="${AI_TALKS_HOME:-${VOICE_TALK_HOME:-$HOME/.local/share/ai-talks/app}}"
OPENCODE_CONFIG="${OPENCODE_CONFIG:-$HOME/.config/opencode/opencode.json}"
MARKER=".ai-talks-install"

preflight
# Claude Code's installer puts it here without adding the folder to PATH (Ubuntu adds it at the next login).
if ! have claude && [[ -x "$HOME/.local/bin/claude" ]]; then PATH="$HOME/.local/bin:$PATH"; fi

# -- Find or download the program -------------------------------------------------
script_dir=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
STAGE=""
if [[ -n "$script_dir" && -f "$script_dir/engine/ai_talks/__main__.py" && ! -f "$script_dir/$MARKER" ]]; then
  ROOT="$script_dir"
  log "using the checkout in $ROOT"
elif [[ -e "$DEST/.git" ]]; then
  ROOT="$DEST"
  log "using the git checkout in $ROOT (update it with git pull)"
else
  if [[ -n "$script_dir" && -f "$script_dir/$MARKER" ]]; then DEST="$script_dir"; fi
  if [[ -d "$DEST" && ! -f "$DEST/$MARKER" && -n "$(ls -A "$DEST")" ]]; then
    die "$DEST exists and is not an AI Talks install; move it away or set AI_TALKS_HOME"
  fi
  # Prepare the new version next to the old one, so a failed update leaves the old one working.
  mkdir -p "$(dirname "$DEST")"
  STAGE="$(mktemp -d "$DEST.new.XXXXXX")"
  trap 'rm -rf "$STAGE"' EXIT
  log "downloading AI Talks"
  mkdir "$STAGE/src" "$STAGE/app"
  curl -fsSL --retry 3 -o "$STAGE/src.tar.gz" "$ARCHIVE_URL" || die "could not download $ARCHIVE_URL"
  tar -xzf "$STAGE/src.tar.gz" -C "$STAGE/src" --strip-components=1
  [[ -f "$STAGE/src/engine/ai_talks/__main__.py" ]] || die "the download does not contain AI Talks"
  for part in engine opencode claude scripts install.sh uninstall.sh; do
    mv "$STAGE/src/$part" "$STAGE/app/"
  done
  rm -rf "$STAGE/app/engine/tests" "$STAGE/app/opencode/test" "$STAGE/app/claude/test"
  echo "Created by install.sh. uninstall.sh deletes this folder." >"$STAGE/app/$MARKER"
  ROOT="$STAGE/app"
fi

# -- Engine, models and optional Hex --------------------------------------------
log "installing the AI Talks engine (Python venv, models, Hex if available)"
bash "$ROOT/scripts/setup.sh"

# -- OpenCode plugin dependencies -----------------------------------------------
log "installing the OpenCode plugin dependencies"
run_pnpm() {
  if have pnpm; then pnpm "$@"; else npm exec --yes --package=pnpm@10 -- pnpm "$@"; fi
}
if [[ -n "$STAGE" ]]; then
  (cd "$ROOT/opencode" && run_pnpm install --prod --frozen-lockfile)
  if [[ -d "$DEST" ]]; then mv "$DEST" "$STAGE/old"; fi
  mv "$ROOT" "$DEST"
  ROOT="$DEST"
  log "installed AI Talks in $ROOT"
else
  (cd "$ROOT/opencode" && run_pnpm install)
fi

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


def other_copy(entry):
    return isinstance(entry, str) and entry != plugin_path and entry.rstrip("/").endswith(("/ai-talks/opencode", "/ai-talks/app/opencode"))


# Loading two copies would answer every /talk twice.
kept = [entry for entry in plugins if not other_copy(entry)]
if plugin_path not in kept or kept != plugins:
    if plugin_path not in kept:
        kept.append(plugin_path)
    data["plugins"] = kept
    config_path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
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

log "AI Talks is installed. Restart OpenCode or Claude Code, then type /talk in a session."
log "To update later, run the same install command again."
}

main "$@"
exit
