"""EvoCode-Bench tasks in containers: build, score, and check that a task can be trusted. See PLAN.md.

The tasks are not ours (https://huggingface.co/datasets/UnipatAI/EvoCodeBench, CC BY-NC 4.0) and are never copied into this repository.

  tasks.py check [name ...]    the reference solution has to pass every round, an empty project must not"""
import glob
import json
import os
import re
import subprocess
import sys
import uuid
from concurrent.futures import ThreadPoolExecutor

HOME = os.path.expanduser('~/.cache/tidemark-dev/evocode')
TASKS = os.path.join(HOME, 'tasks')
LIMIT = 1800


def docker(*a, check=True, timeout=None, **kw):
    return subprocess.run(['docker', *a], check=check, capture_output=True, text=True, timeout=timeout, **kw)


def names():
    return sorted(os.path.basename(p) for p in glob.glob(TASKS + '/theme_*'))


def rounds(task):
    return len(glob.glob(f'{TASKS}/{task}/steps/round-*'))


def request(task, n):
    with open(f'{TASKS}/{task}/steps/round-{n}/instruction.md') as f:
        return f.read().strip()


def image(task):
    tag = 'tm-evidence/' + task.removeprefix('theme_').strip('_') + ':base'
    if docker('image', 'inspect', tag, check=False).returncode:
        r = docker('build', '-q', '-t', tag, f'{TASKS}/{task}/environment', check=False, timeout=1800)
        if r.returncode:
            raise RuntimeError('build failed: ' + r.stderr[-300:])
    return tag


class Box:
    """A container that is always removed."""

    def __init__(self, img, *args):
        self.name = 'tm-evidence-' + uuid.uuid4().hex[:10]
        docker('run', '-d', '--init', '--name', self.name, '--label', 'tm-evidence', '--memory', '6g', '--cpus', '4', '--pids-limit', '2000', *args, '--entrypoint', 'sleep', img, 'infinity')

    def __enter__(self):
        return self

    def __exit__(self, *_):
        docker('rm', '-f', self.name, check=False)

    def run(self, cmd, timeout=LIMIT, check=False):
        return docker('exec', '-w', '/app', self.name, 'bash', '-c', cmd, check=check, timeout=timeout)

    def put(self, src, dst):
        docker('cp', src, f'{self.name}:{dst}')

    def commit(self, tag):
        docker('commit', self.name, tag)
        return tag


def parse(text):
    """All cases, and the cases by the round that asked for them."""
    m = re.findall(r'^CASE_SUMMARY total_cases=(\d+) success_count=(\d+)', text, re.M)
    by = {int(o): [int(s), int(t)] for o, t, s in re.findall(r'^CASE_SUMMARY_BY_ORIGIN origin_step=\D*(\d+)\S* total_cases=(\d+) success_count=(\d+)', text, re.M)}
    return dict(passed=int(m[-1][1]), total=int(m[-1][0]), by=by) if m else None


def score(img, task, n):
    """Run round n's tests on a copy of the project. The session never sees them."""
    with Box(img) as b:
        b.run('rm -rf /tests /logs/verifier; mkdir -p /logs/verifier')
        b.put(f'{TASKS}/{task}/steps/round-{n}/tests', '/tests')
        try:
            r = b.run('bash /tests/test.sh')
        except subprocess.TimeoutExpired:
            return dict(error='the tests took too long')
        out = parse(r.stdout + r.stderr)
        return out or dict(error='no result: ' + (r.stdout + r.stderr)[-300:])


def check(task):
    last, tag = rounds(task), f'tm-evidence/check-{uuid.uuid4().hex[:8]}'
    try:
        base = image(task)
        out = dict(task=task, rounds=last, empty=score(base, task, last))
        with Box(base) as b:
            for n in range(1, last + 1):
                b.run('rm -rf /solution; mkdir /solution')
                b.put(f'{TASKS}/{task}/steps/round-{n}/solution/.', '/solution')
                r = b.run('bash /solution/solve.sh')
                if r.returncode:
                    out['solution'] = f'round {n} failed: ' + r.stderr[-200:]
                if n in (last // 2, last):
                    b.commit(tag)
                    out['half' if n < last else 'full'] = score(tag, task, n)
        return out
    except Exception as e:
        return dict(task=task, error=str(e)[:400])
    finally:
        docker('rmi', '-f', tag, check=False)


def main():
    who = sys.argv[2:] or names()
    with ThreadPoolExecutor(4) as pool, open(os.path.join(HOME, 'check.jsonl'), 'a') as f:
        for r in pool.map(check, who):
            f.write(json.dumps(r) + '\n')
            f.flush()
            s = lambda k: (lambda x: x.get('error', '')[:80] or f"{x['passed']}/{x['total']}")(r.get(k) or {'error': 'none'})
            print(r['task'][6:60], r.get('error') or f"empty {s('empty')}  half {s('half')}  full {s('full')}  origins {sorted((r['full'].get('by') or {}))} {r.get('solution', '')}", flush=True)


if __name__ == '__main__':
    main()
