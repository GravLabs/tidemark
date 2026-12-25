#!/usr/bin/env python3
"""Compare compaction instructions on dense conversations, against Claude Code's own compaction. See README.md.

  instructions.py run --engine cloud --out r.jsonl [--seed 0 1 2 3] [--jobs 4]
  instructions.py report r.jsonl"""
import argparse
import itertools
import json
import os
import random
import re
import statistics
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from threading import Lock

import run
from dense import DENSE, build
from truth import score, verdict

# The plugin's own words, from its source.
with open(os.path.join(run.REPO, 'plugin/src/instructions.ts')) as f:
    OURS = re.search(r"const OURS = '(.*)'", f.read()).group(1)
SETS = {
    'default': '',
    'ours': OURS,
    'before 0.1.2': OURS.replace(' Copy names, numbers, file paths, commands and table rows exactly.', ''),
    'ours+also': OURS + ' Also keep: {also}.',
    'sections': 'Write these sections: Goal. Rules the user set. Decisions and why. Ruled out and why. Exact values, copied word for word: '
                'names, numbers, paths, commands, tables. Open questions. Next step.',
    'short': 'Write at most 150 words in total.',
}
# With TIDEMARK's repair, for the first two.
SETS.update({'default+T': SETS['default'], 'ours+T': SETS['ours']})
ROUNDS = 3
# Other work between the compactions, so that the facts grow old.
WORK = ['Read logs/part-{a}.log and tell me in one sentence which service looks busiest.',
        'Name three things that usually make a log hard to search. One line.',
        'Read logs/part-{b}.log and tell me in one sentence whether anything looks slow.',
        'Suggest a name for a small script that sums the took= values. Just the name.']


def play(engine, name, seed, kind, commit):
    s = build(name, seed)
    out = dict(engine=engine, scenario=name, seed=seed, set=kind, plugin=commit)
    began, session = time.time(), None
    try:
        session = run.Session(engine, name, seed, 6, commit)
        for path, text in s['files'].items():
            p = os.path.join(session.proj, path)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, 'w') as f:
                f.write(text)
        for i, text in enumerate(s['turns'], 1):
            session.turn(text)
            half = len(s['turns']) // 3
            if i in (half, 2 * half):
                session.turn(f'Before we go on, read logs/part-{i // half}.log and tell me in one sentence which service looks busiest.')
        # Files can be read again; what counts is what the session knows.
        hidden = run.hidden(s['facts'])
        repair = kind.endswith('+T')
        out['rounds'] = []
        for n in range(1, ROUNDS + 1):
            if n > 1:
                for text in WORK:
                    session.turn(text.format(a=2 * n - 1, b=2 * n))
            r = session.trial(str(n), limit=900, ask=dict(hidden=hidden, instructions=SETS[kind].format(also=s['also']), restore=repair, bare=not repair, perRequest=run.PER_REQUEST[engine]))
            if r.get('error'):
                raise RuntimeError(r['error'])
            keep = {k: r.get(k) for k in ('compact', 'hiddenBefore', 'hiddenAfter1', 'hiddenAfter2', 'measured', 'note')}
            if r.get('note'):
                session.turn('Thanks. Reply with just OK.')
                keep['hiddenRestored'] = session.trial(f'{n}-restored', dict(hidden=hidden, only=True, perRequest=run.PER_REQUEST[engine])).get('hiddenRestored')
            out['rounds'].append(keep)
            out['model'] = r.get('model')
    except Exception as e:
        out['error'] = str(e)
    finally:
        if session:
            session.close(False)
    out['seconds'] = round(time.time() - began)
    return out


def verdicts(r, quiz):
    a = (r.get(quiz) or {}).get('answers')
    if a is None:
        return None
    facts = build(r['scenario'], r['seed'])['facts']
    return [(f['group'], verdict(f, a.get(f'p{i}', ''), f.get('values', ()))) for i, f in enumerate(facts, 1)]


def mean(v):
    v = [x for x in v if x is not None]
    return statistics.mean(v) if v else None


def spread(pairs):
    """A 95% range for the mean of paired differences, by resampling conversations."""
    r = random.Random(0)
    m = sorted(mean([r.choice(pairs) for _ in pairs]) for _ in range(4000))
    return m[100], m[3899]


def knows(facts_of, r):
    """What the session knows after a round: with a note, after the note; else the mean of two quizzes."""
    quizzes = ['hiddenRestored'] if r.get('hiddenRestored') else ['hiddenAfter1', 'hiddenAfter2']
    return [v for v in (verdicts(dict(facts_of, **r), q) for q in quizzes) if v]


