#!/usr/bin/env python3
"""Check run 1 of nowtest: the receipt, the restore note and the summary
request. Exits 0 or 1."""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
path = sys.argv[1] if len(sys.argv) > 1 else os.environ.get('TIDEMARK_MANIFEST', '/tmp/tidemark-session-run.json')
with open(path) as f:
    manifest = json.load(f)

with open(os.path.join(manifest['state'], 'api.log')) as f:
    records = [json.loads(line) for line in f if line.strip()]

problems = []

# The receipt: score below 100 and RESTORED after the audit turn. The record
# lands after the audit turn settles, so poll for it.
import time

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

# The summary request holds no probe question and no fork answer. The
# conversation itself (the prompts) legitimately states the facts.
secrets = ['What is the goal?', 'What is next?', 'Which format?', 'What is the ticket id?', 'What is open?',
           'goal SHIP-THE-PLUGIN', 'next WRITE-NOWTEST', 'format CSV-FORMAT', 'open item OPEN-ITEM']
for rec in records:
    if rec['kind'] != 'summarize':
        continue
    for text in rec.get('user_texts', []):
        for secret in secrets:
            if secret in text:
                problems.append('the summary request holds ' + repr(secret))

# The restore note holds only the lost item's entry.
notes = [rec for rec in records if any('TIDEMARK restore' in t for t in rec.get('user_texts', []))]
if not notes:
    problems.append('no request carries the restore note')
else:
    note_text = next(t for t in notes[-1].get('user_texts', []) if 'TIDEMARK restore' in t)
    if 'TM-417' not in note_text:
        problems.append('the restore note does not hold the lost item')
    if 'SHIP-THE-PLUGIN' in note_text:
        problems.append('the restore note holds an item that was not lost')

# The result line appears before the person's next prompt.
with open(os.path.join(manifest['state'], 'debug.log')) as fh:
    debug = fh.read().splitlines()
kept_idx = next((i for i, line in enumerate(debug) if '$.ui.log: tidemark: kept' in line), None)
next_prompt_idx = next((i for i, line in enumerate(debug) if 'PROMPT-THREE' in line and 'API REQUEST' in line), None)
if kept_idx is None:
    problems.append('no result line was logged')
elif next_prompt_idx is not None and kept_idx > next_prompt_idx:
    problems.append('the result line came after the next prompt')

if problems:
    print('check-now: FAIL: ' + '; '.join(problems))
    sys.exit(1)
print('check-now: PASS: receipt below 100 and RESTORED, note holds only the lost item, summary clean, result line before the next prompt')
sys.exit(0)