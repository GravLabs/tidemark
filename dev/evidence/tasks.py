"""EvoCode-Bench tasks in containers: build, score, and check that a task can be trusted. See PLAN.md.

The tasks are not ours (https://huggingface.co/datasets/UnipatAI/EvoCodeBench, CC BY-NC 4.0) and are never copied into this repository.

  tasks.py check [name ...]    the reference solution has to pass every round, an empty project must not"""
import glob
import json
import os
import hashlib
import re
import shutil
import subprocess
import sys
import time
import uuid

HOME = os.path.expanduser('~/.cache/tidemark-dev/evocode')
TASKS = os.path.join(HOME, 'tasks')
LIMIT = 1800
# This machine is shared: stop before the disk gets tight, and keep only what one task needs.
FREE_GB = 60
MOST_IMAGES = 6
BUILDER = 'tm-evidence'


def docker(*a, check=True, timeout=None, **kw):
    return subprocess.run(['docker', *a], check=check, capture_output=True, text=True, timeout=timeout, **kw)


def names():
    """All tasks, in an order that nobody picked."""
    return sorted((os.path.basename(p) for p in glob.glob(TASKS + '/theme_*')), key=lambda n: hashlib.sha256(n.encode()).hexdigest())


class NoRoom(Exception):
    pass


def room(patience=6 * 3600):
    """Wait while the disk is tight, since others may be cleaning up. Too many images of ours are our own fault, and stop everything."""
    free = shutil.disk_usage('/').free / 2**30
    if free < FREE_GB:
        print(f'waiting: {free:.0f} GB free on the disk', flush=True)
        end = time.time() + patience
        # A little more than the limit, so that it does not stop again at once.
        while free < FREE_GB + 3 and time.time() < end:
            time.sleep(60)
            free = shutil.disk_usage('/').free / 2**30
        print(f'going on: {free:.0f} GB free' if free >= FREE_GB else 'gave up waiting', flush=True)
    ours = len([x for x in docker('images', '-q', '--filter', 'reference=tm-evidence/*').stdout.split()])
    if free < FREE_GB or ours >= MOST_IMAGES:
        raise NoRoom(f'{free:.0f} GB free on the disk and {ours} images of ours: nothing more is built')


def tidy(task):
    """Everything a finished task leaves: its images and its build cache, which is ours alone."""
    ours = docker('images', '--format', '{{.Repository}}:{{.Tag}}', '--filter', f'reference={repository(task)}').stdout.split()
    if ours:
        docker('rmi', '-f', *ours, check=False)
    docker('buildx', 'prune', '--builder', BUILDER, '-af', check=False)


def rounds(task):
    return len(glob.glob(f'{TASKS}/{task}/steps/round-*'))


def request(task, n):
    with open(f'{TASKS}/{task}/steps/round-{n}/instruction.md') as f:
        return f.read().strip()


def repository(task):
    return 'tm-evidence/' + task.removeprefix('theme_').strip('_')


def image(task):
    tag = repository(task) + ':base'
    if docker('image', 'inspect', tag, check=False).returncode:
        room()
        if docker('buildx', 'inspect', BUILDER, check=False).returncode:
            docker('buildx', 'create', '--name', BUILDER, '--driver', 'docker-container')
        r = docker('buildx', 'build', '--builder', BUILDER, '--load', '-q', '-t', tag, f'{TASKS}/{task}/environment', check=False, timeout=1800)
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
        # The old image goes first; else it stays behind without a name.
        docker('rmi', '-f', tag, check=False)
        room()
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
    last, tag = rounds(task), repository(task) + ':check'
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
    except NoRoom:
        raise
    except Exception as e:
        return dict(task=task, error=str(e)[:400])
    finally:
        docker('rmi', '-f', tag, check=False)


def trusted(task):
    """Whether the reference solution passes at least 98% of the last tests on this machine. Checked once, before any session."""
    path, known = os.path.join(HOME, 'check.jsonl'), {}
    if os.path.exists(path):
        with open(path) as f:
            known = {r['task']: r for r in map(json.loads, f) if not r.get('error')}
    if task not in known:
        known[task] = check(task)
        with open(path, 'a') as f:
            f.write(json.dumps(known[task]) + '\n')
    full = known[task].get('full') or {}
    return bool(full.get('total')) and full['passed'] >= .98 * full['total']


def main():
    # One at a time, and each is gone before the next begins.
    with open(os.path.join(HOME, 'check.jsonl'), 'a') as f:
        for task in sys.argv[2:] or names():
            r = check(task)
            tidy(task)
            f.write(json.dumps(r) + '\n')
            f.flush()
            s = lambda k: (lambda x: x.get('error', '')[:80] or f"{x['passed']}/{x['total']}")(r.get(k) or {'error': 'none'})
            print(r['task'][6:60], r.get('error') or f"empty {s('empty')}  half {s('half')}  full {s('full')}  origins {sorted((r['full'].get('by') or {}))} {r.get('solution', '')}", flush=True)


if __name__ == '__main__':
    main()