def report(path):
    rows = [json.loads(l) for l in open(path)]
    bad = [r for r in rows if r.get('error')]
    rows = [r for r in rows if not r.get('error')]
    print(f"{len(rows)} sessions, {len(bad)} failed; model {', '.join(sorted({r['model'] for r in rows}))}")
    for r in bad:
        print('  failed:', r['scenario'], r['seed'], r['set'], r['error'][:100])
    by = {}
    for r in rows:
        rounds = [mean([score([v for _, v in q]) for q in knows(r, x)]) for x in r['rounds']]
        by.setdefault(r['set'], {})[(r['scenario'], r['seed'])] = dict(
            before=score([v for _, v in verdicts(dict(r, **r['rounds'][0]), 'hiddenBefore')]), rounds=rounds,
            tokens=mean([len(x['compact']['summary'] or '') / 4 for x in r['rounds']]), seconds=mean([(x['compact'].get('ms') or 0) / 1000 for x in r['rounds']]),
            groups=[v for q in knows(r, r['rounds'][-1]) for v in q], notes=sum(bool(x.get('note')) for x in r['rounds']))
    order = [k for k in SETS if k in by]
    base = by.get('default', {})
    print(f"\n{'':12} {'n':>3} {'start':>6}" + ''.join(f'{"after " + str(i):>8}' for i in range(1, ROUNDS + 1)) + f"{'summary':>9} {'time':>6} {'notes':>6}   last round against default (95% range)")
    for k in order:
        c = list(by[k].values())
        d = [by[k][x]['rounds'][-1] - base[x]['rounds'][-1] for x in by[k] if x in base]
        diff = '' if k == 'default' or not d else '{:+.1f} ({:+.1f} to {:+.1f})'.format(mean(d), *spread(d))
        print(f"{k:12} {len(c):>3} {mean([x['before'] for x in c]):>6.0f}" + ''.join(f"{mean([x['rounds'][i] for x in c]):>8.1f}" for i in range(ROUNDS))
              + f"{mean([x['tokens'] for x in c]):>9.0f} {mean([x['seconds'] for x in c]):>5.0f}s {sum(x['notes'] for x in c):>6}   {diff}")
    groups = list(dict.fromkeys(g for k in order for x in by[k].values() for g, _ in x['groups']))
    print(f'\nkept after {ROUNDS} compactions, by kind of fact\n' + ' ' * 12 + ''.join(f'{g:>10}' for g in groups))
    for k in order:
        print(f'{k:12}' + ''.join(f"{score([v for x in by[k].values() for h, v in x['groups'] if h == g]):>10}" for g in groups))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest='what', required=True)
    a = s.add_parser('run')
    a.add_argument('--engine', choices=['local', 'cloud'], required=True)
    a.add_argument('--seed', nargs='*', type=int, default=[0, 1, 2, 3])
    a.add_argument('--scenario', nargs='*', default=list(DENSE), choices=[*DENSE, 'long'])
    a.add_argument('--set', nargs='*', default=list(SETS), choices=list(SETS))
    a.add_argument('--jobs', type=int, default=1)
    a.add_argument('--commit', default='HEAD')
    a.add_argument('--out', required=True)
    s.add_parser('report').add_argument('file')
    a = p.parse_args()
    if a.what == 'report':
        return report(a.file)
    done = set()
    if os.path.exists(a.out):
        done = {(r['engine'], r['scenario'], r['seed'], r['set']) for r in map(json.loads, open(a.out)) if not r.get('error')}
    commit = subprocess.run(['git', '-C', run.REPO, 'rev-parse', '--short', a.commit], capture_output=True, text=True, check=True).stdout.strip()
    lock = Lock()

    def one(job):
        r = play(a.engine, *job, commit)
        with lock:
            with open(a.out, 'a') as f:
                f.write(json.dumps(r) + '\n')
            print(*job, f"{r['seconds']}s", 'ERROR ' + r['error'][:200] if r.get('error') else 'ok', flush=True)
    # Every set for one conversation before the next, so a run that stops early still compares like with like.
    jobs = [j for j in itertools.product(a.scenario, a.seed, a.set) if (a.engine, *j) not in done]
    jobs.sort(key=lambda j: j[1])
    with ThreadPoolExecutor(a.jobs) as ex:
        list(ex.map(one, jobs))


if __name__ == '__main__':
    sys.exit(main())
