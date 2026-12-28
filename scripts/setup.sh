#!/usr/bin/env bash
# Set up the AI Talks engine: Python venv in ~/.local/share/ai-talks/venv,
# Kokoro model files in ~/.local/share/ai-talks/models, and the optional Hex
# speech recognizer (set AI_TALKS_SKIP_HEX=1 to skip Hex).
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "AI Talks setup.sh is for Linux. On Windows use install.ps1 (macOS is not supported yet)." >&2
  exit 1
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="${AI_TALKS_DATA_DIR:-${VOICE_TALK_DATA_DIR:-$HOME/.local/share/ai-talks}}"
VENV="$DATA_DIR/venv"
MODELS="$DATA_DIR/models"

mkdir -p "$MODELS" "$DATA_DIR/logs"

# A venv that has no pip was left by a run that failed halfway; make it again.
if ! "$VENV/bin/python" -m pip --version >/dev/null 2>&1; then
  echo "creating venv at $VENV" >&2
  python3 -m venv --clear "$VENV"
fi
"$VENV/bin/python" -m pip install --quiet -r "$ROOT/engine/requirements.txt"

KOKORO_URL="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
SILERO_URL="https://raw.githubusercontent.com/snakers4/silero-vad/v6.3/src/silero_vad/data/silero_vad.onnx"
SILERO_SHA256="f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31"
# Download beside the file and rename, so a cut-off download is never taken for a model.
fetch_model() {
  [[ -f "$MODELS/$1" ]] && return 0
  echo "downloading $1 ($2)..." >&2
  curl -fL --retry 3 -o "$MODELS/$1.tmp" "$KOKORO_URL/$1"
  mv "$MODELS/$1.tmp" "$MODELS/$1"
}
fetch_model kokoro-v1.0.onnx "325 MB"
fetch_model voices-v1.0.bin "28 MB"
if [[ ! -f "$MODELS/silero_vad.onnx" ]]; then
  echo "downloading silero_vad.onnx (2 MB)..." >&2
  if curl -fL --retry 3 -o "$MODELS/silero_vad.onnx.tmp" "$SILERO_URL"; then
    mv "$MODELS/silero_vad.onnx.tmp" "$MODELS/silero_vad.onnx"
  else
    rm -f "$MODELS/silero_vad.onnx.tmp"
    echo "could not download Silero VAD; non-voice sound filtering will be off" >&2
  fi
fi
if [[ -f "$MODELS/silero_vad.onnx" ]] && command -v sha256sum >/dev/null 2>&1; then
  if [[ "$(sha256sum "$MODELS/silero_vad.onnx" | awk '{print $1}')" != "$SILERO_SHA256" ]]; then
    echo "silero_vad.onnx checksum mismatch; removing it" >&2
    rm -f "$MODELS/silero_vad.onnx"
  fi
fi

# Hex is the preferred speech recognizer (local Parakeet via its local API).
# It is optional: without Hex, the engine falls back to faster-whisper.
install_hex() {
  if [[ "${AI_TALKS_SKIP_HEX:-${VOICE_TALK_SKIP_HEX:-0}}" == "1" ]]; then
    echo "skipping Hex (AI_TALKS_SKIP_HEX=1); voice mode uses faster-whisper" >&2
    return 0
  fi

  if ! command -v hex >/dev/null 2>&1 && [[ -x "$HOME/.local/bin/hex" ]]; then
    export PATH="$HOME/.local/bin:$PATH"
  fi

  if ! command -v hex >/dev/null 2>&1; then
    if [[ "$(uname -s)" != "Linux" ]]; then
      echo "Hex install skipped (Linux only); voice mode uses faster-whisper" >&2
      return 0
    fi
    echo "installing Hex (local speech recognition)..." >&2
    # Hex refuses folders that others in your group can write to, which Ubuntu makes by default.
    local dir
    for dir in "$HOME/.local/bin" "${XDG_DATA_HOME:-$HOME/.local/share}/applications" \
      "${XDG_CONFIG_HOME:-$HOME/.config}/autostart" "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"; do
      if [[ -d "$dir" && -O "$dir" && -n "$(find "$dir" -maxdepth 0 -perm /022)" ]]; then
        echo "removing group and other write access from $dir, which Hex requires" >&2
        chmod go-w "$dir"
      fi
    done
    if ! (umask 022 && curl -fsSL https://anoma.ly/hex/install-linux.sh | sh); then
      echo "Hex install failed; voice mode will use faster-whisper instead" >&2
      return 0
    fi
    if [[ -x "$HOME/.local/bin/hex" ]]; then
      export PATH="$HOME/.local/bin:$PATH"
    fi
  fi

  if ! command -v hex >/dev/null 2>&1; then
    echo "Hex is not on PATH; voice mode will use faster-whisper instead" >&2
    return 0
  fi

  if command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; then
    systemctl --user daemon-reload >/dev/null 2>&1 || true
    # Earlier AI Talks versions enabled this unit at login. Turn that off so
    # quitting Hex sticks; Hex's own launch-at-login setting stays in charge.
    systemctl --user disable hex.service >/dev/null 2>&1 || true
    if systemctl --user start hex.service >/dev/null 2>&1; then
      echo "Hex background service started (not enabled at login)" >&2
    else
      echo "Could not start hex.service; run 'hex start' to use Hex" >&2
    fi
  else
    echo "No systemd user session; run 'hex start' to use Hex" >&2
  fi

  echo "ensuring Hex model Parakeet Unified English (731 MB if not cached)..." >&2
  if ! hex model install parakeet_unified_en --json >/dev/null; then
    echo "Hex model setup failed; voice mode will use faster-whisper if Hex cannot load it" >&2
  fi

  for _ in 1 2 3 4 5; do
    if hex labs on vocabulary-biasing >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done
  echo "Hex ready (vocabulary biasing on; voice mode falls back to faster-whisper if Hex is unavailable)" >&2
}

install_hex

echo "checking that the engine can speak" >&2
PYTHONPATH="$ROOT/engine" "$VENV/bin/python" -m ai_talks.check

echo "engine ready at $DATA_DIR"
echo "voice mode uses Hex when its service is running; faster-whisper downloads its model on first fallback use"
