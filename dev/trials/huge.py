"""Build very large Claude Code sessions, up to a million tokens, for resuming. See README.md.

A session grown turn by turn would read itself again at every turn. This one is written to disk in Claude Code's own format and
resumed, so a model reads it only for the compaction and the questions. The work in it is reading and testing real code from
public projects; the 273 facts of dense.long() are spread over its whole length. No real person's session is used."""
import json
import os
import random
import re
import subprocess
import uuid
from datetime import datetime, timedelta, timezone

import dense

CORPUS = os.path.expanduser('~/.cache/tidemark-dev/corpus')
# Public, permissive licences, each at a fixed release.
PROJECTS = {'flask': ('pallets/flask', '3.1.0'), 'redis-py': ('redis/redis-py', 'v5.2.0'), 'express': ('expressjs/express', '4.21.1'), 'fastapi': ('fastapi/fastapi', '0.115.5'),
            'django': ('django/django', '5.1.3')}
# Rough, for code with line numbers; measured against the engine's own count, see README.md.
CHARS_PER_TOKEN = 3.0
ASKS = ['Look at {p} and tell me how it handles errors.', 'Read {p}. Is anything there that could be slow?', 'What does {p} export, and who would call it?',
        'Check {p} for the thing we saw in the failing test.', 'Open {p} and summarize the main flow in two lines.']


def corpus():
    """Source files as (project, path, text), fetched once."""
    out = []
    for name, (repo, tag) in PROJECTS.items():
        folder = os.path.join(CORPUS, f'{name}-{tag}')
        if not os.path.isdir(folder):
            os.makedirs(CORPUS, mode=0o700, exist_ok=True)
            subprocess.run(['git', 'clone', '-q', '--depth', '1', '--branch', tag, f'https://github.com/{repo}.git', folder], check=True, capture_output=True)
        for root, dirs, files in sorted(os.walk(folder)):
            dirs[:] = sorted(d for d in dirs if d not in ('.git', 'node_modules', 'locale'))
            for f in sorted(files):
                p = os.path.join(root, f)
                if f.endswith(('.py', '.js')) and 1500 < os.path.getsize(p) < 60000:
                    with open(p, encoding='utf-8', errors='replace') as h:
                        out.append((name, os.path.relpath(p, folder), h.read()))
    return out


# Small things the assistant comes across and mentions once. Nobody calls them important, so a summary may well drop them.
LEFT_OUT = ['the tenant', 'the locale', 'the time zone', 'the port', 'the user agent', 'the encoding', 'the API version', 'the region']
FINDINGS = [
    lambda r, p, f: ('One thing I noticed: the timeout there is hard-coded to {0} ms. I left it alone.', 'Which hard-coded timeout did you find in {p}, in ms?', str(r.randrange(210, 9800))),
    lambda r, p, f: ('By the way, the retry loop gives up after {0} tries, although the comment says something else.', 'After how many tries does the retry loop in {p} really give up?', str(r.randrange(11, 99))),
    lambda r, p, f: ('A side note: the cache key leaves out {0}, which could mix up entries.', 'What does the cache key in {p} leave out?', r.choice(LEFT_OUT)),
    lambda r, p, f: ('`' + f + '` was {0} times slower with long unicode input in that run. Not our problem today.', 'How many times slower was ' + f + ' in {p} with long unicode input?', str(r.randrange(12, 97))),
]
FOUND = 40


def names(text):
    return re.findall(r'^\s*(?:async def|def|class|function)\s+(\w+)', text, re.M)


class Writer:
    """Rows of a session file, each pointing at the one before it."""

    def __init__(self, cwd, version, model, seed):
        self.r = random.Random(f'ids/{seed}')
        self.sid = self.id()
        self.rows, self.last, self.chars = [], None, 0
        self.cwd, self.version, self.model = cwd, version, model
        self.at = datetime.now(timezone.utc) - timedelta(hours=30)

    def id(self):
        return str(uuid.UUID(int=self.r.getrandbits(128), version=4))

    def row(self, kind, message, **more):
        self.at += timedelta(seconds=self.r.randrange(3, 40))
        me = self.id()
        self.rows.append(dict(parentUuid=self.last, isSidechain=False, type=kind, message=message, uuid=me, timestamp=self.at.isoformat(timespec='milliseconds').replace('+00:00', 'Z'),
                              userType='external', entrypoint='cli', cwd=self.cwd, sessionId=self.sid, version=self.version, gitBranch='main', **more))
        self.last = me
        return me

    def user(self, text):
        self.chars += len(text)
        self.row('user', dict(role='user', content=text))

    def assistant(self, *blocks, stop='end_turn'):
        self.chars += sum(len(json.dumps(b)) for b in blocks)
        n = int(self.chars / CHARS_PER_TOKEN)
        return self.row('assistant', dict(model=self.model, id='msg_' + self.id().replace('-', '')[:24], type='message', role='assistant', content=list(blocks), stop_reason=stop, stop_sequence=None,
                                          usage=dict(input_tokens=4, cache_creation_input_tokens=0, cache_read_input_tokens=n, output_tokens=60)), requestId='req_' + self.id().replace('-', '')[:24])

    def tool(self, name, args, result):
        tid = 'toolu_' + self.id().replace('-', '')[:24]
        me = self.assistant(dict(type='tool_use', id=tid, name=name, input=args), stop='tool_use')
        self.chars += len(result)
        self.row('user', dict(role='user', content=[dict(tool_use_id=tid, type='tool_result', content=result)]), toolUseResult=result, sourceToolAssistantUUID=me)

    def say(self, text):
        self.assistant(dict(type='text', text=text))


