#!/usr/bin/env bash
# Build the files of a GitHub release into dist/ from a committed version:
#
#   bash scripts/package.sh v0.2.0
#
# The installers download ai-talks.tar.gz (Linux) or ai-talks.zip (Windows) from the latest release.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
ref="${1:?usage: package.sh <tag or commit>}"
git rev-parse --verify --quiet "$ref^{commit}" >/dev/null || { echo "unknown version: $ref" >&2; exit 1; }

paths=(engine/ai_talks engine/requirements.txt opencode claude scripts install.sh uninstall.sh install.ps1 uninstall.ps1
  ":(exclude)opencode/test" ":(exclude)claude/test" ":(exclude)scripts/package.sh"
  ":(exclude)scripts/release-notes.sh")
rm -rf dist
mkdir dist
git archive --prefix=ai-talks/ -o dist/ai-talks.tar.gz "$ref" -- "${paths[@]}"
git archive --prefix=ai-talks/ -o dist/ai-talks.zip "$ref" -- "${paths[@]}"
for file in install.sh uninstall.sh install.ps1 uninstall.ps1; do git show "$ref:$file" >"dist/$file"; done
ls -l dist
