#!/usr/bin/env python3
"""Compare the plugin's score with the truth. Usage: report.py results.jsonl [--detail]"""
import json
import re
import sys
from collections import Counter, defaultdict

from scenarios import build, facts_at
from truth import score, verdict

runs = {}
for path in [a for a in sys.argv[1:] if not a.startswith('--')]:
    with open(path) as f:
        for r in map(json.loads, f):
            runs[(r['engine'], r['scenario'], r['seed'], r['summary'], r['reads'], r['rounds'])] = r  # the latest try counts
detail = '--detail' in sys.argv
mean = lambda xs: sum(xs) / len(xs) if xs else None
show = lambda x: '-' if x is None else f'{x:.0f}'


def named(r, turn, i):
    """The fact behind a hidden question: early results used fact ids, later ones p1, p2, ... in order."""
    facts = facts_at(build(r['scenario'], r['seed'])['facts'], turn)
    ids = [f['id'] for f in facts]
    return i if i in ids else ids[int(i[1:]) - 1]


def truth(r, turn, quiz, known=None):
    """Fixed-rule verdicts for one hidden quiz: fact id -> verdict."""
    s = build(r['scenario'], r['seed'])
    vals = set(s['values'].values())
    facts = {f['id']: f for f in s['facts']}
    if not quiz or not quiz.get('answers'):
        return {}
    said = {named(r, turn, i): a for i, a in quiz['answers'].items()}
    return {i: verdict(facts[i], a, vals) for i, a in said.items() if known is None or i in known}


