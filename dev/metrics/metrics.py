#!/usr/bin/env python3
"""The numbers every release publishes, always measured the same way. See docs/metrics.md for what they mean.

  metrics.py plan                                    the suite, and what it costs
  metrics.py run --engine local|cloud [--max-usd N]  run the suite for the version in plugin.json; can be continued
  metrics.py checks                                  tests and scanners, for the same version
  metrics.py page                                    write docs/metrics.md from every version's file
  metrics.py ready VERSION                           does that version have everything? (dev/release-check.sh asks)"""
import argparse
import json
import os
import re
import statistics
import subprocess
import sys
import tempfile
from enum import Enum

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
TRIALS = os.path.join(ROOT, 'dev/trials')
sys.path.insert(0, TRIALS)
import large  # noqa: E402
import run as trials  # noqa: E402
from instructions import knows, mean  # noqa: E402
from scenarios import SCENARIOS, build, facts_at  # noqa: E402
from truth import score, verdict  # noqa: E402


class Engine(str, Enum):
    LOCAL = 'local'
    CLOUD = 'cloud'


NAMES = {Engine.CLOUD: 'Sonnet 5.6', Engine.LOCAL: 'Qwen4 35B-A3B, 8-bit, local'}
# As large as each model takes, with room for the questions and answers.
# In huge.py's own estimate: Sonnet 5.6 counts about 1.2 tokens for one of these, Qwen4 0.9.
LARGEST = {Engine.CLOUD: 780_000, Engine.LOCAL: 450_000}
# little-to-lose holds one fact, so its truth is only ever 0 or 100.
REPAIR = [s for s in SCENARIOS if s != 'little-to-lose']
OURS = {'map', 'findings', 'before', 'after1'}


def version():
    with open(os.path.join(ROOT, 'plugin/.claude-plugin/plugin.json')) as f:
        return json.load(f)['version']


def path(v):
    return os.path.join(HERE, v + '.json')


def load(v):
    try:
        with open(path(v)) as f:
            return json.load(f)
    except FileNotFoundError:
        return {'version': v}


def save(d):
    with open(path(d['version']), 'w') as f:
        json.dump(d, f, indent=1, sort_keys=True)
        f.write('\n')


def rows(name):
    try:
        with open(name) as f:
            return [r for r in map(json.loads, f) if not r.get('error')]
    except FileNotFoundError:
        return []


def suite(engine, v):
    """Name, results file and command of each part."""
    out = lambda part: os.path.join(TRIALS, 'results', f'metrics-{v}-{engine.value}-{part}.jsonl')
    py = lambda script, *a: [sys.executable, os.path.join(TRIALS, script), *a]
    return {
        'repair': (out('repair'), py('run.py', '--engine', engine.value, '--scenario', *REPAIR, '--summary', 'normal', 'poor', '--restore', '--out', out('repair'))),
        'long': (out('long'), py('instructions.py', 'run', '--engine', engine.value, '--scenario', 'long', '--seed', '0', '--set', 'default', 'ours+T', '--out', out('long'))),
        'large': (out('large'), py('large.py', 'run', '--engine', engine.value, '--size', str(LARGEST[engine]), '--arm', 'default', 'tidemark', '--max-usd', '15', '--out', out('large'))),
    }


def known(r, m, quiz):
    """Fixed-rule verdicts for one quiz of run.py, over the facts the session knew before."""
    s = build(r['scenario'], r['seed'])
    facts, vals = facts_at(s['facts'], m['turn']), set(s['values'].values())
    said = lambda q: [verdict(f, (m[q]['answers'] or {}).get(f'p{i}', ''), vals) for i, f in enumerate(facts, 1)]
    return [v for b, v in zip(said('hiddenBefore'), said(quiz)) if b == 'correct']


def repair(found):
    d = {}
    ms = [(r, m) for r in found for m in r['measured'] if m.get('compact')]
    for how in ('normal', 'poor'):
        d[how] = mean([score(known(r, m, 'hiddenAfter1')) for r, m in ms if r['summary'] == how])
    poor = [(r, m) for r, m in ms if r['summary'] == 'poor']
    d['repaired'] = mean([score(known(r, m, 'restored' if m.get('restored') else 'hiddenAfter1')) for r, m in poor])
    own = [(m['after1']['score'], score(known(r, m, 'hiddenAfter1'))) for r, m in ms if m.get('measured') and m.get('after1') and m['after1']['score'] is not None]
    d['off'] = mean([abs(a - b) for a, b in own])
    d['measured'] = 100 * len(own) / len(ms)
    calls = [[c for c in m['calls'] if c['tag'] in OURS] for _, m in ms]
    # The findings are asked for beside the map, so only what they take longer counts.
    took = lambda cs, *tags: sum(c['ms'] for c in cs if c['tag'] in tags) / 1000
    d['seconds'] = statistics.median(took(cs, 'before', 'after1') + max(took(cs, 'map'), took(cs, 'findings')) for cs in calls)
    d['requests'] = mean([len(cs) for cs in calls])
    d['output'] = mean([sum(c['output'] for c in cs) for cs in calls])
    d['compactions'] = len(ms)
    return {k: None if x is None else round(x, 1) for k, x in d.items()}


