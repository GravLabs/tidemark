#!/usr/bin/env python3
"""Check run 2 of nowtest: a draft typed during preparation must not compact.
Exits 0 or 1."""
import json
import os
import sys

from session import MANIFEST as MANIFEST_FILE

path = sys.argv[1] if len(sys.argv) > 1 else MANIFEST_FILE
with open(path) as f:
    manifest = json.load(f)

with open(os.path.join(manifest['state'], 'api.log')) as f:
    records = [json.loads(line) for line in f if line.strip()]

problems = []
if not os.path.isdir(manifest['root']):
    problems.append('the manifest points at a folder that is gone')
if not any('PROMPT-ONE' in t for r in records for t in r.get('user_texts', [])):
    problems.append('the log does not hold the prompt this run was started for')
forks = [r for r in records if r['kind'] == 'fork']
summarizes = [r for r in records if r['kind'] == 'summarize']
if not forks:
    problems.append('preparation never started (no fork request)')
if summarizes:
    problems.append('a compaction ran although a draft was typed during preparation')

if problems:
    print('check-draft: FAIL: ' + '; '.join(problems))
    sys.exit(1)
print('check-draft: PASS: preparation started and the draft stopped it before any compaction')
sys.exit(0)