#!/usr/bin/env bash
# Release gate: usage recording must be off by default, and the versions must agree.
# Run it before every release.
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
version=$(python3 -c "import json; print(json.load(open('$manifest'))['version'])")
grep -q "PLUGIN_VERSION = '$version'" plugin/src/usage.ts || { echo "release-check: PLUGIN_VERSION is not $version." >&2; exit 1; }
grep -q "^## $version, " CHANGELOG.md || { echo "release-check: CHANGELOG.md has no entry for $version." >&2; exit 1; }
python3 dev/metrics/metrics.py ready "$version" || { echo "release-check: every release publishes its metrics; see dev/metrics/metrics.py." >&2; exit 1; }
# The setting alone proves nothing; the tests show that off writes no file.
./check.sh >/dev/null || { echo "release-check: check.sh fails." >&2; exit 1; }
echo "release-check: version $version, usage recording off by default, and the tests pass."