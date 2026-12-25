#!/usr/bin/env python3
"""Check run H: with no plugin data folder the note rides the turn without a
map path and nothing is written. Exits 0 or 1."""
import json
import os
import sys

path = sys.argv[1] if len(sys.argv) > 1 else os.environ.get('TIDEMARK_MANIFEST', '/tmp/tidemark-session-run.json')
with open(path) as f:
    manifest = json.load(f)
with open(os.path.join(manifest['state'], 'api.log')) as f:
    records = [json.loads(line) for line in f if line.strip()]
problems = []
notes = [r for r in records if any('TIDEMARK restore' in t for t in r.get('user_texts', []))]
if not notes:
    problems.append('the restore note never reached the API')
elif any('Full map:' in t for r in notes for t in r.get('user_texts', [])):
    problems.append('the note carries a map path although there is no data folder')
root = os.path.dirname(manifest['state'])
written = [f for _r, _d, files in os.walk(root) for f in files if f == 'receipt.json']
if written:
    problems.append(str(len(written)) + ' receipts written although there is no data folder')
if problems:
    print('check-nodata: FAIL: ' + '; '.join(problems))
    sys.exit(1)
print('check-nodata: PASS: note without map path, nothing written')
sys.exit(0)
