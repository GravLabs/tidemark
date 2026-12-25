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
if [ "$default" = "True" ] || [ "$default" = "true" ]; then
  echo "release-check: usageLog still defaults to true in $manifest." >&2
  echo "The public release must ship with usage recording off by default." >&2
  exit 1
fi
echo "release-check: usageLog default is $default; ok for a public release."