def numbered(text, first=1):
    return '\n'.join(f'{i}\t{line}' for i, line in enumerate(text.split('\n'), first))


def test_log(r, project, path, text):
    """A test run over the functions of a file, with a failure now and then."""
    found = names(text)[:40] or ['module']
    lines = ['============================= test session starts ==============================', f'rootdir: /work/{project}', f'collected {len(found) * 3} items', '']
    for n in found:
        for case in ('basic', 'empty', 'unicode'):
            bad = r.random() < .02
            lines.append(f'tests/{os.path.basename(path)}::test_{n}_{case} {"FAILED" if bad else "PASSED"} [{r.randrange(1, 100):3d}%] {r.randrange(1, 900) / 1000:.3f}s')
            if bad:
                lines += [f'    E   AssertionError: {n}() returned {r.randrange(16**6):#x}, expected {r.randrange(16**6):#x}', f'    {path}:{r.randrange(1, 400)}: AssertionError']
    return '\n'.join(lines)


def write(folder, cwd, tokens, seed, version, model):
    """Write a session of about `tokens` tokens into `folder`. Returns its id and the facts."""
    r = random.Random(f'huge/{seed}')
    s = dense.long(seed)
    w = Writer(cwd, version, model, seed)
    files = corpus()
    r.shuffle(files)
    goal = tokens * CHARS_PER_TOKEN
    upcoming = iter(files)
    found_so_far = 0
    for i, text in enumerate(s['turns'], 1):
        w.user(text)
        for path, content in s['files'].items():
            if 'Read ' + path in text:
                w.tool('Read', dict(file_path=f'{cwd}/{path}'), numbered(content))
                w.say('Here it is: ' + '; '.join(x.strip() for x in content.split('\n') if '=' in x) + '.')
        w.say(r.choice(['Noted.', 'Got it, all of it.', 'Understood. I will keep to that.', 'Clear, thanks.']))
        while w.chars < goal * i / len(s['turns']):
            project, path, code = next(upcoming)
            w.user(r.choice(ASKS).format(p=f'{project}/{path}'))
            w.say('I will read it first.')
            lines = code.split('\n')
            for at in range(0, len(lines), 400):
                w.tool('Read', dict(file_path=f'{cwd}/{project}/{path}', offset=at + 1, limit=400), numbered('\n'.join(lines[at:at + 400]), at + 1))
            if r.random() < .5:
                w.tool('Bash', dict(command=f'cd {project} && pytest -v tests/{os.path.basename(path)}', description='Run the tests for this file'), test_log(r, project, path, code))
            found, extra = names(code), ''
            if found and found_so_far < FOUND * i / len(s['turns']):
                found_so_far += 1
                said, question, answer = FINDINGS[found_so_far % len(FINDINGS)](r, path, found[0])
                extra = ' ' + said.format(answer)
                s['facts'].append(dict(id=f'n{found_so_far}', group='finding', turn=i, kind='reference', question=question.format(p=f'{project}/{path}'), expected=answer, must=[answer.split()[-1]], values=[]))
            w.say(f'`{path}` has {len(lines)} lines. ' + (f'The main parts are {", ".join(found[:4])}. ' if found else '') + 'Nothing there needs a change for what we are doing.' + extra)
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, w.sid + '.jsonl'), 'w') as f:
        for row in w.rows:
            f.write(json.dumps(row) + '\n')
    return w.sid, s, dict(rows=len(w.rows), estimate=int(w.chars / CHARS_PER_TOKEN), chars=w.chars)


if __name__ == '__main__':
    import sys
    for size in map(int, sys.argv[1:] or ['100000']):
        sid, s, info = write('/tmp/tm-huge-try', '/tmp/x', size, 0, '2.1.357', 'claude-sonnet-5-6')
        print(size, info, os.path.getsize(f'/tmp/tm-huge-try/{sid}.jsonl') // 1000, 'KB')
