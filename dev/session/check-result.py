#!/usr/bin/env python3
"""Check run E: a compaction that loses nothing shows exactly one result line
and no second one. Exits 0 or 1."""
import json
import os
import sys

path = sys.argv[1] if len(sys.argv) > 1 else os.environ.get('TIDEMARK_MANIFEST', '/tmp/tidemark-session-run.json')
with open(path) as f:
    manifest = json.load(f)
with open(os.path.join(manifest['state'], 'debug.log')) as fh:
    debug = fh.read()
problems = []
kept = debug.count('TIDEMARK: kept 100 of 100.')
if kept != 1:
    problems.append('result line shown ' + str(kept) + ' times, want exactly 1')
if 'still missing' in debug:
    problems.append('a second result line was shown although nothing was lost')
if 'last score 100' not in debug:
    problems.append('the command did not show the score before the audit')
if problems:
    print('check-result: FAIL: ' + '; '.join(problems))
    sys.exit(1)
print('check-result: PASS: one result line, nothing lost')
sys.exit(0)
