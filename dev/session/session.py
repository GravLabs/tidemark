#!/usr/bin/env python3
"""Start, drive and stop a throwaway Claude Code session for TIDEMARK tests.

Every run gets a fresh temporary HOME, CLAUDE_CONFIG_DIR, project folder and
state folder, made with mktemp under /tmp (not under the home folder: Claude
Code reads .mcp.json and CLAUDE.md from parent folders). Claude Code is the
pinned binary by full path, loaded with env -i and a dummy token, and the
plugin only through --plugin-dir. tmux gets its own -L name on every command,
including kill-server, and TMUX is unset for them. Only processes this
harness started, by recorded pid, are stopped.

Usage: session.py <command> [args]
  start                     start the fake API and a session with plugin/
  say TEXT                  type a line and press Enter
  key KEY                   press a key (e.g. Escape)
  show [lines]              print the screen
  wait-log TEXT             wait until some request holds TEXT (60s limit)
  wait-kind KIND            wait until a request of KIND arrives (60s limit)
  set-tokens N              change the reported token count while running
  set-replies JSON          change the scripted replies while running
  stop                      stop everything this run started and clean up
"""
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
# The pinned build, or another one to check (the same variable as check.sh).
CLAUDE = os.environ.get('TIDEMARK_CLAUDE') or os.path.expanduser('~/.local/share/claude/versions/2.1.357')
# In a folder of our own: anyone can plant a file at a fixed path in /tmp, and
# stop deletes the folder the manifest names.
MANIFEST = os.environ.get('TIDEMARK_MANIFEST') or os.path.join(os.path.expanduser('~/.cache/tidemark-dev'), 'session-run.json')
TIMEOUT = 60


def fail(message):
    print('session.py: ' + message, file=sys.stderr)
    sys.exit(1)


def tmux(args):
    env = dict(os.environ)
    env.pop('TMUX', None)
    return subprocess.run(['tmux'] + args, env=env, capture_output=True, text=True)


def read(path):
    with open(path) as f:
        return f.read().strip()


def manifest():
    try:
        with open(MANIFEST) as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write_manifest(data):
    os.makedirs(os.path.dirname(os.path.abspath(MANIFEST)), mode=0o700, exist_ok=True)
    # One step: write a temp file and rename, so a reader never sees half.
    # Every run also keeps its own file, named after its root, so concurrent
    # runs never overwrite each other's record.
    tmp = MANIFEST + '.tmp'
    with open(tmp, 'w') as f:
        json.dump(data, f)
    os.replace(tmp, MANIFEST)
    own = MANIFEST + '.' + os.path.basename(data['root'])
    tmp2 = own + '.tmp'
    with open(tmp2, 'w') as f:
        json.dump(data, f)
    os.replace(tmp2, own)


def log_path(m):
    return os.path.join(m['state'], 'api.log')


def log_records(m):
    path = log_path(m)
    try:
        with open(path) as f:
            return [json.loads(line) for line in f if line.strip()]
    except OSError:
        return []


def wait_for(predicate, what, timeout=TIMEOUT):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.2)
    fail('timed out waiting for ' + what)


def remove_root(root):
    # Only what start made, and only ours.
    if re.fullmatch(r'/tmp/tidemark-session-[A-Za-z0-9_]{8}', root or '') and os.path.isdir(root) and not os.path.islink(root) \
            and os.stat(root).st_uid == os.getuid():
        shutil.rmtree(root, ignore_errors=True)


