#!/usr/bin/env python3
"""Check run D: a session closed before the audit leaves an UNCHECKED receipt
holding its score. Exits 0 or 1."""
import json
import os
import sys

path = sys.argv[1] if len(sys.argv) > 1 else os.environ.get('TIDEMARK_MANIFEST', '/tmp/tidemark-session-run.json')
with open(path) as f:
    manifest = json.load(f)

problems = []
receipt = None
for base in (manifest['cfg'], manifest['home']):
    for root, _dirs, files in os.walk(base):
        for name in files:
            if name == 'receipt.json':
                with open(os.path.join(root, name)) as fh:
                    receipt = json.load(fh)
if receipt is None:
    problems.append('no receipt.json found')
else:
    if receipt['status'] != 'UNCHECKED':
        problems.append('receipt status is ' + str(receipt['status']) + ', want UNCHECKED')
    if receipt['score']['score'] is None:
        problems.append('the UNCHECKED receipt holds no score')

if problems:
    print('check-unchecked: FAIL: ' + '; '.join(problems))
    sys.exit(1)
print('check-unchecked: PASS: closed before the audit leaves an UNCHECKED receipt with its score')
sys.exit(0)