def long(found):
    return {r['set']: round(mean([score([v for _, v in q]) for q in knows(r, r['rounds'][-1])]), 1) for r in found}


def big(found):
    return {r['arm']: dict(tokens=r['compact']['before'], before=score(r['before']), after=score(r['after']), final=score(r.get('restored') or r['after']), findings=large.kept(r, 'restored' if r.get('restored') else 'after', True), own=r.get('own'), usd=r.get('usd')) for r in found}


PARTS = {'repair': repair, 'long': long, 'large': big}
NEED = {'repair': 2 * len(REPAIR), 'long': 2, 'large': 2}


def measure(engine, only):
    v = version()
    if subprocess.run(['git', '-C', ROOT, 'status', '--porcelain', '--', 'plugin'], capture_output=True, text=True).stdout.strip():
        sys.exit('metrics: commit plugin/ first; the suite tests the committed plugin')
    os.makedirs(os.path.join(TRIALS, 'results'), exist_ok=True)
    for part, (out, cmd) in suite(engine, v).items():
        if part not in only:
            continue
        code = subprocess.run(cmd, cwd=TRIALS).returncode
        got = rows(out)
        if len(got) < NEED[part]:
            print(f'metrics: {part} has {len(got)} of {NEED[part]} results (exit {code}); run it again to continue')
            continue
        # The latest try of each session counts.
        d = load(v)
        d.setdefault('engines', {}).setdefault(engine.value, {})[part] = PARTS[part](got)
        d['engines'][engine.value]['model'] = NAMES[engine]
        save(d)
        print(part, json.dumps(d['engines'][engine.value][part]))


def checks():
    tested = re.search(r'TESTED = \[(.*?)\]', open(os.path.join(ROOT, 'plugin/src/notices.ts')).read()).group(1)
    unit = subprocess.run(['./check.sh'], cwd=ROOT, capture_output=True, text=True)
    passed = re.search(r'^ *(\d+) pass', unit.stdout + unit.stderr, re.M)
    session = subprocess.run(['dev/session/all'], cwd=ROOT, capture_output=True, text=True).stdout
    with tempfile.TemporaryDirectory(prefix='tidemark-metrics-') as t:
        subprocess.run(['git', 'clone', '-q', ROOT, t + '/r'], check=True)
        sem = subprocess.run(['uvx', 'semgrep', 'scan', '--metrics=off', '--quiet', '--json', *(x for c in ('security-audit', 'secrets', 'typescript', 'python', 'github-actions') for x in ('--config', 'p/' + c)), '.'],
                             cwd=t + '/r', capture_output=True, text=True)
        leaks = subprocess.run(['docker', 'run', '--rm', '-v', t + '/r:/r:ro', 'ghcr.io/gitleaks/gitleaks:latest', 'git', '/r', '--no-banner', '--redact'], capture_output=True, text=True)
    if leaks.returncode not in (0, 1):
        sys.exit('metrics: Gitleaks did not run')
    # Read only now: other parts may have been saved during these fifteen minutes.
    d = load(version())
    d['checks'] = dict(unit=int(passed.group(1)) if passed and unit.returncode == 0 else 0, session=len(re.findall(r': PASS', session)), sessionFailed=len(re.findall(r'failed \(try 2\)', session)),
                       claude=re.findall(r"'([\d.]+)'", tested), findings=len(json.loads(sem.stdout)['results']) + leaks.returncode)
    save(d)
    print(json.dumps(d['checks']))


def ready(v):
    d = load(v)
    missing = [f'{e.value} {p}' for e in Engine for p in PARTS if p not in d.get('engines', {}).get(e.value, {})]
    c = d.get('checks')
    if not c:
        missing.append('checks')
    elif not c['unit'] or c['sessionFailed'] or c['findings']:
        missing.append('passing checks')
    with open(os.path.join(ROOT, 'docs/metrics.md')) as f:
        if f'## {v}' not in f.read():
            missing.append('its part of docs/metrics.md (run page)')
    return missing


def n(x, unit=''):
    return '-' if x is None else (f'{x:,.0f}' if float(x) == round(x) or abs(x) >= 10 else f'{x:.1f}') + unit


