#!/usr/bin/env python3
"""Check run C: a failed audit gives a PARTIAL receipt and a plain line naming
what is still missing. Exits 0 or 1."""
import json
import os
import sys
import time

path = sys.argv[1] if len(sys.argv) > 1 else os.environ.get('TIDEMARK_MANIFEST', '/tmp/tidemark-session-run.json')
with open(path) as f:
    manifest = json.load(f)

problems = []
receipt = None
deadline = time.time() + 20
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
    problems.append('no receipt.json found')
elif receipt['status'] != 'PARTIAL':
    problems.append('receipt status is ' + str(receipt['status']) + ', want PARTIAL')

deadline = time.time() + 10
debug = ''
while time.time() < deadline and 'still missing' not in debug:
    with open(os.path.join(manifest['state'], 'debug.log')) as fh:
        debug = fh.read()
    if 'still missing' not in debug:
        time.sleep(0.3)
if 'still missing' not in debug:
    problems.append('no plain line naming what is still missing')

if problems:
    print('check-partial: FAIL: ' + '; '.join(problems))
    sys.exit(1)
print('check-partial: PASS: failed audit gives PARTIAL and names what is missing')
sys.exit(0)