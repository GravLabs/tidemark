#!/usr/bin/env python3
"""Check a baseline-rule run: argv[1] manifest, argv[2] measured|unmeasured."""
import json
import os
import sys
import time

path = sys.argv[1]
want = sys.argv[2]
with open(path) as f:
    manifest = json.load(f)
receipt = None
deadline = time.time() + 20
while time.time() < deadline and receipt is None:
    for base in (manifest['cfg'], manifest['home']):
        for root, _dirs, files in os.walk(base):
            for name in files:
                if name == 'receipt.json':
                    with open(os.path.join(root, name)) as fh:
                        receipt = json.load(fh)
    if receipt is None:
        time.sleep(0.3)
if receipt is None:
    print('check-base: FAIL: no receipt.json found')
    sys.exit(1)
unmeasured = receipt['status'] == 'UNMEASURED'
if (want == 'unmeasured') is not unmeasured:
    print('check-base: FAIL: status is ' + receipt['status'] + ', want ' + want)
    sys.exit(1)
print('check-base: PASS: ' + want)
sys.exit(0)
