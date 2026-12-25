#!/usr/bin/env python3
"""Compact very large sessions, with and without TIDEMARK, and count what they cost. See README.md.

  large.py plan --engine cloud --size 950000                          what it would cost, nothing is run
  large.py run --engine local --size 100000 250000 --out r.jsonl      one session at a time
  large.py run --engine cloud --size 950000 --max-usd 12 --out r.jsonl
  large.py report r.jsonl"""
import argparse
import itertools
import json
import os
import re
import subprocess
import sys
import time
from collections import Counter

import huge
import run
from instructions import OURS, mean
from truth import score, verdict

# Claude Code's own compaction, and the same session with TIDEMARK.
ARMS = {'default': dict(instructions='', bare=True), 'tidemark': dict(instructions=OURS, restore=True)}
# Instructions alone, to find better ones.
FINDINGS = ' Keep every finding made along the way too, in a list, each with its file and exact value, even when nobody acted on it.'
WORDINGS = {
    'ours': OURS,
    'findings': OURS + FINDINGS,
    'only-findings': FINDINGS.strip(),
    'before-0.1.2': OURS.replace(' Copy names, numbers, file paths, commands and table rows exactly.', ''),
    'sections': 'Write these sections: Goal. Rules the user set. Decisions and why. Ruled out and why. Findings along the way, each with its file and exact value, even when '
                'nobody acted on it. Exact values: names, numbers, paths, commands, tables. Open questions. Next step.',
}
ARMS.update({k: dict(instructions=v, bare=True) for k, v in WORDINGS.items()})
# US dollars for a million tokens, Sonnet 5.6, 2026-12-25: https://platform.claude.com/docs/en/about-claude/pricing
# Claude Code may keep its cache for an hour, so writes count at that higher price.
PRICE = dict(input=2.0, write=4.0, cached=0.10, output=10.0)
# Requests over the whole session before the compaction: the questions in four parts, and for TIDEMARK the map and its answers.
READS = {arm: 8 if arm == 'tidemark' else 5 for arm in ARMS}


def dollars(input=0, write=0, cached=0, output=0):
    return (input * PRICE['input'] + write * PRICE['write'] + cached * PRICE['cached'] + output * PRICE['output']) / 1e6


# How many tokens Sonnet 5.6 counts for one of ours in huge.py, measured.
REAL = 1.2


def expected(size, arm):
    """What one session should cost, and the most it could: when nothing is ever read from the cache."""
    size = int(size * REAL)
    small = dict(write=30_000, output=40_000)
    return dollars(write=size + small['write'], cached=size * READS[arm], output=small['output']), dollars(write=(size + small['write']) * (READS[arm] + 1), output=small['output'])


def spent(calls):
    total = {k: sum(c.get(k) or 0 for c in calls) for k in PRICE}
    total['input'] -= total['cached'] + total['write']  # there it is the whole prompt
    return dollars(**total)


def play(engine, size, seed, arm, commit):
    out = dict(engine=engine, size=size, seed=seed, arm=arm, plugin=commit)
    session, info, facts, began = None, {}, [], time.time()

    def resume(cfg, proj):
        folder = os.path.join(cfg, 'projects', re.sub(r'[^A-Za-z0-9]', '-', proj))
        info['folder'] = folder
        sid, s, about = huge.write(folder, proj, size, seed, '2.1.357', 'claude-sonnet-5-6')
        facts.extend(s['facts'])
        info.update(about)
        return sid
    try:
        session = run.Session(engine, 'large', seed, 0, commit, resume)
        # A resumed session has nothing to ask on the side about until it has answered once.
        session.turn('Back again. Reply with just OK.', limit=1500)
        hidden = run.hidden(facts)
        r = session.trial('1', dict(hidden=hidden, once=True, perRequest=run.PER_REQUEST[engine], maxFresh=int(size * REAL) + 60_000 if engine == 'cloud' else 0, **ARMS[arm]), limit=5400)
        out.update(calls=[{k: v for k, v in c.items() if k != 'text'} for c in r.get('calls', [])], model=r.get('model'), compact=r.get('compact'), measured=r.get('measured'),
                   note=r.get('note'), own=(r.get('after1') or {}).get('score'), problems=r.get('badReplies', []) + r.get('mapProblems', []), skipped=r.get('skipped', 0))
        if not r.get('measured') and not ARMS[arm].get('bare'):
            # Why there is no map: worth seeing in full.
            out['replies'] = [c['text'] for c in r.get('calls', []) if c['tag'] == 'map']
            out['dropped'] = r.get('dropped')
        if r.get('map'):
            out['map'] = dict(entries=Counter(e['kind'] for e in r['map']['entries']), asked=Counter(p['kind'] for p in r['map']['probes']), kept=len(r.get('kept') or []), dropped=[d['reason'] for d in r.get('dropped', [])], findings=r.get('findings'))
        if r.get('error'):
            raise RuntimeError(r['error'])
        quizzes = {'before': r['hiddenBefore'], 'after': r['hiddenAfter1']}
        if r.get('note'):
            session.turn('Thanks. Reply with just OK.')
            again = session.trial('1-restored', dict(hidden=hidden, only=True, perRequest=run.PER_REQUEST[engine]))
            quizzes['restored'] = again['hiddenRestored']
            out['calls'] += [{k: v for k, v in c.items() if k != 'text'} for c in again.get('calls', [])]
        out['groups'] = [f['group'] for f in facts]
        for name, q in quizzes.items():
            if q['answers'] is None:
                raise RuntimeError(f'no answers to the questions {name}')
            a = q['answers']
            out[name] = [verdict(f, a.get(f'p{i}', ''), f['values']) for i, f in enumerate(facts, 1)]
    except Exception as e:
        out['error'] = str(e)[:400]
    finally:
        if session:
            session.close(False)
        # A cloud session is written to the person's own folder of sessions; take out ours, and only ours.
        folder = info.get('folder', '')
        if engine == 'cloud' and re.search(r'/projects/-tmp-tidemark-trial-[A-Za-z0-9-]+$', folder):
            subprocess.run(['rm', '-r', '--', folder], capture_output=True)
    out.update(seconds=round(time.time() - began), estimate=info.get('estimate'))
    if engine == 'cloud':
        # Not among the counted requests: the first turn, which stores the session, and the compaction, one more read with its summary.
        real = (out.get('compact') or {}).get('before') or int(size * REAL)
        out['usd'] = round(spent(out.get('calls', [])) + dollars(write=real, cached=real, output=6000), 2)
    return out


