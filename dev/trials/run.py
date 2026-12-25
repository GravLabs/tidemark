#!/usr/bin/env python3
"""Play scripted conversations in throwaway sessions and measure what compaction loses. See README.md."""
import argparse
import itertools
import json
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile
import time

from scenarios import SCENARIOS, build, facts_at

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
CLAUDE = os.path.expanduser('~/.local/share/claude/versions/2.1.357')
SUMMARY = {
    'normal': None,
    'brief': 'Write at most 80 words in total.',
    'poor': 'Write at most three sentences. Keep only the overall goal. Leave out decisions, reasons, names, numbers and next steps.',
}
COMMON = dict(PATH='/usr/bin:/bin', TERM='xterm-256color', LANG='C.UTF-8', DISABLE_AUTOUPDATER='1',
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1', CLAUDE_CODE_DISABLE_AUTO_MEMORY='1')


def environment(engine, root):
    """local: a local model, in a config folder of its own. cloud: your normal CLI login, without your
    settings, hooks, plugins or MCP servers."""
    if engine.startswith('fake:'):
        cfg = os.path.join(root, 'cfg')
        os.makedirs(cfg)
        with open(os.path.join(cfg, '.claude.json'), 'w') as f:
            json.dump({'hasCompletedOnboarding': True, 'theme': 'dark'}, f)
        return dict(COMMON, HOME=os.path.join(root, 'home'), CLAUDE_CONFIG_DIR=cfg, ANTHROPIC_BASE_URL='http://127.0.0.1:' + engine[5:], ANTHROPIC_AUTH_TOKEN='dummy'), ['--model', 'claude-sonnet-5-6']
    if engine == 'cloud':
        return dict(COMMON, HOME=os.path.expanduser('~')), ['--model', 'claude-sonnet-5-6', '--effort', 'low']
    # A Claude Code settings file whose `env` points at the local model.
    with open(os.environ.get('TIDEMARK_LOCAL_SETTINGS') or os.path.join(REPO, 'pods/.claude/settings.local.json')) as f:
        env = json.load(f)['env']
    keep = {k: v for k, v in env.items() if k.startswith('ANTHROPIC_') or k in ('CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'CLAUDE_CODE_EFFORT_LEVEL')}
    cfg = os.path.join(root, 'cfg')
    os.makedirs(cfg)
    with open(os.path.join(cfg, '.claude.json'), 'w') as f:
        json.dump({'hasCompletedOnboarding': True, 'theme': 'dark'}, f)
    return dict(COMMON, **keep, HOME=os.path.join(root, 'home'), CLAUDE_CONFIG_DIR=cfg), []


def filler(path, seed, lines=420):
    """A made-up service log, about 15,000 tokens. It holds none of the facts."""
    r = random.Random(seed)
    parts = ['cache', 'mailer', 'search', 'thumbs', 'billing', 'session', 'feed']
    acts = ['finished batch', 'retried call', 'opened pool', 'skipped empty page', 'renewed lease', 'closed idle handle']
    with open(path, 'w') as f:
        for i in range(lines):
            f.write(f'{r.randrange(24):02}:{r.randrange(60):02}:{r.randrange(60):02} {r.choice(parts)} {r.choice(acts)} '
                    f'item={r.randrange(16**6):06x} took={r.randrange(4, 900)}ms queue={r.randrange(90)}\n')


class Session:
    def __init__(self, engine, scenario, seed, reads, commit, resume=None):
        """resume(config folder, project folder) may write a session file; it returns the id to resume."""
        self.root = tempfile.mkdtemp(prefix='tidemark-trial-', dir='/tmp')
        self.out = os.path.join(self.root, 'out')
        self.proj = os.path.join(self.root, 'proj')
        for d in ('home', 'out', 'proj/logs'):
            os.makedirs(os.path.join(self.root, d))
        for i in range(reads):
            filler(os.path.join(self.proj, 'logs', f'part-{i + 1}.log'), f'{scenario}/{seed}/{i}')
        mod = os.path.join(self.root, 'mod')
        shutil.copytree(os.path.join(HERE, 'mod'), mod)
        # The committed plugin code, not whatever is being edited right now.
        tar = subprocess.run(['git', '-C', REPO, 'archive', commit + ':plugin', 'src'], capture_output=True, check=True).stdout
        subprocess.run(['tar', 'x', '-C', mod], input=tar, check=True)
        reg = os.path.join(mod, 'hooks', 'register.ts')
        with open(reg) as f:
            text = f.read().replace('@OUT@', self.out)
        with open(reg, 'w') as f:
            f.write(text)
        env, args = environment(engine, self.root)
        if resume:
            if engine == 'local':
                env['CLAUDE_CODE_MAX_CONTEXT_TOKENS'] = '512000'
            args = [*args, '--resume', resume(env.get('CLAUDE_CONFIG_DIR') or os.path.join(env['HOME'], '.claude'), self.proj)]
        # The start script reads the environment from a private file, so no token appears in a process list.
        start = os.path.join(self.root, 'start.json')
        with os.fdopen(os.open(start, os.O_WRONLY | os.O_CREAT, 0o600), 'w') as f:
            json.dump({'env': env, 'cwd': self.proj, 'argv': [CLAUDE, *args, '--setting-sources', 'project', '--strict-mcp-config', '--no-chrome',
                       '--plugin-dir', mod, '--tools', 'Read', '--permission-mode', 'dontAsk', '--debug-file', os.path.join(self.out, 'debug.log')]}, f)
        self.name = os.path.basename(self.root)
        self.tmux('new-session', '-d', '-s', 's', '-x', '160', '-y', '50',
                  f"python3 -c \"import json,os; p='{start}'; s=json.load(open(p)); os.unlink(p); os.chdir(s['cwd']); os.execve(s['argv'][0], s['argv'], s['env'])\"")
        self.wait_ready()

    def tmux(self, *a):
        env = {k: v for k, v in os.environ.items() if k != 'TMUX'}
        return subprocess.run(['tmux', '-L', self.name, *a], env=env, capture_output=True, text=True).stdout

    def screen(self):
        return self.tmux('capture-pane', '-p', '-t', 's')

    def wait_ready(self):
        end = time.time() + 60
        while time.time() < end:
            s = self.screen()
            if 'rust this folder' in s and self.name in s and '❯ No, exit' in s:
                self.tmux('send-keys', '-t', 's', 'Down')
                time.sleep(.4)
                self.tmux('send-keys', '-t', 's', 'Enter')
                time.sleep(2)
            elif os.path.exists(self.out + '/ready') and 'shift+tab' in s:
                time.sleep(1)
                return
            time.sleep(.4)
        raise RuntimeError('no prompt: ' + ' / '.join(x.strip() for x in self.screen().split('\n') if x.strip())[-600:])

    def type(self, text):
        self.tmux('send-keys', '-t', 's', '-l', text)
        time.sleep(.5)
        self.tmux('send-keys', '-t', 's', 'Enter')

    def turn(self, text, limit=180):
        p = self.out + '/turn'
        was = open(p).read() if os.path.exists(p) else ''
        self.type(text)
        end = time.time() + limit
        while time.time() < end:
            time.sleep(.3)
            now = open(p).read() if os.path.exists(p) else ''
            if now and now != was:
                if not now.endswith('answer'):
                    raise RuntimeError('the turn ended with: ' + now)
                time.sleep(.8)
                return
        raise RuntimeError('no reply to: ' + text[:60])

    def trial(self, tag, ask, limit=400):
        with open(f'{self.out}/ask-{tag}.json', 'w') as f:
            json.dump(ask, f)
        self.type('/trial ' + tag)
        end = time.time() + limit
        while time.time() < end:
            time.sleep(1)
            try:
                with open(f'{self.out}/round-{tag}.json') as f:
                    r = json.load(f)
                if r.get('done'):
                    return r
            except (OSError, ValueError):
                pass
        raise RuntimeError('the trial did not finish')

    def close(self, keep):
        self.tmux('kill-server')
        if not keep:
            # Claude Code can still write for a moment while it shuts down.
            for _ in range(20):
                shutil.rmtree(self.root, ignore_errors=True)
                time.sleep(.5)
                if not os.path.exists(self.root):
                    break


# Questions in one request; see ask() in mod/hooks/register.ts.
PER_REQUEST = {'local': 25, 'cloud': 70}


def hidden(facts):
    # Numbered like the plugin's own probes: Sonnet copies the ids in the prompt's example (p1, p2) when ours differ.
    return [dict(id=f'p{i + 1}', entry=f['id'], kind=f['kind'], grade='model', question=f['question'], expected=f['expected']) for i, f in enumerate(facts)]


def play(engine, name, seed, summary, reads, rounds, restore, keep, commit):
    s = build(name, seed)
    n = len(s['turns'])
    ends = [round(n * (i + 1) / rounds) for i in range(rounds)]
    result = dict(engine=engine, scenario=name, seed=seed, summary=summary, reads=reads, rounds=rounds, plugin=commit, values=s['values'], measured=[], started=time.time())
    session = None
    try:
        session = Session(engine, name, seed, reads, commit)
        spread = [round((i + 1) * n / (reads + 1)) for i in range(reads)]
        for t, text in enumerate(s['turns'], 1):
            session.turn(text)
            for i, at in enumerate(spread):
                if at == t:
                    session.turn(f'Before we go on, read logs/part-{i + 1}.log and tell me in one sentence which service looks busiest.')
            if t in ends:
                facts = facts_at(s['facts'], t)
                r = session.trial(str(ends.index(t) + 1), dict(hidden=hidden(facts), instructions=SUMMARY[summary], restore=restore))
                r['turn'], r['turns'] = t, n
                if restore and r.get('note'):
                    session.turn('Thanks. Reply with just OK.')
                    r['restored'] = session.trial(f'{ends.index(t) + 1}-restored', dict(hidden=hidden(facts), only=True)).get('hiddenRestored')
                result['measured'].append(r)
                if r.get('error'):
                    raise RuntimeError(r['error'])
    except Exception as e:
        result['error'] = str(e)
    finally:
        if session:
            session.close(keep)
            if keep:
                result['folder'] = session.root
    result['seconds'] = round(time.time() - result.pop('started'))
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--engine', choices=['local', 'cloud'], required=True)
    p.add_argument('--scenario', nargs='*', default=list(SCENARIOS), choices=list(SCENARIOS))
    p.add_argument('--summary', nargs='*', default=['normal', 'brief', 'poor'], choices=list(SUMMARY))
    p.add_argument('--seed', nargs='*', type=int, default=[0])
    p.add_argument('--reads', nargs='*', type=int, default=[0], help='log files read along the way, about 15,000 tokens each')
    p.add_argument('--rounds', type=int, default=1, help='measured compactions in one session')
    p.add_argument('--restore', action='store_true', help='put lost items back and ask the hidden questions again')
    p.add_argument('--keep', action='store_true', help='keep the session folders')
    p.add_argument('--commit', default='HEAD', help='plugin version to test; 3789c99 or later')
    p.add_argument('--out', required=True, help='results file, one JSON line per session; finished runs in it are skipped')
    a = p.parse_args()
    key = lambda r: (r['engine'], r['scenario'], r['seed'], r['summary'], r['reads'], r['rounds'])
    done = set()
    if os.path.exists(a.out):
        with open(a.out) as f:
            done = {key(r) for r in map(json.loads, f) if not r.get('error')}
    commit = subprocess.run(['git', '-C', REPO, 'rev-parse', '--short', a.commit], capture_output=True, text=True, check=True).stdout.strip()
    failed = 0
    for reads, seed, name, summary in itertools.product(a.reads, a.seed, a.scenario, a.summary):
        if (a.engine, name, seed, summary, reads, a.rounds) in done:
            continue
        r = play(a.engine, name, seed, summary, reads, a.rounds, a.restore, a.keep, commit)
        with open(a.out, 'a') as f:
            f.write(json.dumps(r) + '\n')
        failed += bool(r.get('error'))
        print(a.engine, name, summary, 'seed', seed, 'reads', reads, f"{r['seconds']}s", 'ERROR ' + r['error'][:200] if r.get('error') else 'ok', flush=True)
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