rows, spots, kinds, agree, invented, odd = [], defaultdict(list), defaultdict(list), Counter(), [], []
for key, r in runs.items():
    facts = {f['id']: f for f in build(r['scenario'], r['seed'])['facts']}
    if r.get('error'):
        odd.append((key, 'ERROR ' + r['error'][:160]))
    for m in r['measured']:
        if m.get('error') or not m.get('compact'):
            continue
        before = truth(r, m['turn'], m.get('hiddenBefore'))
        known = {i for i, v in before.items() if v == 'correct'}
        for i in before.keys() - known:
            odd.append((key, f'not known before: {i}: { {named(r, m["turn"], k): x for k, x in m["hiddenBefore"]["answers"].items()}[i][:110]!r}'))
        after = [truth(r, m['turn'], m.get(f'hiddenAfter{n}'), known) for n in (1, 2)]
        real = [score(list(a.values())) for a in after if a]
        own = [m[f'after{n}']['score'] for n in (1, 2) if m.get(f'after{n}') and m[f'after{n}']['score'] is not None] if m['measured'] else []
        restored = truth(r, m['turn'], m.get('restored'), known)
        rows.append(dict(key=key, round=m['round'], own=mean(own), real=mean(real), ownjump=abs(own[0] - own[1]) if len(own) == 2 else None,
                         realjump=abs(real[0] - real[1]) if len(real) == 2 else None, size=m['compact']['before'], left=m['compact']['after'],
                         measured=m['measured'], tries=len(m['mapProblems']) + 1, bad=len(m['badReplies']), restored=score(list(restored.values())) if restored else None))
        for a, q in zip(after, ('hiddenAfter1', 'hiddenAfter2')):
            for i, v in a.items():
                f = facts[i]
                spots['early middle late'.split()[min(2, 3 * (f['turn'] - 1) // m['turn'])]].append(v)
                kinds[f['kind']].append(v)
                if v == 'wrong':
                    invented.append((key, i, {named(r, m['turn'], k): x for k, x in m[q]['answers'].items()}[i][:130]))
        for q in ('hiddenBefore', 'hiddenAfter1', 'hiddenAfter2'):
            fixed = truth(r, m['turn'], m.get(q))
            said = {named(r, m['turn'], i): a for i, a in ((m.get(q) or {}).get('answers') or {}).items()}
            for g in (m.get(q) or {}).get('grades') or []:
                name = named(r, m['turn'], g['probe'])
                f, v = fixed.get(name), g['verdict']
                if f and f != 'missed':
                    agree['same' if f == v else f'rules say {f}, model says {v}'] += 1
                    if detail and f != v:
                        odd.append((key, f'grading differs on {name}: rules {f}, model {v}: {said[name][:120]!r}'))

print(f'{len(runs)} sessions, {len(rows)} measured compactions\n')
print(f'{"engine":6} {"scenario":15} {"summary":7} {"seed":>4} {"reads":>5} {"round":>5} {"before":>7} {"after":>6} | {"plugin":>6} {"truth":>5} {"gap":>4} | restored')
for x in sorted(rows, key=lambda x: (x['key'], x['round'])):
    e, name, seed, summ, reads, _ = x['key']
    gap = None if x['own'] is None or x['real'] is None else x['own'] - x['real']
    note = '' if x['measured'] else '  not measured'
    print(f'{e:6} {name:15} {summ:7} {seed:4} {reads:5} {x["round"]:>5} {x["size"]:7} {x["left"]:6} | {show(x["own"]):>6} {show(x["real"]):>5} {show(gap):>4} | {show(x["restored"])}{note}')

print()
for e in sorted({x['key'][0] for x in rows}):
    both = [x for x in rows if x['key'][0] == e and x['own'] is not None and x['real'] is not None]
    print(f'== {e}')
    for summ in ('normal', 'brief', 'poor'):
        g = [x for x in both if x['key'][3] == summ]
        if g:
            print(f'  {summ:7} n={len(g):2}  plugin {mean([x["own"] for x in g]):.0f}, truth {mean([x["real"] for x in g]):.0f}, average gap {mean([x["own"] - x["real"] for x in g]):+.0f}')
    if len(both) > 2:
        a, b = [x['own'] for x in both], [x['real'] for x in both]
        ma, mb = mean(a), mean(b)
        sa, sb = sum((p - ma) ** 2 for p in a) ** .5, sum((q - mb) ** 2 for q in b) ** .5
        if sa and sb:
            print(f'  correlation {sum((p - ma) * (q - mb) for p, q in zip(a, b)) / sa / sb:.2f} over {len(both)} compactions; typical distance {mean([abs(p - q) for p, q in zip(a, b)]):.0f} points')
    print(f'  missed alarms (truth under 70, plugin 90 or more): {sum(x["real"] < 70 and x["own"] >= 90 for x in both)}')
    print(f'  false alarms (truth 95 or more, plugin under 80): {sum(x["real"] >= 95 and x["own"] < 80 for x in both)}')
    mine = [x for x in rows if x['key'][0] == e]
    print(f'  not measured: {sum(not x["measured"] for x in mine)} of {len(mine)}; maps needing a second try: {sum(x["tries"] > 1 for x in mine)}; unreadable replies: {sum(x["bad"] for x in mine)}')
    j = [x['ownjump'] for x in mine if x['ownjump'] is not None]
    if j:
        print(f'  same quiz asked twice: differs by {mean(j):.0f} on average, {max(j)} at most')
    rs = [x for x in mine if x['restored'] is not None]
    if rs:
        print(f'  after putting lost items back: truth {mean([x["real"] for x in rs]):.0f} -> {mean([x["restored"] for x in rs]):.0f} (n={len(rs)})')

print('\nTruth by position in the conversation:', ', '.join(f'{k} {score(spots[k])}' for k in ('early', 'middle', 'late') if spots[k]))
print('Truth by kind:', ', '.join(f'{k} {score(v)}' for k, v in sorted(kinds.items(), key=lambda kv: score(kv[1]))))
n = sum(agree.values())
if n:
    print(f'Model grader against the fixed rules: same on {100 * agree["same"] / n:.0f}% of {n} answers;', dict((k, v) for k, v in agree.most_common() if k != 'same'))
print(f'Wrong answers instead of "not known": {len(invented)} of {sum(map(len, kinds.values()))}')
for k, i, a in invented[:40 if detail else 12]:
    print('  ', k[1], k[3], i, '->', repr(a))
if odd:
    print('\nLook at these:')
    for k, t in odd if detail else odd[:15]:
        print('  ', k[0], k[1], k[3], f'seed {k[2]}:', t)
