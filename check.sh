#!/usr/bin/env bash
# Validate and test the plugin on the pinned Claude Code build. Does not install or load it anywhere.
set -euo pipefail
cd "$(dirname "$0")"
claude_bin="${TIDEMARK_CLAUDE:-$HOME/.local/share/claude/versions/2.1.357}"
# Type errors are only warnings there. Here they fail: one hid a real bug.
report="$("$claude_bin" plugin validate plugin)" || { echo "$report"; exit 1; }
echo "$report"
if grep -q "error TS" <<<"$report"; then echo "check: fix the type errors above." >&2; exit 1; fi
"$claude_bin" plugin test plugin
