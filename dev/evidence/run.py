#!/usr/bin/env python3
"""Play the first half of a task once, then continue it without a compaction, with Claude Code's own, and with TIDEMARK. See PLAN.md.

  run.py --engine local --task NAME [NAME ...] --repeat 0 --out r.jsonl      finished parts in the results file are skipped"""
import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import uuid

import tasks
from tasks import Box, docker

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
CLAUDE = os.path.expanduser('~/.local/share/claude/versions/2.1.357')
ARMS = ('full', 'plain', 'tidemark')
TOOLS = 'Bash,Read,Edit,Write,Glob,Grep,TaskCreate,TaskUpdate,TaskList,TaskGet'
TURN_LIMIT = 45 * 60
PAUSE = 30
# The harder round: what Claude Code is told a context can hold, for plain and tidemark. Set once, see PLAN.md.
SMALL = 85_000
LARGE = 512_000
COMPACT_LIMIT = 20 * 60


def environment(context=LARGE):
    """Only what points at the model; nothing else of the person's settings goes into the container."""
    with open(os.environ['TIDEMARK_LOCAL_SETTINGS']) as f:
        env = json.load(f)['env']
    keep = {k: v for k, v in env.items() if k.startswith('ANTHROPIC_') or k == 'CLAUDE_CODE_EFFORT_LEVEL'}
    return dict(keep, CLAUDE_CODE_MAX_CONTEXT_TOKENS=str(context), DISABLE_AUTOUPDATER='1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1', CLAUDE_CODE_DISABLE_AUTO_MEMORY='1',
                IS_SANDBOX='1', TERM='xterm-256color', LANG='C.UTF-8')


class Session:
    """Claude Code in a container, with a person at the keyboard."""

    def __init__(self, img, args, plugin=None, context=LARGE, helper='helper', tools=TOOLS):
        self.dir = tempfile.mkdtemp(prefix='tm-evidence-')
        self.box = Box(img, '-v', f'{CLAUDE}:/opt/claude:ro')
        self.box.run('rm -rf /opt/helper /opt/tidemark /out; mkdir /out')
        self.box.put(os.path.join(HERE, helper), '/opt/helper')
        dirs = ['--plugin-dir', '/opt/helper']
        if plugin:
            self.box.put(plugin, '/opt/tidemark')
            dirs += ['--plugin-dir', '/opt/tidemark']
        env = os.path.join(self.dir, 'env')
        with os.fdopen(os.open(env, os.O_WRONLY | os.O_CREAT, 0o600), 'w') as f:
            f.write(''.join(f'{k}={v}\n' for k, v in environment(context).items()))
        self.name = os.path.basename(self.dir)
        self.tmux('new-session', '-d', '-s', 's', '-x', '200', '-y', '50', 'docker', 'exec', '-it', '-w', '/app', '--env-file', env, self.box.name, '/opt/claude', *args,
                  *dirs, '--setting-sources', 'project', '--strict-mcp-config', '--no-chrome', '--permission-mode', 'dontAsk', *(['--allowedTools', tools] if tools else []), '--tools', tools)
        self.wait(lambda: self.read('ready') and '❯' in self.screen(), 90, 'no prompt')
        os.unlink(env)
        time.sleep(2)

    def tmux(self, *a, text=None):
        env = {k: v for k, v in os.environ.items() if k != 'TMUX'}
        return subprocess.run(['tmux', '-L', self.name, *a], env=env, capture_output=True, text=True, input=text).stdout

    def screen(self, back=0):
        return self.tmux('capture-pane', '-p', '-t', 's', '-S', f'-{back}')

    def wait(self, done, limit, what):
        end = time.time() + limit
        while time.time() < end:
            if done():
                return
            time.sleep(1)
        raise RuntimeError(what + ': ' + ' / '.join(x.strip() for x in self.screen().split('\n') if x.strip())[-600:])

    def send(self, text):
        self.tmux('load-buffer', '-b', 'm', '-', text=text)
        self.tmux('paste-buffer', '-p', '-d', '-b', 'm', '-t', 's')
        time.sleep(1.5)
        self.tmux('send-keys', '-t', 's', 'Enter')

    def read(self, name):
        # From inside: there the files belong to root.
        return self.box.run(f'cat /out/{name} 2>/dev/null').stdout

    def turn(self, text):
        """One request. Returns how it ended and how long it took."""
        was, began = self.read('turn'), time.time()
        self.send(text)
        try:
            self.wait(lambda: self.read('turn') not in ('', was), TURN_LIMIT, 'no reply')
        except RuntimeError:
            # Too long is an outcome like any other: stop it and go on, in every arm.
            self.tmux('send-keys', '-t', 's', 'Escape')
            self.wait(lambda: self.read('turn') not in ('', was), 60, 'no reply, and Esc did not stop it')
        time.sleep(1.5)
        end = dict(end=self.read('turn').split()[-1], seconds=round(time.time() - began))
        if end['end'] != 'answer':
            # Why, in Claude Code's own words: a compaction that failed is a result, a broken connection is not.
            end['screen'] = '\n'.join(x.rstrip() for x in self.screen(60).split('\n') if x.strip())[-4000:]
        return end

    def compact(self, arm):
        began = time.time()
        if arm == 'plain':
            self.send('/compact')
            self.wait(lambda: self.read('compacted'), COMPACT_LIMIT, 'no compaction')
        else:
            self.send('/tidemark now')
            line = r'kept \d+ of 100|was not measured|not started|cancelled\.'
            done = []

            def over():
                # TIDEMARK may put off its questions to the next reply. A person would go on working then, and so do we.
                if self.read('compacted') and not done:
                    done.append(time.time())
                return re.search(line, self.screen(200)) or done and time.time() - done[0] > 180
            self.wait(over, COMPACT_LIMIT, 'TIDEMARK said nothing')
        time.sleep(3)
        said = re.findall(r'tidemark: (.*)', self.screen(200))
        return dict(seconds=round(time.time() - began), said=[s.strip() for s in said], **json.loads(self.read('compacted') or '{}'))

    def pause(self):
        """A person reads the reply. If a compaction begins meanwhile, they wait for it."""
        time.sleep(PAUSE)
        began = time.time()
        self.wait(lambda: not re.search(r'preparing to compact|compacting in \d+ s|Compacting conversation', self.screen()), COMPACT_LIMIT, 'a compaction never ended')
        return round(PAUSE + time.time() - began)

    def compactions(self):
        return [json.loads(x) for x in self.read('compactions').split('\n') if x]

    def files(self, folder, pattern):
        r = self.box.run(f"find {folder} -name '{pattern}' -print0 2>/dev/null | xargs -0 -r cat")
        return r.stdout

    def keep(self, name):
        """The project's text files and the session, to look at later. Returns a fingerprint of the project."""
        folder = os.path.join(tasks.HOME, 'results', 'files')
        os.makedirs(folder, exist_ok=True)
        self.box.run("cd / && find app root/.claude/projects -type f \\( -size -4M -o -name '*.jsonl' \\) -not -path '*/.git/*' -not -path '*/node_modules/*' -print0 | xargs -0 grep -lIZ '' | tar czf /out/keep.tgz --null -T -")
        docker('cp', f'{self.box.name}:/out/keep.tgz', os.path.join(folder, name + '.tgz'), check=False)
        return self.box.run("find . -type f -not -path './.git/*' -print0 | xargs -0 grep -lIZ '' | sort -z | xargs -0 sha256sum | sha256sum").stdout[:16]

    def stop(self):
        """End Claude Code properly, so that the session is on disk."""
        self.tmux('send-keys', '-t', 's', 'C-c')
        time.sleep(.3)
        self.tmux('send-keys', '-t', 's', 'C-c')
        for _ in range(20):
            if self.box.run('pgrep -f /opt/claude').returncode:
                break
            time.sleep(.5)
        self.box.run('pkill -9 -f /opt/claude; rm -rf /opt/helper /opt/tidemark')

    def close(self):
        self.tmux('kill-server')
        self.box.__exit__()
        shutil.rmtree(self.dir, ignore_errors=True)


