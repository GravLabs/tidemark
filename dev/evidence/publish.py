#!/usr/bin/env python3
"""Write results.json: the scores of every session, without any text of the data sets or of the sessions.

  uv run --with pyarrow python publish.py CODING-1.jsonl CODING-2.jsonl CHATS.jsonl"""
import json
import os
import random
import sys
from collections import defaultdict

import chats
import report

HERE = os.path.dirname(os.path.abspath(__file__))


def coding(path):
    rows = [r for r in chats.load(path) if r['arm'] in report.ARMS and not r.get('error')]
    # The repeat of one task was begun and not finished.
    runs = defaultdict(dict)
    for r in rows:
        runs[r['task'], r['repeat']][r['arm']] = r
    runs = {k: v for k, v in runs.items() if set(v) == set(report.ARMS)}
    out = dict(sessions=[dict(task=t.removeprefix('theme_'), way=arm, points=round(report.worth(r, report.split(t, r)), 1), compactions=len(r['compactions']) if 'compactions' in r else int('compact' in r),
                              failedRequests=sum(x['end'] != 'answer' for x in r['turns']), seconds=r['seconds'],
                              tests={n: [s.get('passed'), s.get('total')] for n, s in r['scores'].items()}) for (t, _), v in sorted(runs.items()) for arm, r in v.items()])
    for name, a, b in (('cost', 'plain', 'full'), ('gain', 'tidemark', 'plain')):
        per, _ = report.compare(runs, a, b)
        d = list(per.values())
        out[name] = [round(x, 1) for x in (report.mean(d), *report.interval(d))]
        worst = max(per, key=lambda t: abs(per[t]))
        out[name + 'WithoutBiggest'] = [worst.removeprefix('theme_'), round(report.mean(v for t, v in per.items() if t != worst), 1)]
    out['tasks'] = len(runs)
    out['means'] = {arm: round(report.mean(report.worth(v[arm], report.split(t, v[arm])) for (t, _), v in runs.items()), 1) for arm in report.ARMS}
    return out


def chat(path):
    rows = chats.load(path)
    ps = list(chats.points(rows, chats.load(path + '.judged')))
    out = dict(sessions=len(rows), broken=sum(bool(r.get('error')) for r in rows), sets={}, answers=[dict(set=s, kind=k, chat=c, repeat=n, way=arm, question=q[1], points=round(p, 1)) for s, k, c, n, arm, q, p in ps])
    groups = {s: (lambda x, k, s=s: x == s) for s in chats.SETS} | {f'{s}/{k}': (lambda x, y, s=s, k=k: (x, y) == (s, k)) for s, k in sorted({p[:2] for p in ps})}
    for name, chosen in groups.items():
        d = dict(means={arm: round(report.mean(report.mean(v) for v in chats._by_chat(ps, arm, chosen).values()), 1) for arm in report.ARMS})
        for what, a, b in (('cost', 'plain', 'full'), ('gain', 'tidemark', 'plain')):
            x = chats.differences(ps, a, b, chosen)
            d[what] = [round(v, 1) for v in (report.mean(x), *report.interval(x))]
        out['sets'][name] = d
    for what, a, b in (('cost', 'plain', 'full'), ('gain', 'tidemark', 'plain')):
        parts = [chats.differences(ps, a, b, lambda s, k, name=n: s == name) for n in chats.SETS]
        r = random.Random(1)
        means = sorted(report.mean(report.mean(r.choices(p, k=len(p))) for p in parts) for _ in range(10000))
        out[what] = [round(v, 1) for v in (report.mean(report.mean(p) for p in parts), means[250], means[9750])]
    return out


def main():
    one, two, three = sys.argv[1:]
    d = dict(tidemark='0.1.2', claudeCode='2.1.357', model='Qwen4 35B-A3B, 8-bit, local', codingOneCompaction=coding(one), codingManyCompactions=coding(two), chats=chat(three))
    with open(os.path.join(HERE, 'results.json'), 'w') as f:
        json.dump(d, f, indent=None, separators=(',', ':'))
        f.write('\n')
    for k in ('codingOneCompaction', 'codingManyCompactions', 'chats'):
        print(k, {x: v for x, v in d[k].items() if x not in ('sessions', 'answers', 'sets') or isinstance(v, int)})
    print({k: v for k, v in d['chats']['sets'].items() if '/' not in k})


if __name__ == '__main__':
    main()