def page():
    vs = sorted((f[:-5] for f in os.listdir(HERE) if f.endswith('.json')), key=lambda v: tuple(map(int, v.split('.'))), reverse=True)
    ds = [load(v) for v in vs]

    def get(d, e, *keys):
        for k in ('engines', e.value, *keys):
            d = d.get(k) if isinstance(d, dict) else None
        return d
    out = ['# Metrics', '', 'Every release publishes these numbers, measured by the same suite (`dev/metrics/metrics.py`). "Kept" is the share of planted facts the',
           'session still knows, out of 100, asked with hidden questions and graded by fixed rules, not by a model. One run per number, so differences',
           'of a few points mean nothing.', '']
    lines = [
        ('Kept after a normal compaction', lambda d, e: n(get(d, e, 'repair', 'normal'))),
        ('Kept after a poor compaction, then after the repair', lambda d, e: f"{n(get(d, e, 'repair', 'poor'))} → {n(get(d, e, 'repair', 'repaired'))}"),
        ('How far the score is from the truth, in points', lambda d, e: n(get(d, e, 'repair', 'off'))),
        ('Compactions that got a score', lambda d, e: n(get(d, e, 'repair', 'measured'), '%')),
        ('Long session, 273 facts, three compactions: Claude Code alone, with TIDEMARK', lambda d, e: f"{n(get(d, e, 'long', 'default'))}, {n(get(d, e, 'long', 'ours+T'))}"),
        ('Largest session tested, in tokens', lambda d, e: n(get(d, e, 'large', 'tidemark', 'tokens'))),
        ('Kept in it, all 313 facts: Claude Code alone, with TIDEMARK', lambda d, e: f"{n(get(d, e, 'large', 'default', 'after'))}, {n(get(d, e, 'large', 'tidemark', 'final'))}"),
        ('Of these, small findings along the way', lambda d, e: f"{n(get(d, e, 'large', 'default', 'findings'))}, {n(get(d, e, 'large', 'tidemark', 'findings'))}"),
        ('Time TIDEMARK adds to a compaction', lambda d, e: n(get(d, e, 'repair', 'seconds'), ' s')),
        ('Requests it adds, and tokens the model writes for them', lambda d, e: f"{n(get(d, e, 'repair', 'requests'))}, {n(get(d, e, 'repair', 'output'))}"),
    ]
    for d in ds:
        engines = [e for e in (Engine.CLOUD, Engine.LOCAL) if e.value in d.get('engines', {})]
        out += [f"## {d['version']}", '', '| | ' + ' | '.join(NAMES[e] for e in engines) + ' |', '| --- |' + ' --- |' * len(engines)]
        out += [f'| {name} | ' + ' | '.join(cell(d, e) for e in engines) + ' |' for name, cell in lines]
        c = d.get('checks')
        if c:
            out += ['', f"Unit tests: {c['unit']}. Session tests: {c['session']}. Claude Code: {', '.join(c['claude'])}. Open findings of the security scanners: {c['findings']}. Runtime dependencies: 0."]
        if d.get('note'):
            out += ['', d['note']]
        out.append('')
    out += ['## What is measured', '',
            '- **Normal and poor compaction:** eight scripted conversations. "Poor" tells the summarizer to keep only the goal, to see what the repair can do.',
            '- **Long session:** 14 different pieces of work in one session, with logs read in between, compacted three times.',
            '- **Largest session:** real source code and test runs from public projects, with the same 273 facts spread over the whole length, and 40 small',
            '  findings that the assistant mentions once. It is written to disk and resumed, so nobody\'s real session is used. 40 findings is also the most',
            '  TIDEMARK keeps: in a session with more, the rest is lost.', '- **Time, requests and tokens** are what TIDEMARK adds to the compaction itself, without the 20-second countdown and one or two small grading requests.', '',
            'Runs on Claude Code ' + trials.CLAUDE.split('/')[-1] + ', at low effort. How to repeat them: `dev/trials/README.md`.', '']
    with open(os.path.join(ROOT, 'docs/metrics.md'), 'w') as f:
        f.write('\n'.join(out))
    print('docs/metrics.md:', ', '.join(vs) or 'no versions yet')


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest='what', required=True)
    s.add_parser('plan')
    a = s.add_parser('run')
    a.add_argument('--engine', type=Engine, choices=list(Engine), required=True)
    a.add_argument('--part', nargs='*', choices=list(PARTS), default=list(PARTS))
    s.add_parser('checks')
    s.add_parser('page')
    s.add_parser('ready').add_argument('version')
    a = p.parse_args()
    if a.what == 'plan':
        for e in Engine:
            for part, (out, cmd) in suite(e, version()).items():
                print(e.value, part, f'{len(rows(out))} of {NEED[part]} done:', ' '.join(cmd[1:]).replace(ROOT + '/', ''))
        print('largest cloud sessions: about $%.2f' % sum(large.expected(LARGEST[Engine.CLOUD], arm)[0] for arm in ('default', 'tidemark')))
    elif a.what == 'run':
        measure(a.engine, a.part)
    elif a.what == 'checks':
        checks()
    elif a.what == 'page':
        page()
    else:
        missing = ready(a.version)
        if missing:
            print('metrics: ' + a.version + ' lacks ' + ', '.join(missing))
        return bool(missing)
    return 0


if __name__ == '__main__':
    sys.exit(main())