def usage(jsonl):
    """Requests and tokens of a session file, and the size of its last request."""
    seen, last = {}, 0
    for line in jsonl.split('\n'):
        try:
            m = json.loads(line)
        except ValueError:
            continue
        u = (m.get('message') or {}).get('usage') if m.get('type') == 'assistant' and not m.get('isSidechain') else None
        if u:
            seen[m['message'].get('id')] = u
            last = sum(u.get(k) or 0 for k in ('input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'))
    return dict(requests=len(seen), output=sum(u.get('output_tokens') or 0 for u in seen.values()), context=last)


def first_half(task, repeat, tag, half):
    sid = str(uuid.uuid4())
    base = tasks.image(task)
    prepared = tag + '-start'
    with Box(base) as b:
        b.run("mkdir -p /root/.claude; echo '%s' > /root/.claude.json" % json.dumps({'hasCompletedOnboarding': True, 'theme': 'dark', 'projects': {'/app': {'hasTrustDialogAccepted': True}}}), check=True)
        b.commit(prepared)
    s = Session(prepared, ['--session-id', sid])
    try:
        turns = [s.turn(tasks.request(task, n)) for n in range(1, half + 1)]
        used = usage(s.files('/root/.claude/projects', sid + '.jsonl'))
        s.keep(tag.split('/')[1].replace(':', '-'))
        s.stop()
        s.box.commit(tag)
    finally:
        s.close()
        docker('rmi', '-f', prepared, check=False)
    return dict(sid=sid, turns=turns, used=used, score=tasks.score(tag, task, half))


