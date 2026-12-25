# TIDEMARK

When a long Claude Code session is compacted, some of what it knew is lost, and nothing tells you what. TIDEMARK measures
it. It asks the session the same questions before and after the compaction, puts back only what was lost, and gives you a
score out of 100.

```
TIDEMARK: kept 75 of 100. Put back 1 item.
```

## Install

```
claude plugin install tidemark --marketplace GravLabs/tidemark
```

Start a new session and type `/tidemark`. It should answer "TIDEMARK: ready."

Tested on Claude Code 2.1.357 and 2.1.358 in the terminal, on Linux. TIDEMARK uses the mods API, which is new, so other
versions may behave differently.

## Use

| Command | What it does |
| --- | --- |
| `/tidemark` | Shows the state, how full the context is, and the last score |
| `/tidemark now` | Compacts now, with a score. Takes about a minute |
| `/tidemark off`, `/tidemark on` | Stops or allows automatic starts, in every session |
| `/tidemark usage` | Shows whether usage recording is on; add `on` or `off` to change it |

It also starts by itself when the context reaches 80% of the point where Claude Code would compact anyway. It waits for a
reply to finish, then counts down 20 seconds. Typing or Esc cancels it.

If you type `/compact`, or Claude Code compacts by itself, TIDEMARK prepares first and measures that one too. It never
blocks a compaction.

## How it works

1. In a side request that leaves nothing in your conversation, the model lists what matters: the goal, decisions and
   their reasons, rejected ideas, the next step, file names and open questions. It writes one question for each, up to 12.
2. The session answers those questions, and any it cannot answer yet is dropped.
3. The session is compacted.
4. The session answers the same questions again. The score is the share it still gets right.
5. A note with only the lost items goes back into the conversation. After your next message, those are asked once more.

In our trials the score was typically within 3 to 5 points of what the session really still knew. After deliberately poor
summaries, the repair brought that knowledge back to 95 or more out of 100 on average. Normal compactions lost almost
nothing. What the list leaves out cannot be noticed or put back. The numbers and their limits are in
[docs/trials.md](https://github.com/GravLabs/tidemark/blob/main/docs/trials.md).

## Cost and privacy

- **Cost:** each compaction adds a few requests to the model your session already uses. Two of them read the whole
  conversation, mostly from the cache. They count against your plan or API bill.
- **What is saved:** each compaction's map, questions, answers and score, in the plugin's data folder on your computer.
  These hold details from your conversation. Claude Code's redaction runs on them first. They are never written into your
  project, and they stay until you delete them. The folder is `~/.claude/plugins/data/tidemark-gravlabs`.
- **What is sent:** nothing, except those requests to your session's own model provider.
- **Usage recording is off by default.** If you turn it on, it keeps numbers and fixed words in a local file, never text
  from the conversation.

## Settings

Run `/plugin configure tidemark@gravlabs`.

| Setting | Default | |
| --- | --- | --- |
| Preparation budget | 90000 ms | After this, it compacts without a score |
| Quiet wait | 20000 ms | The countdown before an automatic start |
| Usage recording | off | See above |

## Remove

```
claude plugin uninstall tidemark@gravlabs
```

## Development

The plugin is in `plugin/`. The design is in `docs/design.md`, and what we measured is in `docs/trials.md`.

```
./check.sh                # validates the plugin and runs its unit tests
dev/session/selftest      # a real session against a fake local API; the other tests are beside it
dev/release-check.sh      # must pass before a release
```

To try a checkout without installing it, copy `plugin/` somewhere and run `claude --plugin-dir <copy>`. Claude Code writes
type files into a folder it loads that way.

MIT licence.
