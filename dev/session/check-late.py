#!/usr/bin/env python3
"""Check a run's receipt late flag: argv[1] manifest, argv[2] true|false."""
import json
import os
import sys
import time

path = sys.argv[1]
want = sys.argv[2] == 'true'
with open(path) as f:
    manifest = json.load(f)
receipt = None
deadline = time.time() + 10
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
    print('check-late: FAIL: no receipt.json found')
    sys.exit(1)
if bool(receipt['late']) is not want:
    print('check-late: FAIL: late is ' + str(receipt['late']) + ', want ' + str(want))
    sys.exit(1)
if len(sys.argv) > 3:
    with open(os.path.join(manifest['state'], 'debug.log')) as fh:
        debug = fh.read()
    if sys.argv[3] not in debug:
        print('check-late: FAIL: debug.log lacks ' + sys.argv[3])
        sys.exit(1)
print('check-late: PASS: late is ' + str(want))
sys.exit(0)