def second_half(task, tag, sid, arm, half, plugin):
    s = Session(tag, ['--resume', sid], plugin if arm == 'tidemark' else None)
    out, tmp = dict(turns=[], scores={}), f'{tag}-{arm}'
    try:
        # Claude Code answers no side request in a resumed session before its first reply. The same words in every arm.
        s.turn('Short break, I am back. Reply with just OK, then we go on.')
        if arm != 'full':
            out['compact'] = s.compact(arm)
        for n in range(half + 1, tasks.rounds(task) + 1):
            out['turns'].append(s.turn(tasks.request(task, n)))
            s.box.commit(tmp)
            out['scores'][n] = tasks.score(tmp, task, n)
            docker('rmi', '-f', tmp, check=False)
        out['used'] = usage(s.files('/root/.claude/projects', sid + '.jsonl'))
        out['project'] = s.keep(tmp.split('/')[1].replace(':', '-'))
        if arm == 'tidemark':
            out['receipt'] = s.files('/root/.claude/plugins/data', 'receipt.json')
            out['map'] = s.files('/root/.claude/plugins/data', 'map.json')
        return out
    finally:
        s.close()
        docker('rmi', '-f', tmp, check=False)


def rest(task, tag, sid, arm, plugin):
    """The harder round: all requests after the first, with compactions that come by themselves."""
    s = Session(tag, ['--resume', sid], plugin if arm == 'tidemark' else None, LARGE if arm == 'full' else SMALL)
    out, tmp = dict(turns=[], scores={}, split=1), f'{tag}-{arm}'
    try:
        s.turn('Short break, I am back. Reply with just OK, then we go on.')
        s.pause()
        for n in range(2, tasks.rounds(task) + 1):
            t = s.turn(tasks.request(task, n))
            s.box.commit(tmp)
            out['scores'][n] = tasks.score(tmp, task, n)
            docker('rmi', '-f', tmp, check=False)
            out['turns'].append(dict(t, pause=s.pause()))
        out['compactions'] = s.compactions()
        out['used'] = usage(s.files('/root/.claude/projects', sid + '.jsonl'))
        out['project'] = s.keep(tmp.split('/')[1].replace(':', '-'))
        if arm == 'tidemark':
            out['own'] = s.files('/root/.claude/plugins/data', 'scores.jsonl')
            out['receipt'] = s.files('/root/.claude/plugins/data', 'receipt.json')
            out['map'] = s.files('/root/.claude/plugins/data', 'map.json')
        return out
    finally:
        s.close()
        docker('rmi', '-f', tmp, check=False)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--engine', choices=['local'], required=True)
    p.add_argument('--task', nargs='*', default=tasks.names(), choices=tasks.names())
    p.add_argument('--repeat', nargs='*', type=int, default=[0])
    p.add_argument('--arm', nargs='*', default=list(ARMS), choices=ARMS)
    p.add_argument('--hard', action='store_true', help='the harder round of PLAN.md')
    p.add_argument('--release', default='v0.1.2')
    p.add_argument('--out', required=True)
    a = p.parse_args()
    plugin = tempfile.mkdtemp(prefix='tm-evidence-plugin-')
    tar = subprocess.run(['git', '-C', REPO, 'archive', f'refs/tags/{a.release}:plugin'], capture_output=True, check=True).stdout
    subprocess.run(['tar', 'x', '-C', plugin], input=tar, check=True)
    done = {}
    if os.path.exists(a.out):
        with open(a.out) as f:
            done = {(r['task'], r['repeat'], r['arm']): r for r in map(json.loads, f) if not r.get('error')}

    def do(task, repeat, arm, work):
        if (task, repeat, arm) in done:
            return done[task, repeat, arm]
        r, began = dict(task=task, repeat=repeat, arm=arm, engine=a.engine, release=a.release), time.time()
        try:
            r.update(work())
        except tasks.NoRoom:
            raise
        except Exception as e:
            r['error'] = str(e)[:800]
        r['seconds'] = round(time.time() - began)
        with open(a.out, 'a') as f:
            f.write(json.dumps(r) + '\n')
        last = list((r.get('scores') or {}).values())[-1:] or [r.get('score')]
        print(task[6:40], repeat, arm, f"{r['seconds']}s", 'ERROR ' + r['error'][:300] if r.get('error') else {k: v for k, v in (last[0] or {}).items() if k != 'by'}, (r.get('compact') or {}).get('said', '') or f"{len(r['compactions'])} compactions" if 'compactions' in r else '', flush=True)
        return r
    try:
        for repeat in a.repeat:
            for task in a.task:
                if not tasks.trusted(task):
                    print(task[6:40], 'left out: its reference solution does not pass here', flush=True)
                    continue
                half = 1 if a.hard else tasks.rounds(task) // 2
                tag = f"{tasks.repository(task)}:{'one' if a.hard else 'half'}-{repeat}"
                first = do(task, repeat, 'first', lambda: first_half(task, repeat, tag, half))
                if first.get('error'):
                    continue
                for arm in a.arm:
                    do(task, repeat, arm, lambda: rest(task, tag, first['sid'], arm, plugin) if a.hard else second_half(task, tag, first['sid'], arm, half, plugin))
                tasks.tidy(task)
    finally:
        shutil.rmtree(plugin)


if __name__ == '__main__':
    main()
