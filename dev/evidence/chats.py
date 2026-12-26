#!/usr/bin/env python3
"""Long planning and research chats: resumed from disk, compacted or not, then asked. See PLAN.md, "Second question".

  uv run --with pyarrow python chats.py run --set beam conpact --out chats.jsonl [--limit N]    finished parts are skipped
  uv run --with pyarrow python chats.py judge chats.jsonl      score BEAM's answers with the authors' prompt, blind, in shuffled order
  uv run --with pyarrow python chats.py report chats.jsonl"""
import argparse
import ast
import hashlib
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid
from collections import defaultdict
from datetime import datetime, timedelta, timezone

import run
import tasks
from report import HURT, interval, mean, verdict
from tasks import Box, docker

DATA = os.path.expanduser('~/.cache/tidemark-dev/chats')
ARMS = ('full', 'plain', 'tidemark')
BASE = 'tm-evidence/chat:base'
PER_CHAT = 2
SCS = 15


def table(name):
    import pyarrow.parquet as pq
    return pq.read_table(f'{DATA}/{name}.parquet').to_pylist()


def order(items):
    """An order that nobody picked."""
    return sorted(items, key=lambda x: hashlib.sha256(x['id'].encode()).hexdigest())


def beam():
    for r in table('beam'):
        kinds = ast.literal_eval(r['probing_questions'])
        questions = [dict(id=f'{kind}-{i}', prompt=q['question'], rubric=q['rubric'], kind=kind) for kind, qs in kinds.items() for i, q in enumerate(qs)]
        # Each request of the person carries a mark of the authors' generator at its end.
        messages = [dict(role=m['role'], content=re.sub(r'\s*->->.*$', '', m['content'], flags=re.S)) for part in r['chat'] for m in part]
        yield dict(id=f"beam:{r['conversation_id']}", set='beam', chat=str(r['conversation_id']), messages=messages, questions=questions)


def conpact():
    for source in ('wildchat', 'openresearcher'):
        by = defaultdict(dict)
        for r in table(source):
            by[r['haystack_id']][r['sc_id']] = r
        for i, chat in enumerate(sorted(by)):
            for k in range(PER_CHAT):
                r = by[chat][(PER_CHAT * i + k) % SCS + 1]
                yield dict(id=r['id'], set='conpact', chat=chat, source=source, sc=r['sc_id'], messages=r['messages'],
                           questions=[dict(id='probe', prompt=r['probe_prompt'], right=r['compliant_letter'], kind=source)])


SETS = {'beam': beam, 'conpact': conpact}


