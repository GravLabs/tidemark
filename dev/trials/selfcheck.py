#!/usr/bin/env python3
"""Check the suite itself: every hidden question is answerable, fair and gradable. No model needed. Exits 0 or 1."""
import sys

from scenarios import SCENARIOS, build, facts_at
from truth import has, verdict

KINDS = {'goal', 'decision', 'ruled_out', 'next_step', 'reference', 'open_question'}
problems = []
count = 0
for name in SCENARIOS:
    texts = set()
    for seed in range(9):
        s = build(name, seed)
        vals = set(s['values'].values())
        texts.add('\n'.join(s['turns']))
        ids = [f['id'] for f in s['facts']]

        def bad(f, what):
            problems.append(f'{name} seed {seed} {f["id"]}: {what}')

        if len(set(ids)) != len(ids):
            problems.append(f'{name}: duplicate fact ids')
        if any('{' + k + '}' in t for k in s['values'] for t in s['turns']):
            problems.append(f'{name}: a value was not filled in')
        for f in s['facts']:
            count += 1
            said = ' '.join(s['turns'][:f['turn']])
            here = s['turns'][f['turn'] - 1]
            if f['kind'] not in KINDS:
                bad(f, 'unknown kind')
            if verdict(f, f['expected'], vals) != 'correct':
                bad(f, 'the expected answer is not graded correct')
            if verdict(f, 'not known', vals) != 'missed' or verdict(f, 'Something else entirely.', vals) != 'wrong':
                bad(f, 'a missing or unrelated answer is not graded as such')
            for v in vals:
                if v in f['expected'] and v not in said:
                    bad(f, f'{v} was never said')
            if all(has(f['question'], m, vals) for m in f['must']):
                bad(f, 'the question gives the answer away')
            if f['old']:
                if f['old'] not in said:
                    bad(f, 'the old value was never said')
                if verdict(f, f['old'], vals) == 'correct':
                    bad(f, 'the old value is graded correct')
            if f['until'] and f['until'] <= f['turn']:
                bad(f, 'replaced before it was said')
        n = len(s['turns'])
        for t in range(1, n + 1):
            q = [f['question'] for f in facts_at(s['facts'], t)]
            if len(set(q)) != len(q):
                problems.append(f'{name}: two current facts share a question at turn {t}')
        if name != 'little-to-lose':
            now = facts_at(s['facts'], n)
            missing = {'goal', 'next_step', 'open_question', 'decision'} - {f['kind'] for f in now}
            if missing or len(now) < 8:
                problems.append(f'{name}: {len(now)} facts, missing {missing}')
            thirds = {min(2, 3 * (f['turn'] - 1) // n) for f in now}
            if len(thirds) < 3:
                problems.append(f'{name}: no facts in some part of the conversation')
    if len(texts) < 3:
        problems.append(f'{name}: seeds give fewer than 3 versions')
for p in sorted(set(problems)):
    print('PROBLEM', p)
print(f'{len(SCENARIOS)} scenarios, {sum(len(s["facts"]) for s in SCENARIOS.values())} facts, {count} checks over 9 seeds, {len(set(problems))} problems')
sys.exit(1 if problems else 0)
