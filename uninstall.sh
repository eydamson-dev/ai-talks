#!/usr/bin/env bash
# Uninstaller for AI Talks (Linux): reverses install.sh. Run with --help for the options.
set -euo pipefail

usage() {
cat <<'HELP'
Uninstaller for AI Talks (Linux), for OpenCode and Claude Code.

  curl -fsSL https://github.com/eydamson-dev/ai-talks/releases/latest/download/uninstall.sh | bash
  curl -fsSL https://github.com/eydamson-dev/ai-talks/releases/latest/download/uninstall.sh | bash -s -- [options]
  bash uninstall.sh [options]

Options:
  --opencode      remove only the OpenCode plugin
  --claude        remove only the Claude Code plugin
  --all           remove both (default)
  --purge-data    delete engine data (venv, models, logs) without asking
  --keep-data     keep engine data without asking
  --remove-hex    stop and disable the Hex service without asking
  --keep-hex      leave Hex alone without asking
  -n, --dry-run   show what would happen; change nothing and ask nothing
  -y, --yes       answer yes to every question that would be asked
  -h, --help      show this help

The program folder, the engine, its data and Hex are shared by both tools. While one
of them still has the plugin they are left alone, unless --purge-data (data) or
--remove-hex (Hex) is given.

Environment (same meaning as in install.sh and the engine):
  AI_TALKS_HOME, OPENCODE_CONFIG, CLAUDE_CONFIG_DIR, AI_TALKS_DATA_DIR,
  AI_TALKS_RUNTIME_DIR, AI_TALKS_PYTHON

Only a program folder made by install.sh is deleted, never a git checkout. A config
file is copied to "<file>.bak-ai-talks-uninstall-<time>" before it is edited.
HELP
}
log() { printf '==> %s\n' "$*" >&2; }
note() { printf '    %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# Everything runs from main, so bash has read the whole script before it deletes anything.
main() {
DO_OPENCODE=0
DO_CLAUDE=0
DATA_CHOICE=ask
HEX_CHOICE=ask
DRY=0
YES=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --opencode) DO_OPENCODE=1 ;;
    --claude) DO_CLAUDE=1 ;;
    --all) DO_OPENCODE=1; DO_CLAUDE=1 ;;
    --purge-data) DATA_CHOICE=yes ;;
    --keep-data) DATA_CHOICE=no ;;
    --remove-hex) HEX_CHOICE=yes ;;
    --keep-hex) HEX_CHOICE=no ;;
    -n|--dry-run) DRY=1 ;;
    -y|--yes) YES=1 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
  shift
done
if [[ $DO_OPENCODE -eq 0 && $DO_CLAUDE -eq 0 ]]; then DO_OPENCODE=1; DO_CLAUDE=1; fi

[[ "$(uname -s)" == "Linux" ]] || die "uninstall.sh is for Linux only"
command -v python3 >/dev/null 2>&1 || die "missing required command: python3"

