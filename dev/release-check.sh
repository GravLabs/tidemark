#!/usr/bin/env bash
# Release gate: fails while usage recording defaults to on. Not part of
# check.sh; it must pass before a public release (owner: off in the public
# release, on for now).
set -euo pipefail
cd "$(dirname "$0")/.."
manifest="plugin/.claude-plugin/plugin.json"
default=$(python3 - "$manifest" <<'EOF'
import json, sys
cfg = json.load(open(sys.argv[1])).get("userConfig", {})
print(cfg.get("usageLog", {}).get("default"))
EOF
)
# Anything but an explicit false records: a missing default counts as on.
if [ "$default" != "False" ]; then
  echo "release-check: the usageLog default in $manifest is $default, not false." >&2
  echo "The public release must ship with usage recording off by default." >&2
  exit 1
fi
# The setting alone proves nothing; the tests show that off writes no file.
./check.sh >/dev/null || { echo "release-check: check.sh fails." >&2; exit 1; }
echo "release-check: usage recording is off by default, and the tests pass."