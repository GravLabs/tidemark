#!/usr/bin/env bash
# Validate and test the plugin on the pinned Claude Code build. Does not install or load it anywhere.
set -euo pipefail
cd "$(dirname "$0")"
claude_bin="${TIDEMARK_CLAUDE:-$HOME/.local/share/claude/versions/2.1.357}"
"$claude_bin" plugin validate plugin
"$claude_bin" plugin test plugin