ROOT="${AI_TALKS_HOME:-${VOICE_TALK_HOME:-$HOME/.local/share/ai-talks/app}}"
if [[ -z "${AI_TALKS_HOME:-}" && -z "${VOICE_TALK_HOME:-}" && -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
OPENCODE_CONFIG="${OPENCODE_CONFIG:-$HOME/.config/opencode/opencode.json}"
CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
CLAUDE_MCP_CONFIG="${AI_TALKS_CLAUDE_MCP_CONFIG:-$HOME/.claude.json}"
DATA_DIR="${AI_TALKS_DATA_DIR:-${VOICE_TALK_DATA_DIR:-$HOME/.local/share/ai-talks}}"
RUNTIME_DIR="${AI_TALKS_RUNTIME_DIR:-${VOICE_TALK_RUNTIME_DIR:-${XDG_RUNTIME_DIR:-/tmp/ai-talks-$(id -u)}/ai-talks}}"
ENGINE_PYTHON="${AI_TALKS_PYTHON:-${VOICE_TALK_PYTHON:-$DATA_DIR/venv/bin/python}}"

# Run a command, or only print it in a dry run.
run() {
  if [[ $DRY -eq 1 ]]; then note "would run: $*"; else "$@"; fi
}

# Ask a yes/no question. Without a terminal the answer is no.
confirm() {
  local reply
  if [[ $DRY -eq 1 && $YES -eq 0 ]]; then note "would ask: $1"; return 1; fi
  if [[ $YES -eq 1 ]]; then return 0; fi
  if ! { : </dev/tty; } 2>/dev/null; then note "no terminal to ask on, assuming no: $1"; return 1; fi
  read -r -p "$1 [y/N] " reply </dev/tty || return 1
  [[ "$reply" =~ ^[Yy]([Ee][Ss])?$ ]]
}

if [[ $DRY -eq 1 ]]; then log "dry run: nothing will be changed"; fi

# -- 1. Unregister the plugins ---------------------------------------------------
# Done before the engine is stopped. Prints the tools that still have the plugin.
log "removing the plugin"
status=0
REMAINING="$(python3 - "$DO_OPENCODE" "$DO_CLAUDE" "$DRY" "$ROOT/opencode" \
  "$OPENCODE_CONFIG" "$CLAUDE_DIR" "$CLAUDE_MCP_CONFIG" <<'PY'
import json
import pathlib
import shutil
import sys
import time

do_opencode, do_claude, dry = (arg == "1" for arg in sys.argv[1:4])
plugin_path, opencode_path, claude_dir, mcp_path = (
    pathlib.Path(arg).expanduser() for arg in sys.argv[4:8]
)
plugin_path = plugin_path.resolve()
settings_path = claude_dir / "settings.json"
stamp = time.strftime("%Y%m%d-%H%M%S")
verb = "would remove" if dry else "removed"
failed = False


def say(text):
    print(f"    {text}", file=sys.stderr)


def load(path):
    """The JSON object in path, {} when there is none, or None when it is unreadable."""
    try:
        text = path.read_text(encoding="utf-8")
        data = json.loads(text) if text.strip() else {}
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as exc:
        say(f"error: cannot read {path}: {exc}")
        return None
    if not isinstance(data, dict):
        say(f"error: {path} is not a JSON object")
        return None
    return data


def save(path, data):
    if dry:
        return
    # copy2 keeps the mode: these files can hold credentials.
    shutil.copy2(path, path.with_name(f"{path.name}.bak-ai-talks-uninstall-{stamp}"))
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def is_our_opencode_entry(entry):
    if not isinstance(entry, str):
        return False
    path = pathlib.Path(entry).expanduser()
    if not path.is_absolute():
        return False
    path = path.resolve()
    return path == plugin_path or path.parts[-2:] == ("ai-talks", "opencode") or path.parts[-3:] == ("ai-talks", "app", "opencode")


def is_our_stop_hook(hook):
    command = str(hook.get("command", "")) if isinstance(hook, dict) else ""
    return "hook-stop.mjs" in command and "ai-talks" in command


# OpenCode: the entry in the plugins list.
opencode = load(opencode_path)
plugins = opencode.get("plugins") if opencode else None
ours = [p for p in plugins if is_our_opencode_entry(p)] if isinstance(plugins, list) else []
opencode_left = bool(ours) or opencode is None
if do_opencode:
    if opencode is None:
        failed = True
    elif not ours:
        say(f"OpenCode: not enabled in {opencode_path}")
    else:
        opencode["plugins"] = [p for p in plugins if p not in ours]
        save(opencode_path, opencode)
        for entry in ours:
            say(f"OpenCode: {verb} {entry} from {opencode_path}")
        opencode_left = False

# Claude Code: the plugin folder, its settings entry and the older standalone setup.
plugin = claude_dir / "skills" / "ai-talks"
if plugin.is_symlink():
    plugin_ours = True
elif plugin.exists():
    manifest = load(plugin / ".claude-plugin" / "plugin.json")
    plugin_ours = bool(manifest) and manifest.get("name") == "ai-talks"
else:
    plugin_ours = False
claude_left = plugin_ours
if do_claude:
    found = False
    settings = load(settings_path)
    mcp = load(mcp_path)
    failed = failed or settings is None or mcp is None

    if settings:
        removed = []
        enabled = settings.get("enabledPlugins")
        if isinstance(enabled, dict) and "ai-talks@skills-dir" in enabled:
            del enabled["ai-talks@skills-dir"]
            if not enabled:
                del settings["enabledPlugins"]
            removed.append("ai-talks@skills-dir")
        hooks = settings.get("hooks")
        stop = hooks.get("Stop") if isinstance(hooks, dict) else None
        if isinstance(stop, list):
            groups = []
            for group in stop:
                inner = group.get("hooks") if isinstance(group, dict) else None
                if isinstance(inner, list) and any(map(is_our_stop_hook, inner)):
                    inner = [hook for hook in inner if not is_our_stop_hook(hook)]
                    if not inner:
                        continue
                    group = {**group, "hooks": inner}
                groups.append(group)
            if groups != stop:
                if groups:
                    hooks["Stop"] = groups
                else:
                    del hooks["Stop"]
                    if not hooks:
                        del settings["hooks"]
                removed.append("the old Stop hook")
        if removed:
            found = True
            save(settings_path, settings)
            say(f"Claude Code: {verb} {' and '.join(removed)} from {settings_path}")

    servers = mcp.get("mcpServers") if mcp else None
    if isinstance(servers, dict) and "channel.mjs" in json.dumps(servers.get("ai-talks")):
        found = True
        del servers["ai-talks"]
        save(mcp_path, mcp)
        say(f"Claude Code: {verb} the old MCP server from {mcp_path}")

    legacy = claude_dir / "skills" / "talk"
    if legacy.is_symlink() and "ai-talks/claude/skills/talk" in str(legacy.readlink()):
        found = True
        if not dry:
            legacy.unlink()
        say(f"Claude Code: {verb} {legacy}")

    if plugin_ours:
        found = True
        if not dry:
            plugin.unlink() if plugin.is_symlink() else shutil.rmtree(plugin)
        say(f"Claude Code: {verb} {plugin}")
        claude_left = False
    elif plugin.exists():
        say(f"Claude Code: {plugin} is not the AI Talks plugin; left in place")
    if not found:
        say("Claude Code: not installed")

print(" and ".join(name for name, left in (("OpenCode", opencode_left), ("Claude Code", claude_left)) if left))
raise SystemExit(3 if failed else 0)
PY
)" || status=$?
if [[ $status -ne 0 && $status -ne 3 ]]; then die "could not remove the plugin"; fi

# -- 2. Decide what happens to the shared parts ----------------------------------
# With the plugin still in use (or a config we could not read), only explicit flags count.
shared_free=1
if [[ -n "$REMAINING" || $status -ne 0 ]]; then shared_free=0; fi

remove_data=0
if [[ -d "$DATA_DIR" ]]; then
  if [[ "$DATA_CHOICE" == yes ]]; then
    remove_data=1
  elif [[ "$DATA_CHOICE" == ask && $shared_free -eq 1 ]]; then
    size="$(du -sh "$DATA_DIR" 2>/dev/null | cut -f1 || true)"
    if confirm "Delete the engine data in $DATA_DIR (${size:-unknown size}: Python venv, voice models, logs)?"; then
      remove_data=1
    fi
  fi
fi

remove_hex=0
if command -v systemctl >/dev/null 2>&1 && systemctl --user cat hex.service >/dev/null 2>&1; then
  if [[ "$HEX_CHOICE" == yes ]]; then
    remove_hex=1
  elif [[ "$HEX_CHOICE" == ask && $shared_free -eq 1 ]]; then
    if confirm "Stop and disable the Hex speech recognition service? Other apps may use it."; then
      remove_hex=1
    fi
  fi
elif [[ "$HEX_CHOICE" == yes ]]; then
  note "no Hex user service found"
fi

# -- 3. Stop the engine ----------------------------------------------------------
# Match the exact command line, so an editor or shell that only mentions it is safe.
engine_pids() {
  local dir args
  for dir in /proc/[0-9]*; do
    [[ -O "$dir" ]] || continue
    args=()
    { mapfile -d '' -t args <"$dir/cmdline"; } 2>/dev/null || continue
    if [[ ${#args[@]} -eq 3 && "${args[0]}" == "$ENGINE_PYTHON" && "${args[1]}" == "-m" && ( "${args[2]}" == "ai_talks" || "${args[2]}" == "voice_talk" ) ]]; then
      echo "${dir#/proc/}"
    fi
  done
}

# The Claude Code listener starts the engine again when it dies, so it is stopped first.
listener_pids() {
  local dir args
  for dir in /proc/[0-9]*; do
    [[ -O "$dir" ]] || continue
    args=()
    { mapfile -d '' -t args <"$dir/cmdline"; } 2>/dev/null || continue
    if [[ ${#args[@]} -ge 2 && "${args[1]}" == "$CLAUDE_DIR/skills/ai-talks/bridge.mjs" ]]; then
      echo "${dir#/proc/}"
    fi
  done
}

stop_engine() {
  local pids children pid
  mapfile -t pids < <(listener_pids)
  if [[ ${#pids[@]} -gt 0 ]]; then
    run kill "${pids[@]}" || true
  fi
  mapfile -t pids < <(engine_pids)
  if [[ ${#pids[@]} -eq 0 ]]; then
    note "the engine is not running"
  elif [[ $DRY -eq 1 ]]; then
    note "would stop the engine (pid ${pids[*]})"
  else
    mapfile -t children < <(pgrep -P "$(IFS=,; echo "${pids[*]}")" || true)
    kill "${pids[@]}" 2>/dev/null || true
    for _ in {1..50}; do
      [[ -n "$(engine_pids)" ]] || break
      sleep 0.1
    done
    for pid in $(engine_pids); do kill -9 "$pid" 2>/dev/null || true; done
    # Recorder and player processes normally end with the engine.
    for pid in "${children[@]}"; do
      case "$(cat "/proc/$pid/comm" 2>/dev/null || true)" in
        parecord|parec|pacat|pw-play|pw-cat|paplay) kill "$pid" 2>/dev/null || true ;;
      esac
    done
    note "stopped the engine"
  fi

  if command -v pactl >/dev/null 2>&1; then
    local id name args
    while IFS=$'\t' read -r id name args; do
      if [[ "$name" == module-echo-cancel && ( "$args" == *source_name=ai_talks_source* || "$args" == *source_name=voice_talk_source* ) ]]; then
        run pactl unload-module "$id" || note "could not unload echo-cancel module $id"
      fi
    done < <(pactl list short modules 2>/dev/null || true)
  fi

  if [[ -d "$RUNTIME_DIR" ]]; then
    run rm -f "$RUNTIME_DIR/engine.sock" "$RUNTIME_DIR/engine.json"
    if [[ $DRY -eq 0 ]]; then
      rm -f "$RUNTIME_DIR"/tmp/tts-*.wav
      rmdir "$RUNTIME_DIR/tmp" "$RUNTIME_DIR" 2>/dev/null || true
    fi
  fi
}

if [[ $shared_free -eq 1 || $remove_data -eq 1 ]]; then
  log "stopping the engine"
  stop_engine
else
  log "leaving the engine alone: ${REMAINING:-a config file that could not be read} may still use it"
fi

# -- 4. Program folder ------------------------------------------------------------
delete_install_folder() {
  local folder="$1"
  if [[ -d "$folder" && -f "$folder/.ai-talks-install" && ! -e "$folder/.git" ]]; then
    log "deleting the program folder $folder"
    run rm -rf -- "$folder"
    return 0
  fi
  return 1
}

root_kept=1
if [[ ! -d "$ROOT" ]]; then
  root_kept=0
elif [[ $shared_free -eq 1 ]] && delete_install_folder "$ROOT"; then
  root_kept=0
fi
# A release install can sit inside the data folder even when this uninstaller
# runs from a git checkout; remove that installed copy as well when unused.
if [[ $shared_free -eq 1 ]]; then
  installed_copy="$DATA_DIR/app"
  if [[ "$installed_copy" != "$ROOT" ]]; then
    delete_install_folder "$installed_copy" || true
  fi
fi

# -- 5. Engine data --------------------------------------------------------------
if [[ $remove_data -eq 1 ]]; then
  log "deleting the engine data in $DATA_DIR"
  if [[ -f "$DATA_DIR/hex-vocabulary.json" ]]; then
    note "words that voice mode added to Hex stay there; see: hex vocabulary list"
  fi
  # Only what AI Talks creates, in case AI_TALKS_DATA_DIR is a shared folder.
  for name in venv models logs claude-sessions claude-spoken claude-voice.json hex-vocabulary.json; do
    if [[ -e "$DATA_DIR/$name" ]]; then run rm -rf -- "${DATA_DIR:?}/$name"; fi
  done
  if [[ $DRY -eq 0 && ! -d "$DATA_DIR/app" ]] && ! rmdir "$DATA_DIR" 2>/dev/null; then
    note "$DATA_DIR still holds other files; left in place"
  fi
elif [[ -d "$DATA_DIR" ]]; then
  log "keeping the engine data in $DATA_DIR"
fi

# -- 6. Hex ----------------------------------------------------------------------
if [[ $remove_hex -eq 1 ]]; then
  log "disabling the Hex service (the program and its models stay installed)"
  run systemctl --user disable --now hex.service || note "could not disable hex.service"
  note "to remove Hex itself: curl -fsSL https://anoma.ly/hex/files/install-linux.sh | sh -s -- uninstall"
fi

# -- Summary ---------------------------------------------------------------------
if [[ $status -ne 0 ]]; then
  die "not everything was removed; fix the config file named above and run this again"
fi
if [[ $DRY -eq 1 ]]; then
  log "dry run finished; nothing was changed"
else
  log "done. Restart the tools you removed AI Talks from."
  if [[ $root_kept -eq 1 ]]; then note "The folder $ROOT was not deleted."; fi
  if [[ $DO_OPENCODE -eq 1 ]]; then
    note "If your OpenCode config is rendered from dotfiles, remove the plugin path there too."
  fi
fi
}

main "$@"
exit
