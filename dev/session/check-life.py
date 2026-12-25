#!/usr/bin/env python3
"""Check a lifecycle run: the number of receipts, each measured and RESTORED
below 100, and at least that many compactions. Usage: check-life.py <n>.
Exits 0 or 1."""
import json
import os
import sys
import time

expected = int(sys.argv[2] if len(sys.argv) > 2 else sys.argv[1])

path = sys.argv[1] if len(sys.argv) > 1 else os.environ.get('TIDEMARK_MANIFEST', '/tmp/tidemark-session-run.json')
with open(path) as f:
    manifest = json.load(f)

with open(os.path.join(manifest['state'], 'api.log')) as f:
    records = [json.loads(line) for line in f if line.strip()]

problems = []
summarizes = [r for r in records if r['kind'] == 'summarize']
if len(summarizes) < expected:
    problems.append('only ' + str(len(summarizes)) + ' compactions, wanted ' + str(expected))

receipts = []
deadline = time.time() + 25
# A receipt starts as UNCHECKED and is updated after the audit: wait for that.
while time.time() < deadline and (len(receipts) < expected or any(r['status'] == 'UNCHECKED' for r in receipts)):
    receipts = []
    for base in (manifest['cfg'], manifest['home']):
        for root, _dirs, files in os.walk(base):
            for name in files:
                if name == 'receipt.json':
                    try:
                        with open(os.path.join(root, name)) as fh:
                            receipts.append(json.load(fh))
                    except ValueError:
                        pass  # being rewritten right now
    time.sleep(0.3)
if len(receipts) < expected:
    problems.append('only ' + str(len(receipts)) + ' receipts, wanted ' + str(expected))
for receipt in receipts:
    score = receipt['score']['score']
    if score is None or score >= 100:
        problems.append('a receipt score is not below 100: ' + str(score))
    if receipt['status'] != 'RESTORED':
        problems.append('a receipt status is ' + str(receipt['status']) + ', want RESTORED')

if problems:
    print('check-life: FAIL: ' + '; '.join(problems))
    sys.exit(1)
print('check-life: PASS: ' + str(expected) + ' measured RESTORED cycles')
sys.exit(0)