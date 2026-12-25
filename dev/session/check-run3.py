#!/usr/bin/env python3
"""Check run 3 of nowtest: the first map lacked next_step, the retry was
complete, and the cycle ended measured. Exits 0 or 1."""
import json
import os
import sys
import time

path = sys.argv[1] if len(sys.argv) > 1 else os.environ.get('TIDEMARK_MANIFEST', '/tmp/tidemark-session-run.json')
with open(path) as f:
    manifest = json.load(f)

with open(os.path.join(manifest['state'], 'api.log')) as f:
    records = [json.loads(line) for line in f if line.strip()]

problems = []
maps = [r for r in records if r['kind'] == 'fork' and 'restore map' in ' '.join(r.get('user_texts', []))]
if len(maps) < 2:
    problems.append('expected two map requests (the retry), saw ' + str(len(maps)))
else:
    if 'next_step' in maps[0].get('reply', ''):
        problems.append('the first map already held next_step')
    if 'next_step' not in maps[1].get('reply', ''):
        problems.append('the retried map lacks next_step')

receipt = None
deadline = time.time() + 25
# A receipt starts as UNCHECKED and is updated after the audit: wait for that.
while time.time() < deadline and (receipt is None or receipt['status'] == 'UNCHECKED'):
    for base in (manifest['cfg'], manifest['home']):
        for root, _dirs, files in os.walk(base):
            for name in files:
                if name == 'receipt.json':
                    try:
                        with open(os.path.join(root, name)) as fh:
                            receipt = json.load(fh)
                    except ValueError:
                        pass  # being rewritten right now
    time.sleep(0.3)
if receipt is None:
    problems.append('no receipt.json found under the run folders')
else:
    score = receipt['score']['score']
    if score is None or score >= 100:
        problems.append('score is not below 100: ' + str(score))
    if receipt['status'] != 'RESTORED':
        problems.append('receipt status is ' + str(receipt['status']) + ', want RESTORED')

if problems:
    print('check-run3: FAIL: ' + '; '.join(problems))
    sys.exit(1)
print('check-run3: PASS: the retry completed the map and the cycle ended measured')
sys.exit(0)