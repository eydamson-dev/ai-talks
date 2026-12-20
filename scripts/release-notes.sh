#!/usr/bin/env bash
# Print the GitHub release notes of a version: its section in CHANGELOG.md, then how to update.
#
#   bash scripts/release-notes.sh v0.2.2
#
# Fails when the version has no section, so a release cannot go out without notes.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
version="${1:?usage: release-notes.sh <version>}"
version="${version#v}"

section="$(awk -v heading="## [$version]" '
  index($0, heading) == 1 { found = 1; next }
  found && (/^## / || /^\[[^]]+\]: /) { exit }
  found { print }
' CHANGELOG.md)"
[[ "$section" =~ [^[:space:]] ]] || { echo "CHANGELOG.md has no notes for $version" >&2; exit 1; }

printf '%s\n' "$section" | sed '/./,$!d'
cat <<'NOTES'

## Install or update

**Linux**

```bash
curl -fsSL https://github.com/eydamson-dev/ai-talks/releases/latest/download/install.sh | bash
```

**Windows** (not yet tested on real hardware)

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://github.com/eydamson-dev/ai-talks/releases/latest/download/install.ps1 -UseBasicParsing | iex"
```

Restart OpenCode or Claude Code after updating.
NOTES