def kept(r, quiz, findings):
    """Points for what the person said, or for the findings along the way."""
    return score([v for v, g in zip(r[quiz], r['groups']) if (g == 'finding') == findings]) if r.get(quiz) else None


def report(path):
    rows = [json.loads(l) for l in open(path)]
    print(f'{"engine":7} {"session":>9} {"arm":13} {"n":>2} {"before":>7} {"after":>6} {"repaired":>9} {"findings: before/after/repaired":>32} {"own score":>10} {"early/middle/late":>18} {"compaction":>11} {"in all":>7} {"cost":>7}')
    ok = [r for r in rows if not r.get('error')]
    for k in dict.fromkeys((r['engine'], r['size'], r['arm']) for r in ok):
        rs = [r for r in ok if (r['engine'], r['size'], r['arm']) == k]
        third = [round(mean([score(r['after'][len(r['after']) * i // 3:len(r['after']) * (i + 1) // 3]) for r in rs])) for i in range(3)]
        real = mean([r['compact']['before'] for r in rs])
        cell = lambda v, w, p=1: f'{v:>{w}.{p}f}' if v is not None else ' ' * (w - 1) + '-'
        print(f"{k[0]:7} {round(real):>9,} {k[2]:13} {len(rs):>2} {cell(mean([kept(r, 'before', False) for r in rs]), 7)} {cell(mean([kept(r, 'after', False) for r in rs]), 6)} "
              f"{cell(mean([kept(r, 'restored', False) for r in rs]), 9)} {'/'.join(cell(mean([kept(r, q, True) for r in rs]), 1, 0).strip() for q in ('before', 'after', 'restored')):>32} {cell(mean([r['own'] for r in rs]), 10, 0)} {'/'.join(map(str, third)):>18} "
              f"{cell(mean([r['compact'].get('ms', 0) / 1000 for r in rs]), 10, 0)}s {cell(mean([r['seconds'] for r in rs]), 6, 0)}s " + (f"${mean([r['usd'] for r in rs]):>6.2f}" if 'usd' in rs[0] else '      -'))
    for r in rows:
        if r.get('error'):
            print('failed:', r['engine'], r['size'], r['arm'], r['error'][:200])
    if any('usd' in r for r in rows):
        print(f"cost of all cloud sessions at list prices: ${sum(r.get('usd', 0) for r in rows):.2f}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest='what', required=True)
    for what in ('plan', 'run'):
        a = s.add_parser(what)
        a.add_argument('--engine', choices=['local', 'cloud'], required=True)
        a.add_argument('--size', nargs='+', type=int, required=True)
        a.add_argument('--seed', nargs='*', type=int, default=[0])
        a.add_argument('--arm', nargs='*', default=['default', 'tidemark'], choices=list(ARMS))
        a.add_argument('--commit', default='HEAD')
        a.add_argument('--max-usd', type=float, default=0, help='the most all cloud sessions in the results file may cost together')
        a.add_argument('--out', required=what == 'run')
    s.add_parser('report').add_argument('file')
    a = p.parse_args()
    if a.what == 'report':
        return report(a.file)
    jobs = list(itertools.product(a.size, a.seed, a.arm))
    done, paid = set(), 0.0
    if a.out and os.path.exists(a.out):
        rows = [json.loads(l) for l in open(a.out)]
        done = {(r['size'], r['seed'], r['arm']) for r in rows if not r.get('error') and r['engine'] == a.engine}
        paid = sum(r.get('usd', 0) for r in rows)
    jobs = [j for j in jobs if j not in done]
    if a.engine == 'cloud':
        costs = [expected(size, arm) for size, _, arm in jobs]
        print(f'{len(jobs)} sessions: about ${sum(c[0] for c in costs):.2f}, at the very most ${sum(c[1] for c in costs):.2f}; already spent ${paid:.2f}')
    if a.what == 'plan':
        return 0
    commit = subprocess.run(['git', '-C', run.REPO, 'rev-parse', '--short', a.commit], capture_output=True, text=True, check=True).stdout.strip()
    for size, seed, arm in jobs:
        if a.engine == 'cloud' and paid + expected(size, arm)[0] * 1.5 > a.max_usd:
            print(f'stopped: ${paid:.2f} spent, and the next session could pass the limit of ${a.max_usd:.2f}')
            return 3
        r = play(a.engine, size, seed, arm, commit)
        with open(a.out, 'a') as f:
            f.write(json.dumps(r) + '\n')
        paid += r.get('usd', 0)
        print(a.engine, size, seed, arm, f"{r['seconds']}s", f"${r['usd']:.2f}" if 'usd' in r else '', 'ERROR ' + r['error'][:200] if r.get('error') else 'ok', flush=True)
        # Without the cache a session costs many times as much: look before going on.
        if a.engine == 'cloud' and r.get('usd', 0) > expected(size, arm)[0] * 2:
            print('stopped: that cost more than twice what was expected')
            return 3
    return 0


if __name__ == '__main__':
    sys.exit(main())
