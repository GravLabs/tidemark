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
                if name.endswith('.jsonl') and name not in ('old.jsonl', 'recent.jsonl'):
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
    # /clear starts a new session and a new file, so read them all.
    all_lines = []
    folder = os.path.dirname(usage)
    for name in sorted(os.listdir(folder)):
        if name.endswith('.jsonl') and name not in ('old.jsonl', 'recent.jsonl'):
            content = open(os.path.join(folder, name)).read()
            if 'ZZMARKER' in content:
                problems.append('the usage file holds the marker word')
            all_lines += [json.loads(l) for l in content.splitlines() if l.strip()]
    lines = sorted(all_lines, key=lambda o: o.get('at', ''))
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
        if whys != ['esc', 'typing']:
            problems.append('waits ended with %s, want esc and typing' % whys)
        starts = sum(o.get('event') == 'wait_start' for o in lines)
        if starts != len(whys):
            problems.append('%d wait_start, %d wait_end' % (starts, len(whys)))
        ends = [(o.get('ok'), o.get('whyNot'), o.get('cancelledBy')) for o in lines if o.get('event') == 'prepare_end']
        if ends != [(False, 'cancelled', 'esc')]:
            problems.append('preparations ended with %s, want one cancelled by esc' % ends)
        if any(o.get('event') == 'compact_end' for o in lines):
            problems.append('it compacted after Esc')
        if len({o.get('session') for o in lines}) != 2:
            problems.append('want lines of two sessions, before and after /clear')
        left = os.listdir(folder)
        if 'old.jsonl' in left:
            problems.append('the old usage file was not deleted')
        if 'recent.jsonl' not in left:
            problems.append('a recent usage file was deleted')

if problems:
    for p in problems:
        print('check-usage: ' + p)
    sys.exit(1)
print('check-usage: ' + mode + ' ok')