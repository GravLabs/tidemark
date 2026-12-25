#!/usr/bin/env python3
"""Record the README's demo: a real Claude Code session with TIDEMARK loaded and
scripted model replies, so that one item is lost and put back.

Writes demo.cast (asciinema). Turn it into a GIF with:
  docker run --rm -v "$PWD:/data" ghcr.io/asciinema/agg demo.cast demo.gif
"""
import json
import os
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
SESSION = os.path.join(HERE, '..', 'session', 'session.py')
MANIFEST = os.path.join(HERE, '.manifest-demo.json')
ENV = dict(os.environ, TIDEMARK_MANIFEST=MANIFEST)
COLS, ROWS = 92, 24
OUT = sys.argv[1] if len(sys.argv) > 1 else 'demo.cast'

ITEMS = [
    ('goal', 'model', 'What are we building?', 'a monthly invoice export for finance', 'Build the monthly invoice export for finance'),
    ('decision', 'model', 'Which file format was chosen, and why?', 'CSV, because Ledgerly imports it', 'Format: CSV, because Ledgerly imports it'),
    ('ruled_out', 'model', 'What was ruled out for writing the file, and why?', 'streaming, because Ledgerly needs the row count first',
     'Ruled out streaming the file: Ledgerly needs the row count on the first line'),
    ('reference', 'exact', 'Which ticket is this?', 'PAY-482', 'Ticket PAY-482'),
    ('next_step', 'model', 'What is the next step?', 'test half-cent rounding', 'Next: test half-cent rounding'),
]
ids = ['p%d' % (i + 1) for i in range(len(ITEMS))]


def answers(lost=()):
    return json.dumps({'answers': [{'id': p, 'answer': 'not known' if p in lost else it[3]} for p, it in zip(ids, ITEMS)]})


REPLIES = {
    'delayMs': 1200,
    'turnDelayMs': 900,
    'map': json.dumps({
        'entries': [{'id': 'e' + p[1:], 'kind': it[0], 'text': it[4]} for p, it in zip(ids, ITEMS)],
        'probes': [{'id': p, 'entry': 'e' + p[1:], 'kind': it[0], 'grade': it[1], 'question': it[2], 'expected': it[3]} for p, it in zip(ids, ITEMS)],
    }),
    'quizBefore': answers(),
    'quizAfter': {'1': answers(lost=('p3',))},
    'grader': {'default': json.dumps({'grades': [{'id': p, 'verdict': 'correct'} for p in ids]})},
    'audit': {'default': json.dumps({'answers': [{'id': 'p3', 'answer': ITEMS[2][3]}]})},
    'tokensBefore': 20000, 'tokensAfter': 5000,
}
TALK = [
    ('Finance needs a monthly invoice export. They import it into Ledgerly. Ticket PAY-482.',
     'CSV fits best, because Ledgerly imports it directly. I also looked at streaming the file and ruled it out: '
     'Ledgerly needs the row count on the first line, so the export has to be complete before we write it.'),
    ('Agreed. What is next?', 'Next I will test half-cent rounding, then wire up the export.'),
]
AFTER = ('Can we stream the file instead?',
         'We ruled that out: Ledgerly needs the row count on the first line, so the export has to be complete before we write it.')


def s(*args):
    return subprocess.run([sys.executable, SESSION, *args], env=ENV, capture_output=True, text=True, check=True).stdout


def tmux(*args):
    env = {k: v for k, v in os.environ.items() if k != 'TMUX'}
    return subprocess.run(['tmux', '-L', NAME, *args], env=env, capture_output=True, text=True).stdout


def screen():
    return tmux('capture-pane', '-e', '-p', '-t', 's')


def wait_for(text, seconds=60):
    end = time.time() + seconds
    while time.time() < end:
        if text in tmux('capture-pane', '-p', '-t', 's'):
            return
        time.sleep(0.1)
    raise SystemExit('never on screen: ' + text)


def type_slowly(text):
    for ch in text:
        tmux('send-keys', '-t', 's', '-l', ch)
        time.sleep(0.028)
    time.sleep(0.5)
    tmux('send-keys', '-t', 's', 'Enter')


def tidy(lines):
    """Leave out Claude Code's own start-up notice, and keep the prompt box where it is."""
    kept = [l for l in lines if '▎' not in l and 'more notice hidden' not in l]
    box = next((i for i in range(len(kept) - 1, -1, -1) if '────' in kept[i]), len(kept))
    box = next((i for i in range(box - 1, -1, -1) if '────' in kept[i]), box)
    return kept[:box] + [''] * (ROWS - len(kept)) + kept[box:]


frames, recording = [], threading.Event()


def film():
    while recording.is_set():
        f = screen()
        if not frames or frames[-1][1] != f:
            frames.append((time.time(), f))
        time.sleep(0.08)


try:
    s('start')
    NAME = json.load(open(MANIFEST))['tmux']
    tmux('resize-window', '-t', 's', '-x', str(COLS), '-y', str(ROWS))
    s('set-tokens', '20000')
    say = lambda reply: s('set-replies', json.dumps(dict(REPLIES, turn=reply)))
    say(TALK[0][1])
    time.sleep(1)
    recording.set()
    camera = threading.Thread(target=film)
    camera.start()
    type_slowly(TALK[0][0])
    wait_for('before we write it')
    time.sleep(2.5)
    s('set-tokens', '305000')
    say(TALK[1][1])
    type_slowly(TALK[1][0])
    wait_for('compacting in')
    s('set-tokens', '9000')
    wait_for('Put back 1 item', 90)
    time.sleep(3.5)
    say(AFTER[1])
    type_slowly(AFTER[0])
    time.sleep(1)
    wait_for('We ruled that out')
    time.sleep(4)
    recording.clear()
    camera.join()
finally:
    recording.clear()
    subprocess.run([sys.executable, SESSION, 'stop'], env=ENV, capture_output=True)
    if os.path.exists(MANIFEST):
        os.remove(MANIFEST)

# The countdown is 20 seconds; show it four times as fast.
with open(OUT, 'w') as f:
    f.write(json.dumps({'version': 2, 'width': COLS, 'height': ROWS, 'env': {'TERM': 'xterm-256color'}}) + '\n')
    at, last = 0.0, frames[0][0]
    for i, (when, text) in enumerate(frames):
        gap = when - last
        if i and 'compacting in' in frames[i - 1][1]:
            gap /= 4
        at += min(gap, 3.0)
        last = when
        lines = tidy(text.rstrip('\n').split('\n')[:ROWS])
        f.write(json.dumps([round(at, 3), 'o', '\x1b[H\x1b[2J\x1b[?25l' + '\r\n'.join(lines)]) + '\n')
    f.write(json.dumps([round(at + 2, 3), 'o', '']) + '\n')
print(len(frames), 'frames,', round(at), 'seconds')
