#!/usr/bin/env python3
"""Is there a reason to publish a new version today? Looks at:

  - Claude Code releases we have not tested: installs the newest one in a folder of its own and runs every test on it
  - security: GitHub's alerts and private reports, Semgrep and Gitleaks on the current code
  - libraries: the plugin has none; the GitHub actions our checks use may have newer releases
  - the repository: failed checks, open issues and pull requests

Prints what is new since the last run, and everything with --all. Changes nothing outside ~/.cache/tidemark-dev.
Exits 0 when nothing needs attention, 1 when something does, 2 when a check could not be made."""
import json
import os
import re
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CACHE = os.path.expanduser('~/.cache/tidemark-dev')
STATE = os.path.join(CACHE, 'daily.json')
REPO = 'GravLabs/tidemark'
found, blind = {}, []


def run(*cmd, cwd=ROOT, timeout=600, env=None):
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout, env=env)


def gh(path, *more):
    r = run('gh', 'api', *more, f'repos/{path}', timeout=60)
    if r.returncode:
        raise RuntimeError(r.stderr.strip().split('\n')[0][:150])
    return r.stdout


def gh_all(path):
    """Every page of a list. gh prints the pages one behind the other."""
    text, out = gh(path, '--paginate').strip(), []
    while text:
        page, end = json.JSONDecoder().raw_decode(text)
        out += page
        text = text[end:].strip()
    return out


def number(v):
    return tuple(int(x) for x in v.split('.')[:3])


def tested():
    with open(os.path.join(ROOT, 'plugin/src/notices.ts')) as f:
        return re.findall(r"'([\d.]+)'", re.search(r'TESTED = \[(.*?)\]', f.read()).group(1))


def claude_code():
    newest = json.loads(run('npm', 'view', '@anthropic-ai/claude-code', 'dist-tags', '--json', timeout=60).stdout)['latest']
    if number(newest) <= max(map(number, tested())):
        return
    home = os.path.join(CACHE, 'claude', newest)
    claude = os.path.join(home, 'node_modules/.bin/claude')
    if not os.path.exists(claude):
        os.makedirs(home, mode=0o700, exist_ok=True)
        r = run('npm', 'install', '--prefix', home, '--no-audit', '--no-fund', f'@anthropic-ai/claude-code@{newest}')
        if r.returncode:
            raise RuntimeError(f'Claude Code {newest} did not install')
    claude = os.path.realpath(claude)
    env = dict(os.environ, TIDEMARK_CLAUDE=claude)
    unit = run('./check.sh', env=env)
    session = run('dev/session/all', claude, timeout=3000)
    bad = re.findall(r'^\(fail\) (.*?) \[', unit.stdout + unit.stderr, re.M) + re.findall(r'^(\w+): failed \(try 2\)', session.stdout, re.M)
    if unit.returncode or session.returncode:
        found[f'claude-{newest}-fails'] = f'Claude Code {newest}: tests FAIL: {", ".join(bad[:8]) or "see the output of check.sh"}'
    else:
        found[f'claude-{newest}-passes'] = f'Claude Code {newest}: every test passes. Add it to TESTED in plugin/src/notices.ts and release, or people see "not tested".'


def alerts():
    for kind, name in (('dependabot/alerts', 'dependency alert'), ('secret-scanning/alerts', 'secret alert')):
        for a in gh_all(f'{REPO}/{kind}?state=open'):
            found[f'{kind}-{a["number"]}'] = f'{name} {a["number"]}: {a.get("secret_type_display_name") or a.get("security_advisory", {}).get("summary")}'
    for a in gh_all(f'{REPO}/security-advisories?per_page=50'):
        if a['state'] in ('triage', 'draft'):
            found[f'advisory-{a["ghsa_id"]}-{a["state"]}'] = f'private security report {a["ghsa_id"]} ({a["severity"]}): needs an answer'


def scanners():
    # A clean copy: only what is committed.
    with tempfile.TemporaryDirectory(prefix='tidemark-daily-') as d:
        if run('git', 'clone', '-q', ROOT, d + '/r').returncode:
            raise RuntimeError('could not copy the repository')
        r = run('uvx', 'semgrep', 'scan', '--metrics=off', '--quiet', '--json', *(x for c in ('security-audit', 'secrets', 'typescript', 'python', 'github-actions') for x in ('--config', 'p/' + c)), '.', cwd=d + '/r')
        for x in json.loads(r.stdout)['results']:
            found[f'semgrep-{x["check_id"]}-{x["path"]}'] = f'Semgrep: {x["path"]}:{x["start"]["line"]}: {x["check_id"].split(".")[-1]}'
        r = run('docker', 'run', '--rm', '--pull', 'always', '-v', d + '/r:/r:ro', 'ghcr.io/gitleaks/gitleaks:latest', 'git', '/r', '--no-banner', '--redact')
        if r.returncode == 1:
            found['gitleaks'] = 'Gitleaks found a possible secret in the history'
        elif r.returncode:
            raise RuntimeError('Gitleaks did not run')


def actions():
    folder = os.path.join(ROOT, '.github/workflows')
    used = set()
    for n in os.listdir(folder):
        with open(os.path.join(folder, n)) as f:
            used |= set(re.findall(r'uses: ([\w-]+/[\w-]+)@[0-9a-f]{40} # (v[\d.]+)', f.read()))
    for name, version in sorted(used):
        newest = json.loads(gh(f'{name}/releases/latest'))['tag_name']
        if newest != version:
            found[f'{name}-{newest}'] = f'{name} {newest} is out; our checks use {version} (no release needed)'


def repository():
    runs = json.loads(gh(f'{REPO}/actions/workflows/checks.yml/runs?branch=main&status=completed&per_page=1'))['workflow_runs']
    if runs and runs[0]['conclusion'] not in ('success', 'cancelled'):
        found[f'run-{runs[0]["id"]}'] = f'the last checks on main ended with {runs[0]["conclusion"]}: {runs[0]["html_url"]}'
    for i in gh_all(f'{REPO}/issues?state=open'):
        found[f'issue-{i["number"]}-{i["updated_at"]}'] = f'{"pull request" if "pull_request" in i else "issue"} {i["number"]}: {i["title"][:90]}'


def main():
    for check in (claude_code, alerts, scanners, actions, repository):
        try:
            check()
        except Exception as e:
            blind.append(f'{check.__name__}: {str(e)[:200]}')
    try:
        with open(STATE) as f:
            known = set(json.load(f))
    except (OSError, ValueError):
        known = set()
    show = set(found) if '--all' in sys.argv else set(found) - known
    for k in sorted(show):
        print('NEW  ' if k not in known else 'OPEN ', found[k])
    for b in blind:
        print('COULD NOT CHECK ', b)
    if len(found) > len(show):
        print(f'{len(found) - len(show)} known and still open; --all shows them')
    if not found and not blind:
        print('Nothing needs attention.')
    os.makedirs(CACHE, mode=0o700, exist_ok=True)
    # What could not be checked keeps its known findings.
    with open(STATE, 'w') as f:
        json.dump(sorted(set(found) | (known if blind else set())), f)
    return 2 if blind else 1 if show else 0


if __name__ == '__main__':
    sys.exit(main())
