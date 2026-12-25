#!/usr/bin/env python3
"""Check a usagetest run: the usage file's events. Run 1 wants one line per
event of a full automatic cycle and no marker word; run 2 wants the wait to
have ended with why "typing". Exits 0 or 1."""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
path = sys.argv[1] if len(sys.argv) > 1 else os.environ.get('TIDEMARK_MANIFEST', '/tmp/tidemark-session-run.json')
mode = sys.argv[2] if len(sys.argv) > 2 else 'run1'
with open(path) as f:
    manifest = json.load(f)

problems = []

# The usage file lives under the plugin data folder; find it by walking the
# run folders, the same way the receipt checks do.
usage = None
deadline = time.time() + 20
while time.time() < deadline and usage is None:
    for base in (manifest['cfg'], manifest['home']):
        for root, _dirs, files in os.walk(base):
            if not root.endswith('usage'):
                continue
            for name in files:
                if name.endswith('.jsonl'):
                    usage = os.path.join(root, name)
                    break
            if usage:
                break
        if usage:
            break
    if usage is None:
        time.sleep(0.3)
if usage is None:
    problems.append('no usage file found under the run folders')
else:
    with open(usage) as f:
        lines = [json.loads(l) for l in f if l.strip()]
    events = [o.get('event') for o in lines]
    text = open(usage).read()
    if 'ZZMARKER' in text:
        problems.append('the usage file holds the marker word')
    # Every file in both parts' usage folders: /clear starts a new session
    # and a new file, and part 2 is a second session entirely.
    all_lines = []
    dirs = [os.path.dirname(usage)]
    if len(sys.argv) > 3:
        other = sys.argv[3]
        if not os.path.isdir(other):
            other = os.path.join(other, 'cfg', 'plugins', 'data', 'tidemark-inline', 'usage')
        dirs.append(other)
    for d in dirs:
        if not os.path.isdir(d):
            continue
        for name in sorted(os.listdir(d)):
            if name.endswith('.jsonl'):
                with open(os.path.join(d, name)) as fh:
                    all_lines += [json.loads(l) for l in fh if l.strip()]
    lines = all_lines
    manifest = os.path.join(HERE, '..', '..', 'plugin', '.claude-plugin', 'plugin.json')
    with open(manifest) as fh:
        want_version = json.load(fh)['version']
    for o in lines:
        if o.get('pluginVersion') != want_version:
            problems.append('pluginVersion ' + str(o.get('pluginVersion')) + ' != ' + want_version)
            break
    if mode == 'run1':
        for want in ('session_start', 'wait_start', 'wait_end', 'prepare_end',
                     'compact_end', 'quiz_end', 'restore_end', 'audit_end', 'tokens'):
            if want not in events:
                problems.append('missing event ' + want)
        wait_end = next((o for o in lines if o.get('event') == 'wait_end'), None)
        if wait_end and wait_end.get('why') != 'ran':
            problems.append('the automatic wait ended with why ' + str(wait_end.get('why')))
        quiz = next((o for o in lines if o.get('event') == 'quiz_end'), None)
        if not quiz or not quiz.get('ok'):
            problems.append('the quiz was not graded ok')
    elif mode == 'run2':
        wait_end = next((o for o in lines if o.get('event') == 'wait_end'), None)
        if not wait_end:
            problems.append('no wait_end line')
        elif wait_end.get('why') != 'typing':
            problems.append('the wait ended with why ' + str(wait_end.get('why')) + ', want typing')
    else:
        whys = [o.get('why') for o in lines if o.get('event') == 'wait_end']
        if 'esc' not in whys:
            problems.append('no wait_end with why esc')
        # Every session here was watched to its end, or cleared.
        starts = sum(o.get('event') == 'wait_start' for o in lines)
        if starts != len(whys):
            problems.append('%d wait_start, %d wait_end %s' % (starts, len(whys), whys))
        if not any(o.get('event') == 'prepare_end' and o.get('cancelledBy') == 'esc' for o in lines):
            problems.append('no prepare_end cancelled by esc')
        if os.path.exists(os.path.join(os.path.dirname(usage), 'old.jsonl')):
            problems.append('the old usage file was not dropped')

if problems:
    for p in problems:
        print('check-usage: ' + p)
    sys.exit(1)
print('check-usage: ' + mode + ' ok')