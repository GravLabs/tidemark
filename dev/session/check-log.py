#!/usr/bin/env python3
"""Check the request log after a compaction: the request that follows it must
hold the summary and not the first prompt. Exits 0 or 1.

The check looks at every user message of the request, not only the last:
requests after a compaction carry extra reminder messages after the prompt.
Side requests with no tools are skipped.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
MANIFEST = sys.argv[1] if len(sys.argv) > 1 else os.environ.get('TIDEMARK_MANIFEST', '/tmp/tidemark-session-run.json')

try:
    with open(MANIFEST) as f:
        manifest = json.load(f)
except (OSError, ValueError):
    print('check-log: no run recorded')
    sys.exit(1)

path = os.path.join(manifest['state'], 'api.log')
try:
    with open(path) as f:
        records = [json.loads(line) for line in f if line.strip()]
except OSError as e:
    print('check-log: cannot read log: ' + str(e))
    sys.exit(1)

turns = [r for r in records if r['kind'] == 'turn' and r['tools'] > 0]
after = [r for r in turns if any('PROMPT-THREE' in t for t in r['user_texts'])]
if not after:
    print('check-log: no turn request holds PROMPT-THREE')
    sys.exit(1)
request = after[-1]

problems = []
if not request['summary_present']:
    problems.append('the request after compaction holds no summary')
for text in request['user_texts']:
    if 'PROMPT-ONE' in text:
        problems.append('the request after compaction still holds PROMPT-ONE')
if problems:
    print('check-log: FAIL: ' + '; '.join(problems))
    sys.exit(1)
print('check-log: PASS: post-compaction request holds the summary and not PROMPT-ONE')
sys.exit(0)