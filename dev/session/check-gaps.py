#!/usr/bin/env python3
"""Checks for gaptest runs. Usage: check-gaps.py <run> [extra]. Exits 0 or 1."""
import json
import os
import sys
import time

run = sys.argv[2] if len(sys.argv) > 2 else sys.argv[1]
path = sys.argv[1] if len(sys.argv) > 1 else os.environ.get('TIDEMARK_MANIFEST', '/tmp/tidemark-session-run.json')
with open(path) as f:
    manifest = json.load(f)
with open(os.path.join(manifest['state'], 'api.log')) as f:
    records = [json.loads(line) for line in f if line.strip()]
turns = [r for r in records if r['kind'] == 'turn' and r['tools'] > 0]
forks = [r for r in records if r['kind'] == 'fork']
summarizes = [r for r in records if r['kind'] == 'summarize']
problems = []


def receipts():
    out = []
    for base in (manifest['cfg'], manifest['home']):
        for root, _dirs, files in os.walk(base):
            for name in files:
                if name == 'receipt.json':
                    with open(os.path.join(root, name)) as fh:
                        out.append(json.load(fh))
    out.sort(key=lambda r: r['n'])
    return out


if run == 'G1':
    # A hung fork: the budget ends preparation, the compaction runs unmeasured,
    # and the plugin works again afterwards.
    deadline = time.time() + 10
    rs = []
    while time.time() < deadline and len(rs) < 1:
        rs = receipts()
        time.sleep(0.3)
    if not rs:
        problems.append('no receipt after the hung preparation')
    elif rs[0]['status'] != 'UNMEASURED':
        problems.append('receipt status is ' + rs[0]['status'] + ', want UNMEASURED')
    if len(summarizes) < 2:
        problems.append('only ' + str(len(summarizes)) + ' compactions, want two: the plugin must work again after the hung one')
    if not forks:
        problems.append('no fork request at all')
elif run == 'G2':
    # A slow fork that lands after a cancel changes nothing: the map fork ran
    # and was aborted, nothing else was asked, and no compaction ran.
    if summarizes:
        problems.append('a compaction ran although the draft cancelled preparation')
    if len(forks) != 1:
        problems.append(str(len(forks)) + ' fork requests, want exactly the one aborted map fork')
elif run == 'G3':
    # After a typed /compact, no quiz runs before the next turn.
    if not summarizes:
        problems.append('no compaction after the typed /compact')
    else:
        sum_i = summarizes[0]['i']
        quiz_between = [r for r in forks if r['i'] > sum_i and 'not known' in ' '.join(r.get('user_texts', []))]
        if quiz_between:
            problems.append('a quiz ran inside the compaction hook')
elif run == 'G4':
    # fill is the expected percentage of the auto-compaction point.
    with open(os.path.join(manifest['state'], 'debug.log')) as fh:
        debug = fh.read()
    if 'fill 50%' not in debug:
        problems.append('the state line does not show fill 50%')
elif run == 'G5':
    # An audit whose first reply uses the wrong ids retries and restores.
    # The receipt starts UNCHECKED and the audit updates it, so wait for the
    # final status.
    deadline = time.time() + 10
    rs = []
    while time.time() < deadline and not (rs and rs[-1]['status'] != 'UNCHECKED'):
        rs = receipts()
        time.sleep(0.3)
    if not rs:
        problems.append('no receipt after the audit')
    elif rs[-1]['status'] != 'RESTORED':
        problems.append('receipt status is ' + rs[-1]['status'] + ', want RESTORED')
    audit_forks = []
    deadline = time.time() + 10
    while time.time() < deadline and len(audit_forks) < 2:
        with open(os.path.join(manifest['state'], 'api.log')) as fh:
            audit_forks = [r for r in (json.loads(line) for line in fh if line.strip())
                           if r['kind'] == 'fork' and ('p9' in r.get('reply', '') or r.get('sub') == 'audit')]
        if len(audit_forks) < 2:
            time.sleep(0.3)
    if len(audit_forks) < 2 or not any('p9' in r.get('reply', '') for r in audit_forks):
        problems.append(str(len(audit_forks)) + ' audit forks, want the wrong-id reply rejected and retried (>=2)')
elif run == 'G6':
    # /clear during preparation, then a normal cycle: it compacts and records.
    with open(os.path.join(manifest['state'], 'debug.log')) as fh:
        debug = fh.read()
    if 'TIDEMARK: WATCH' not in debug:
        problems.append('the machine never returned to WATCH after /clear')
    if len(summarizes) < 1:
        problems.append('the cycle after /clear never compacted')
    if not receipts():
        problems.append('no receipt after /clear')

elif run == 'G8':
    # A quiz fork that lands after a foreign compaction changed the cycle does
    # nothing: it must not grade, and must not re-queue a quiz either.
    grads = [r for r in records if r['kind'] == 'grader']
    sum_i = [r['i'] for r in summarizes]
    between = [r for r in grads if len(sum_i) >= 2 and sum_i[0] < r['i'] < sum_i[1]]
    if len(between) != 0:
        problems.append(str(len(between)) + ' graders between the two compactions, want none: the late quiz must not grade')

elif run == 'G7':
    # A quiz that never answers ends the cycle unmeasured, and the plugin
    # works again afterwards.
    deadline = time.time() + 10
    rs = []
    while time.time() < deadline and len(rs) < 2:
        rs = receipts()
        time.sleep(0.3)
    if not rs:
        problems.append('no receipt after the stuck quiz')
    else:
        for r in rs:
            if r['status'] != 'UNMEASURED':
                problems.append('receipt status is ' + r['status'] + ', want UNMEASURED')
    if len(summarizes) < 1:
        problems.append('no compaction after the stuck quiz')

if problems:
    print('check-gaps ' + run + ': FAIL: ' + '; '.join(problems))
    sys.exit(1)
print('check-gaps ' + run + ': PASS')
sys.exit(0)