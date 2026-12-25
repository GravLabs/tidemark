# Score trials

Do TIDEMARK's scores mean anything? These trials play a scripted conversation in a throwaway Claude Code session, run a
real compaction, and compare the plugin's score with the truth.

- **The plugin's score** comes from its own questions and grading (`plugin/src/`).
- **The truth** comes from hidden questions about facts planted in the conversation. The plugin never sees them, and
  fixed rules grade them (`truth.py`), not a model.

## The conversations

| Scenario | What it tests |
| --- | --- |
| `feature` | A small design with reasons, a dropped idea and an open question |
| `debugging` | Several explanations ruled out before the cause is found |
| `migration` | Order, exact names and things that must never be done |
| `changed-minds` | Decisions that change, some twice; only the latest is right |
| `look-alikes` | Similar ports, people and limits that are easy to swap |
| `vendor-choice` | Options compared with numbers, and why the others lost |
| `awkward-text` | Quotes, accents, braces and paths that break careless parsing |
| `two-tasks` | Two tasks taking turns; a summary may keep only one |
| `little-to-lose` | Mostly chat; checks for false alarms |

Each seed changes the names and numbers. These options change the conditions:

- `--summary normal | brief | poor`: how much the compaction keeps. A good score has to follow all three.
- `--reads N`: log files read along the way, about 15,000 tokens each, to push early facts far back.
- `--rounds N`: several measured compactions in one session.
- `--restore`: put the lost items back, take one turn, and ask the hidden questions again.

## Running

```
python3 selfcheck.py                                   # checks the suite itself, no model
python3 run.py --engine local --restore --out r.jsonl  # every scenario, all three summaries
python3 report.py r.jsonl                              # add --detail for every odd answer
```

`run.py` skips finished runs in the results file, so an interrupted run can be continued. Run `selfcheck.py` after any
change to a scenario. Keep results files out of the repo; put conclusions in `docs/trials.md`.

## Very large sessions

`large.py` compacts sessions of up to about a million tokens, with and without TIDEMARK. `huge.py` writes them to disk in Claude
Code's own format, and Claude Code resumes them, so the model reads them only for the compaction and the questions. They hold
real code and test runs from public projects, and nobody's real session.

```
python3 large.py plan --engine cloud --size 780000                       # what it costs; Sonnet counts about 1.2 times that
python3 large.py run --engine cloud --size 780000 --max-usd 15 --out r.jsonl
python3 large.py report r.jsonl
```

A cloud run needs a limit. It does not start a session that could pass it, and a session stops itself when the cache does not
work. `instructions.py` compares wordings of the compaction instructions. `../metrics/metrics.py` runs what every release publishes.

## Engines

- `local`: a model on your own network, named in a settings file (see `run.py`).
- `cloud`: Sonnet 5.6 through the owner's normal CLI login, which counts against their plan. It loads none of their
  settings, hooks, plugins or MCP servers, but Claude Code does save the transcripts under `~/.claude/projects/` and notes
  the trusted folder. Run it only with your own login.

## Limits

The conversations are scripted, in English, and short unless `--reads` is used. The filler is made-up logs, not real
work. Each trial quizzes the session several times. The fixed rules look for key words, so read the "Look at these" list before trusting a surprising number.