def cmd_start(plugin_dir=None, no_data=False):
    leftover = manifest()
    if leftover is not None:
        # Recover from a leftover run file when its folder is gone or its
        # processes are dead.
        alive = os.path.isdir(leftover['root'])
        if alive and leftover.get('api_pid') is not None:
            try:
                os.kill(leftover['api_pid'], 0)
            except ProcessLookupError:
                alive = False
        if not alive:
            remove_root(leftover['root'])
            try:
                os.remove(MANIFEST)
            except OSError:
                pass
        else:
            fail('a run is already recorded; stop it first')
    if not os.path.exists(CLAUDE):
        fail('pinned Claude Code not found at ' + CLAUDE)
    root = tempfile.mkdtemp(prefix='tidemark-session-', dir='/tmp')
    home = os.path.join(root, 'home')
    cfg = os.path.join(root, 'cfg')
    proj = os.path.join(root, 'proj')
    state = os.path.join(root, 'state')
    for d in (home, cfg, proj, state):
        os.makedirs(d)
    # Claude Code settings for this run, as JSON, for tests that need some.
    if os.environ.get('TIDEMARK_SEED_DATA'):
        # Files the plugin should find in its data folder, dates kept.
        shutil.copytree(os.environ['TIDEMARK_SEED_DATA'], os.path.join(cfg, 'plugins', 'data', 'tidemark-inline'))
    if os.environ.get('TIDEMARK_SETTINGS'):
        with open(os.path.join(cfg, 'settings.json'), 'w') as f:
            f.write(os.environ['TIDEMARK_SETTINGS'])
    tmux_name = 'tidemark-' + os.path.basename(root)

    # Record the run as soon as the temporary folder exists, and add the
    # process id and tmux name as they appear, so stop always works.
    data = {'root': root, 'home': home, 'cfg': cfg, 'proj': proj, 'state': state,
            'tmux': None, 'api_pid': None}
    write_manifest(data)

    def note(**extra):
        data.update(extra)
        write_manifest(data)

    try:
        # Load a copy of the plugin, not the repo folder: Claude Code writes
        # type files and a tsconfig.json into any plugin folder it loads.
        plugin_copy = os.path.join(state, 'plugin')
        shutil.copytree(
            os.path.join(REPO, 'plugin'),
            plugin_copy,
            # Only the generated types; plugin/types/ is ours and must load.
            ignore=lambda folder, names: [n for n in names if n == 'tsconfig.json' or
                                          (n == 'types' and os.path.basename(folder) == '.claude-plugin')],
        )

        api = subprocess.Popen(
            [sys.executable, os.path.join(HERE, 'fake-api.py'), '--state', state],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        note(api_pid=api.pid)
        deadline = time.time() + 10
        while not os.path.exists(os.path.join(state, 'port')):
            if api.poll() is not None:
                fail('fake API exited during start')
            if time.time() > deadline:
                fail('fake API did not write its port file')
            time.sleep(0.05)
        port = read(os.path.join(state, 'port'))

        claude_cmd = [
            CLAUDE,
            '--model', 'claude-sonnet-5-6',
            '--plugin-dir', plugin_dir or plugin_copy,
            '--debug-file', os.path.join(state, 'debug.log'),
        ]
        env = [
            'env', '-i',
            'HOME=' + home,
            'PATH=/usr/bin:/bin',
            'TERM=xterm-256color',
            'LANG=C.UTF-8',
            'CLAUDE_CONFIG_DIR=' + cfg,
            'ANTHROPIC_BASE_URL=http://127.0.0.1:' + port,
            'ANTHROPIC_AUTH_TOKEN=dummy',
            'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1',
            'DISABLE_AUTOUPDATER=1',
        ]
        if no_data:
            env.append('CLAUDE_PLUGIN_DATA=')
        result = tmux(['-L', tmux_name, 'new-session', '-d', '-s', 's', '-c', proj] + env + claude_cmd)
        if result.returncode != 0:
            fail('tmux new-session failed: ' + result.stderr.strip())
        note(tmux=tmux_name)

        # Dismiss first-run prompts by watching the screen, not by sleeping: a
        # theme picker and the welcome screen ask for Enter, the folder-trust
        # question needs Down and Enter. The main prompt's status line ends
        # the loop; if it never appears, stop everything and fail.
        deadline = time.time() + 30
        while time.time() < deadline:
            screen = tmux(['-L', tmux_name, 'capture-pane', '-p', '-t', 's']).stdout
            if 'Press Enter to continue' in screen:
                tmux(['-L', tmux_name, 'send-keys', '-t', 's', 'Enter'])
            elif 'Trust this folder?' in screen:
                tmux(['-L', tmux_name, 'send-keys', '-t', 's', 'Down'])
                tmux(['-L', tmux_name, 'send-keys', '-t', 's', 'Enter'])
            elif 'enter to continue' in screen and 'navigate' in screen:
                tmux(['-L', tmux_name, 'send-keys', '-t', 's', 'Enter'])
            elif 'shift+tab to cycle' in screen:
                break
            time.sleep(0.3)
        else:
            fail('the main prompt did not appear in time')
    except SystemExit:
        cmd_stop()
        raise
    except Exception as e:
        print('session.py: ' + str(e), file=sys.stderr)
        cmd_stop()
        sys.exit(1)

    print('started: tmux ' + tmux_name + ', api pid ' + str(data['api_pid']) + ', root ' + root)


def cmd_say(text):
    m = manifest()
    if m is None:
        fail('no run recorded')
    r = tmux(['-L', m['tmux'], 'send-keys', '-t', 's', '-l', text])
    if r.returncode != 0:
        fail('send-keys failed: ' + r.stderr.strip())
    # An Enter sent before the text is drawn can get lost, so wait for the text.
    deadline = time.time() + 10
    while time.time() < deadline:
        screen = tmux(['-L', m['tmux'], 'capture-pane', '-p', '-t', 's']).stdout
        if text[:20] in screen:
            break
        time.sleep(0.1)
    time.sleep(0.3)
    tmux(['-L', m['tmux'], 'send-keys', '-t', 's', 'Enter'])


def cmd_type(text):
    m = manifest()
    if m is None:
        fail('no run recorded')
    r = tmux(['-L', m['tmux'], 'send-keys', '-t', 's', '-l', text])
    if r.returncode != 0:
        fail('send-keys failed: ' + r.stderr.strip())


def cmd_key(key):
    m = manifest()
    if m is None:
        fail('no run recorded')
    r = tmux(['-L', m['tmux'], 'send-keys', '-t', 's', key])
    if r.returncode != 0:
        fail('send-keys failed: ' + r.stderr.strip())


def cmd_show(lines):
    m = manifest()
    if m is None:
        fail('no run recorded')
    r = tmux(['-L', m['tmux'], 'capture-pane', '-p', '-t', 's'])
    out = [line for line in r.stdout.splitlines() if line.strip()]
    print('\n'.join(out[-int(lines):]))


def cmd_wait_log(text):
    m = manifest()
    if m is None:
        fail('no run recorded')
    wait_for(lambda: any(text in t for rec in log_records(m) for t in rec.get('user_texts', [])),
             'request holding ' + repr(text))
    print('logged: ' + text)


def cmd_wait_kind(kind):
    m = manifest()
    if m is None:
        fail('no run recorded')
    wait_for(lambda: any(rec['kind'] == kind for rec in log_records(m)),
             'request of kind ' + kind)
    print('logged: ' + kind)


def cmd_set_tokens(value):
    m = manifest()
    if m is None:
        fail('no run recorded')
    with open(os.path.join(m['state'], 'tokens'), 'w') as f:
        f.write(value)


def cmd_set_replies(value):
    m = manifest()
    if m is None:
        fail('no run recorded')
    with open(os.path.join(m['state'], 'replies'), 'w') as f:
        f.write(value)


def cmd_stop():
    m = manifest()
    if m is None:
        print('nothing recorded')
        return
    if m.get('tmux'):
        tmux(['-L', m['tmux'], 'kill-server'])
    if m.get('api_pid') is not None:
        try:
            os.kill(m['api_pid'], signal.SIGTERM)
        except ProcessLookupError:
            pass
        else:
            deadline = time.time() + 5
            while time.time() < deadline:
                try:
                    os.kill(m['api_pid'], 0)
                except ProcessLookupError:
                    break
                time.sleep(0.1)
            else:
                try:
                    os.kill(m['api_pid'], signal.SIGKILL)
                except ProcessLookupError:
                    pass
    remove_root(m['root'])
    # Delete only our own manifest, never a newer run's.
    own = MANIFEST + '.' + os.path.basename(m['root'])
    try:
        os.remove(own)
    except OSError:
        pass
    current = manifest()
    if current is not None and current.get('root') == m['root']:
        try:
            os.remove(MANIFEST)
        except OSError:
            pass
    print('stopped and cleaned ' + m['root'])


COMMANDS = {
    'start': cmd_start,
    'say': cmd_say,
    'type': cmd_type,
    'key': cmd_key,
    'show': cmd_show,
    'wait-log': cmd_wait_log,
    'wait-kind': cmd_wait_kind,
    'set-tokens': cmd_set_tokens,
    'set-replies': cmd_set_replies,
    'stop': cmd_stop,
}

if len(sys.argv) < 2 or sys.argv[1] not in COMMANDS:
    print(__doc__)
    sys.exit(2)
command = sys.argv[1]
rest = sys.argv[2:]
if command == 'show':
    COMMANDS[command](rest[0] if rest else '25')
elif command == 'start' and len(rest) > 0 and rest[0] == '--no-data':
    COMMANDS['start'](None, True)
elif command == 'start' and len(rest) > 0:
    COMMANDS['start'](rest[0])
elif command in ('say', 'type', 'key', 'wait-log', 'wait-kind', 'set-tokens', 'set-replies'):
    if not rest:
        fail(command + ' needs an argument')
    COMMANDS[command](rest[0])
else:
    COMMANDS[command]()