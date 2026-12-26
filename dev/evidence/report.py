#!/usr/bin/env python3
"""What the finished work was worth in each way of going on. See PLAN.md for the rules, fixed before the first result.

  report.py results.jsonl [--checks check.jsonl]"""
import argparse
import json
import os
import random
from collections import defaultdict

import tasks

ARMS = ('full', 'plain', 'tidemark')
GAIN, HURT = 5, 10


def mean(xs):
    xs = list(xs)
    return sum(xs) / len(xs) if xs else None


def worth(run, half, early=False):
    """Points out of 100 over the second half; with `early`, only cases asked for before the compaction."""
    points = []
    for s in run['scores'].values():
        if s.get('error'):
            points.append(0)
        elif early:
            old = [v for o, v in s['by'].items() if int(o) <= half]
            if old:
                points.append(100 * sum(v[0] for v in old) / sum(v[1] for v in old))
        else:
            points.append(100 * s['passed'] / s['total'])
    return mean(points)


def interval(per_task, times=10000):
    """95% interval of the mean, by drawing whole tasks again and again."""
    r = random.Random(1)
    means = sorted(mean(r.choices(per_task, k=len(per_task))) for _ in range(times))
    return means[int(times * .025)], means[int(times * .975)]


def split(task, run):
    """The last request before the ways part."""
    return run.get('split') or tasks.rounds(task) // 2


def compare(runs, a, b, early=False):
    """a minus b, in points: per task over its repeats, then over tasks."""
    by = defaultdict(list)
    for (task, _), arms in runs.items():
        if a in arms and b in arms:
            x, y = (worth(arms[k], split(task, arms[k]), early) for k in (a, b))
            if x is not None and y is not None:
                by[task].append(x - y)
    return {t: mean(v) for t, v in by.items()}, [d for v in by.values() for d in v]


def verdict(low, high, gain):
    if low > 0 and gain >= GAIN:
        return 'meaningful'
    return 'not meaningful' if high < GAIN else 'undecided'


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('file')
    a = p.parse_args()
    with open(a.file) as f:
        rows = [json.loads(line) for line in f]
    runs = defaultdict(dict)
    for r in rows:
        if r['arm'] in ARMS and not r.get('error'):
            runs[r['task'], r['repeat']][r['arm']] = r
    print(f'{"task":44} {"nr":>2} ' + ' '.join(f'{x:>9}' for x in ARMS) + '  put back')
    for (task, n), arms in sorted(runs.items()):
        said = ' '.join((arms.get('tidemark', {}).get('compact') or {}).get('said', [])) or '/'.join(str(len(arms[x].get('compactions', []))) for x in ARMS if x in arms) + ' compactions'
        print(f'{task[6:50]:44} {n:>2} ' + ' '.join(f'{worth(arms[x], split(task, arms[x])):>9.1f}' if x in arms else f'{"-":>9}' for x in ARMS) + '  ' + said[:60])
    for name, x, y in (('What a compaction costs (plain - full)', 'plain', 'full'), ('What TIDEMARK gains (tidemark - plain)', 'tidemark', 'plain')):
        for early in (False, True):
            per_task, single = compare(runs, x, y, early)
            if len(per_task) < 2:
                continue
            d, (low, high) = mean(per_task.values()), interval(list(per_task.values()))
            print(f'{name}{", earlier requests only" if early else ""}: {d:+.1f} points, 95% {low:+.1f} to {high:+.1f}, {len(per_task)} tasks, {len(single)} pairs'
                  + (f': {verdict(low, high, d).upper()}' if x == 'tidemark' and not early else ''))
            if x == 'plain' and not early:
                print(f'  worse by {HURT} points or more in {sum(s <= -HURT for s in single)} of {len(single)}')
    bad = [r for r in rows if r.get('error')]
    print(f'{len(bad)} broken: ' + '; '.join(f"{r['task'][6:20]} {r['arm']} {r['error'][:60]}" for r in bad) if bad else 'none broken')


if __name__ == '__main__':
    main()