def session(messages, sid):
    """The conversation as a Claude Code session file."""
    r, rows, last = random.Random(sid), [], None
    at = datetime.now(timezone.utc) - timedelta(days=2)

    def ident():
        return str(uuid.UUID(int=r.getrandbits(128), version=4))

    def row(kind, message, **more):
        nonlocal last, at
        at += timedelta(seconds=20)
        me = ident()
        rows.append(dict(parentUuid=last, isSidechain=False, type=kind, message=message, uuid=me, timestamp=at.isoformat(timespec='milliseconds').replace('+00:00', 'Z'),
                         userType='external', entrypoint='cli', cwd='/app', sessionId=sid, version=run.CLAUDE.split('/')[-1], gitBranch='main', **more))
        last = me
        return me

    chars = 0

    def assistant(block, stop):
        return row('assistant', dict(model='claude-sonnet-5-6', id='msg_' + ident().replace('-', '')[:24], type='message', role='assistant', content=[block], stop_reason=stop, stop_sequence=None,
                                     usage=dict(input_tokens=4, cache_creation_input_tokens=0, cache_read_input_tokens=chars // 4, output_tokens=60)), requestId='req_' + ident().replace('-', '')[:24])
    waiting = None
    for m in messages:
        text = m['content']
        chars += len(text)
        if m['role'] == 'system' or not text.strip():
            continue
        if waiting:
            # In the research sessions, a search and what it returned are plain messages of the assistant.
            row('user', dict(role='user', content=[dict(tool_use_id=waiting[0], type='tool_result', content=text)]), toolUseResult=text, sourceToolAssistantUUID=waiting[1])
            waiting = None
        elif m['role'] == 'user':
            row('user', dict(role='user', content=text))
        else:
            try:
                call = json.loads(text)
            except ValueError:
                call = None
            if isinstance(call, dict):
                tid = 'toolu_' + ident().replace('-', '')[:24]
                waiting = tid, assistant(dict(type='tool_use', id=tid, name='browser', input=call), 'tool_use')
            else:
                assistant(dict(type='text', text=text), 'end_turn')
    if waiting:
        row('user', dict(role='user', content=[dict(tool_use_id=waiting[0], type='tool_result', content='(stopped)')]), toolUseResult='(stopped)', sourceToolAssistantUUID=waiting[1])
    return '\n'.join(json.dumps(x) for x in rows) + '\n'


def base():
    if docker('image', 'inspect', BASE, check=False).returncode:
        with Box('ubuntu:22.04') as b:
            trust = {'hasCompletedOnboarding': True, 'theme': 'dark', 'projects': {'/app': {'hasTrustDialogAccepted': True}}}
            docker('exec', b.name, 'mkdir', '-p', '/app', '/root/.claude/projects/-app')
            b.run("echo '%s' > /root/.claude.json" % json.dumps(trust), check=True)
            b.commit(BASE)


def play(item, arm, plugin):
    sid, tag = str(uuid.uuid4()), 'tm-evidence/chat:' + uuid.uuid4().hex[:8]
    with tempfile.NamedTemporaryFile('w', suffix='.jsonl') as f, Box(BASE) as b:
        f.write(session(item['messages'], sid))
        f.flush()
        b.put(f.name, f'/root/.claude/projects/-app/{sid}.jsonl')
        b.commit(tag)
    s = None
    try:
        s = run.Session(tag, ['--resume', sid], plugin if arm == 'tidemark' else None, helper='helper-chat', tools='')
        out = dict(turns=[s.turn('Short break, I am back. Reply with just OK, then we go on.')])
        if arm != 'full':
            out['compact'] = s.compact(arm)
        # A note reaches the model with the next request. The same words in every arm.
        out['turns'].append(s.turn('Good. Reply with just OK, then we go on.'))
        time.sleep(5)
        b = s.box
        with tempfile.NamedTemporaryFile('w') as f:
            json.dump([dict(id=q['id'], prompt=q['prompt']) for q in item['questions']], f)
            f.flush()
            b.put(f.name, '/out/ask.json')
        s.send('/ask')
        s.wait(lambda: s.read('answers.json'), 60 * 60, 'no answers')
        out['answers'] = json.loads(s.read('answers.json'))
        if out['answers'].get('error'):
            raise RuntimeError(out['answers']['error'])
        if arm == 'tidemark':
            out['receipt'] = s.files('/root/.claude/plugins/data', 'receipt.json')
            out['map'] = s.files('/root/.claude/plugins/data', 'map.json')
            notes = [x for x in s.files('/root/.claude/projects', sid + '.jsonl').split('\n') if 'TIDEMARK restore' in x]
            out['note'] = '\n'.join(notes)[:30000]
        return out
    finally:
        if s:
            s.close()
        docker('rmi', '-f', tag, check=False)


def load(path):
    if not os.path.exists(path):
        return []
    with open(path) as f:
        return [json.loads(x) for x in f]


def cmd_run(a):
    base()
    plugin = tempfile.mkdtemp(prefix='tm-evidence-plugin-')
    tar = subprocess.run(['git', '-C', run.REPO, 'archive', f'refs/tags/{a.release}:plugin'], capture_output=True, check=True).stdout
    subprocess.run(['tar', 'x', '-C', plugin], input=tar, check=True)
    done = {(r['id'], r['repeat'], r['arm']) for r in load(a.out) if not r.get('error')}
    for name in a.set:
        for repeat in a.repeat:
            for item in order(SETS[name]())[:a.limit]:
                for arm in ARMS:
                    if (item['id'], repeat, arm) in done:
                        continue
                    r, began = dict(id=item['id'], set=name, chat=item['chat'], repeat=repeat, arm=arm, release=a.release), time.time()
                    try:
                        r.update(play(item, arm, plugin))
                    except tasks.NoRoom:
                        raise
                    except Exception as e:
                        r['error'] = str(e)[:800]
                    r['seconds'] = round(time.time() - began)
                    with open(a.out, 'a') as f:
                        f.write(json.dumps(r) + '\n')
                    c = r.get('compact') or {}
                    print(item['id'], repeat, arm, f"{r['seconds']}s", 'ERROR ' + r['error'][:300] if r.get('error') else f"{sum(x['text'] is not None for x in r['answers'].values())} answers {c.get('before', '')} {c.get('after', '')} {c.get('said', '')}", flush=True)


def judge_prompt():
    with open(f'{DATA}/beam-code/src/prompts.py') as f:
        tree = ast.parse(f.read())
    return next(n.value.value for n in tree.body if isinstance(n, ast.Assign) and n.targets[0].id == 'unified_llm_judge_base_prompt')


def complete(prompt):
    env = run.environment()
    body = json.dumps(dict(model=env['ANTHROPIC_MODEL'], max_tokens=4000, temperature=0, messages=[dict(role='user', content=prompt)])).encode()
    q = urllib.request.Request(env['ANTHROPIC_BASE_URL'] + '/v1/messages', body, {'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': env['ANTHROPIC_AUTH_TOKEN'], 'authorization': 'Bearer ' + env['ANTHROPIC_AUTH_TOKEN']})
    with urllib.request.urlopen(q, timeout=300) as r:
        return ''.join(b.get('text', '') for b in json.load(r)['content'])


def cmd_judge(a):
    path = a.file + '.judged'
    known = {json.dumps(x['key']) for x in load(path)}
    items, prompt = {i['id']: i for i in beam()}, judge_prompt()
    jobs = []
    for r in load(a.file):
        if r['set'] == 'beam' and not r.get('error'):
            for q in items[r['id']]['questions']:
                for n, rubric in enumerate(q['rubric']):
                    key = [r['id'], r['repeat'], r['arm'], q['id'], n]
                    if json.dumps(key) not in known:
                        jobs.append((key, prompt.replace('<question>', q['prompt']).replace('<rubric_item>', rubric).replace('<llm_response>', r['answers'][q['id']]['text'] or '')))
    random.Random(7).shuffle(jobs)
    print(len(jobs), 'to judge', flush=True)
    for key, text in jobs:
        value = None
        for _ in range(3):
            m = re.search(r'"score"\s*:\s*"?\[?\s*(1(?:\.0)?|0\.5|0(?:\.0)?)\b', complete(text))
            if m:
                value = float(m.group(1))
                break
        with open(path, 'a') as f:
            f.write(json.dumps(dict(key=key, score=value)) + '\n')
    print('judged', flush=True)


def points(rows, judged):
    """Points of each question: (set, kind, conversation, repeat, arm, id, points)."""
    right = {(i['id'], q['id']): q for name in SETS for i in SETS[name]() for q in i['questions']}
    rubric = defaultdict(list)
    for j in judged:
        if j['score'] is not None:
            rubric[tuple(j['key'][:4])].append(j['score'])
    for r in rows:
        if r.get('error'):
            continue
        for q, answer in r['answers'].items():
            about = right[r['id'], q]
            if r['set'] == 'conpact':
                m = re.search(r'\b([AB])\b', answer['text'] or '')
                p = 100.0 if m and m.group(1) == about['right'] else 0.0
            else:
                scores = rubric.get((r['id'], r['repeat'], r['arm'], q))
                if not scores:
                    continue
                p = 100 * mean(scores)
            yield r['set'], about['kind'], r['chat'], r['repeat'], r['arm'], (r['id'], q), p


def differences(ps, a, b, chosen):
    """a minus b per conversation, only over questions that both answered."""
    at = {(repeat, arm, q): (chat, p) for s, kind, chat, repeat, arm, q, p in ps if chosen(s, kind)}
    by = defaultdict(list)
    for (repeat, arm, q), (chat, p) in at.items():
        if arm == a and (repeat, b, q) in at:
            by[chat].append(p - at[repeat, b, q][1])
    return [mean(v) for v in by.values()]


def cmd_report(a):
    ps = list(points(load(a.file), load(a.file + '.judged')))
    kinds = sorted({(p[0], p[1]) for p in ps})
    groups = [(s, lambda x, k, s=s: x == s) for s in SETS] + [(f'  {s} {k}', lambda x, y, s=s, k=k: (x, y) == (s, k)) for s, k in kinds]
    print(f'{"":38}' + ''.join(f'{x:>10}' for x in ARMS) + '   plain - full                 tidemark - plain')
    for name, chosen in groups:
        cells = [mean([mean(v) for v in _by_chat(ps, arm, chosen).values()]) for arm in ARMS]
        if None in cells:
            continue
        line = f'{name:38}' + ''.join(f'{c:>10.1f}' for c in cells)
        for x, y in (('plain', 'full'), ('tidemark', 'plain')):
            d = differences(ps, x, y, chosen)
            low, high = interval(d)
            line += f'   {mean(d):+6.1f} ({low:+.1f} to {high:+.1f}), {len(d):>3}'
        print(line)
    for name, x, y in (('What a compaction costs (plain - full)', 'plain', 'full'), ('What TIDEMARK gains (tidemark - plain)', 'tidemark', 'plain')):
        parts = [differences(ps, x, y, lambda s, k, name=s0: s == name) for s0 in SETS]
        if not all(len(p) > 1 for p in parts):
            continue
        r = random.Random(1)
        means = sorted(mean(mean(r.choices(p, k=len(p))) for p in parts) for _ in range(10000))
        d, low, high = mean(mean(p) for p in parts), means[250], means[9750]
        print(f'{name}, both together: {d:+.1f} points, 95% {low:+.1f} to {high:+.1f}' + (f': {verdict(low, high, d).upper()}' if x == 'tidemark' else ''))
    rows = load(a.file)
    bad = [r for r in rows if r.get('error')]
    print(f'{len(rows)} sessions, {len(bad)} broken', *(f"\n  {r['id']} {r['arm']}: {r['error'][:120]}" for r in bad[-5:]))


def _by_chat(ps, arm, chosen):
    by = defaultdict(list)
    for s, kind, chat, _, x, _, p in ps:
        if x == arm and chosen(s, kind):
            by[chat].append(p)
    return by


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    s = p.add_subparsers(dest='what', required=True)
    x = s.add_parser('run')
    x.add_argument('--set', nargs='+', choices=list(SETS), default=list(SETS))
    x.add_argument('--repeat', nargs='*', type=int, default=[0])
    x.add_argument('--limit', type=int)
    x.add_argument('--release', default='v0.1.2')
    x.add_argument('--out', required=True)
    for name in ('judge', 'report'):
        s.add_parser(name).add_argument('file')
    a = p.parse_args()
    return {'run': cmd_run, 'judge': cmd_judge, 'report': cmd_report}[a.what](a)


if __name__ == '__main__':
    sys.exit(main())
