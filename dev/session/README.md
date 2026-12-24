# Throwaway-session test harness

Runs the TIDEMARK plugin inside a throwaway Claude Code session against a fake
local API, so unit tests are not the only evidence. Lives outside `plugin/`,
so it never ships.

## Files

- `fake-api.py` — fake Anthropic API, standard library only. Listens on
  127.0.0.1 on a free port (written to `<state>/port`), logs one JSON line per
  request to `<state>/api.log`. Answers normal turns, forks and the compaction
  summary. `<state>/tokens` and `<state>/replies` are re-read on every request,
  so the reported token count and the scripted replies can change while a
  session runs.
- `session.py` — start, type a line (`say`), press a key (`key`), show the
  screen (`show`), wait for a request (`wait-log`, `wait-kind`), change the
  fake API's behaviour (`set-tokens`, `set-replies`), and stop (`stop`).
- `selftest` — the full check: starts a session with the plugin from `plugin/`,
  sends two prompts, runs `/compact`, sends a third prompt, and confirms from
  the request log that the request after the compaction holds the summary and
  not the first prompt. Exits 0 or 1 and always cleans up.
- `check-log.py` — the log check `selftest` uses.
- `nowtest` — the session test for the `/tidemark now` path: run 1 checks a
  measured cycle with one lost item (score below 100, one restore note holding
  only that item, a RESTORED receipt after the next turn, no question or answer
  text in the summary request); run 2 checks that a draft typed during
  preparation stops the compaction; run 3 checks that a first map without
  next_step is retried and the cycle still ends measured. `replies-now.json`
  run C checks a failed audit gives PARTIAL and names what is missing, and
  run D checks a session closed before the audit leaves an UNCHECKED receipt
  with its score. `replies-now.json`, `replies-run3.json` and
  `replies-partial.json` script the fake API's
  map, quiz and grader replies; `check-now.py` and `check-draft.py` do the
  checking.

## Running

```sh
dev/session/selftest          # exits 0 on success, always cleans up
./check.sh                    # unit tests, unaffected by this harness
```

Drive a session by hand:

```sh
python3 dev/session/session.py start
python3 dev/session/session.py say "hello"
python3 dev/session/session.py wait-log hello
python3 dev/session/session.py show 20
python3 dev/session/session.py stop
```

## Safety rules (all enforced in code)

- Claude Code is the pinned binary `~/.local/share/claude/versions/2.1.357`,
  by full path. The plugin loads only with `--plugin-dir`.
- Every run gets a fresh temporary HOME, CLAUDE_CONFIG_DIR, project folder and
  state folder, made with `mktemp` under `/tmp` — never under the home folder,
  because Claude Code reads `.mcp.json` and `CLAUDE.md` from parent folders.
- The session starts with `env -i` and only the needed variables, with a dummy
  token. No real login or key, and never the local model at hxr-rdna.
- tmux gets its own `-L` name on every command, including `kill-server`, and
  `TMUX` is unset for them.
- Only processes the harness started, by recorded pid, are stopped. No `pkill`
  by name.

## Traps

- One run at a time: the run manifest is a fixed path, so a second `start`
  refuses while one is recorded.
- Avoid the words "summary" and "detailed" together in test prompts: the fake
  API uses them to recognise a compaction request.

- With no human typing, wait for the screen or the log to change rather than
  using fixed sleeps, with a time limit (`wait-log`, `wait-kind`, 60s).
- Requests after a compaction carry extra reminder messages after the prompt,
  so `check-log.py` looks for text in all user messages, not only the last.
- Claude Code also sends small side requests with no tools (session titles).
  They are logged with `tools: 0` and skipped by the check.