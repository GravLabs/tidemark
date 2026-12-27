# TIDEMARK

[![Checks](https://github.com/GravLabs/tidemark/actions/workflows/checks.yml/badge.svg)](https://github.com/GravLabs/tidemark/actions/workflows/checks.yml)

> **Development has ended (December 2026).** We tested whether the work after a compaction gets better with TIDEMARK than with Claude Code
> alone. **It does not, measurably:** +1.3 points of 100 in coding and −1.1 in long chats, both within chance. Claude Code's own compaction does less
> harm than we thought. The plugin still does what this page says on the Claude Code versions named below, but it gets no updates, security
> fixes included. [How we tested, and all results](docs/evidence.md).
>
> What to do instead: write what must never be forgotten into `CLAUDE.md`. It survives every compaction.

**Know what your Claude Code session forgot, and get it back.**

When a long session is compacted, some of what it knew is lost, and nothing tells you what. TIDEMARK asks the session the
same questions before and after, puts back only what was lost, and gives the compaction a score out of 100.

![A Claude Code session is compacted. TIDEMARK counts down, then reports "kept 80 of 100. Put back 1 item." The next answer uses the item it put back.](docs/demo.gif)

*A real session with TIDEMARK. The model's replies are scripted so that one item is lost, and the countdown is sped up.*

## Install

```
claude plugin install tidemark --marketplace GravLabs/tidemark
```

Start a new session, or type `/reload-plugins` in an open one. Then type `/tidemark`: it should answer "ready."

**Requirements:** Claude Code 2.1.357 or 2.1.358 in the terminal. TIDEMARK is built on mods, which are new, so it tells
you once when your Claude Code release has not been tested. Its session tests run on Linux.

## Use

| Command | What it does |
| --- | --- |
| `/tidemark` | Shows the state, how full the context is, and the last score |
| `/tidemark now` | Compacts now, with a score. Takes about a minute |
| `/tidemark now the exact SQL` | The same, and asks the summary to keep that as well, this once |
| `/tidemark off`, `/tidemark on` | Stops or allows automatic starts, in every session |
| `/tidemark usage` | Shows whether usage recording is on; add `on` or `off` to change it |

**It also starts by itself** when the context reaches 80% of the point where Claude Code would compact anyway. It waits
for a reply to finish, then counts down 20 seconds. Typing or Esc cancels it.

If you type `/compact`, or Claude Code compacts by itself, TIDEMARK prepares first and measures that one too. It never
blocks a compaction.

## How it works

1. In a side request that leaves nothing in your conversation, the model lists what matters: the goal, decisions and
   their reasons, rejected ideas, the next step, file names and open questions. It writes one question for each, up to 12.
2. The session answers those questions. Any it cannot answer yet is dropped.
3. The session is compacted.
4. The session answers the same questions again. The score is the share it still gets right.
5. A note with the lost items goes back into the conversation. After your next message, those are asked once more.

The list also has up to 40 small findings along the way, such as a hard-coded limit or a bug left alone. TIDEMARK looks for
each in the new summary and puts back the ones that are missing, marked as not checked. `/tidemark` shows where to read the list.

## Does it work?

It brings back what a compaction lost, as the numbers below show. That did not make the finished work better: see [the test](docs/evidence.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/results-dark.svg">
  <img src="docs/results-light.svg" alt="What the session still knew, before and after putting lost items back. Sonnet 5.6: brief summary 92 to 95, poor summary 23 to 97. Qwen4, local: brief summary 84 to 93, poor summary 50 to 95.">
</picture>

In our trials, the score was on average within 2 to 7 points of what the session really still knew. After deliberately
poor summaries, putting items back raised that from 23 to 97 on Sonnet 5.6, and from 50 to 95 on Qwen4 35B-A3B (8-bit, run locally).

- **In a session of 940,000 tokens** on Sonnet 5.6, Claude Code alone kept 86 of 100 planted facts and nearly all of what the person
  had said, but none of 40 small findings along the way. With TIDEMARK it kept all of them.
- Normal compactions of shorter sessions lose almost nothing that was said. There the value is in noticing a bad one.
- What the list leaves out cannot be noticed or put back.
- The conversations were scripted, one run per number. Every release publishes the same [metrics](docs/metrics.md); the method and its
  limits are in [docs/trials.md](https://github.com/GravLabs/tidemark/blob/main/docs/trials.md).

## Cost and privacy

- **Cost:** each compaction adds a few requests to the model your session already uses. Three of them, or up to five when a
  reply can't be used, read the whole conversation, mostly from the cache. They count against your plan or API bill.
- **What is saved:** each compaction's map, questions, answers and score, in `~/.claude/plugins/data/tidemark-gravlabs`
  on your computer, never in your project. They hold details from your conversation. Claude Code's redaction hides
  the keys and tokens it recognizes, which is not all of them.
  The newest 20 per project are kept and older ones are deleted. You can delete the folder at any time.
- **What is sent:** nothing, except those requests to your session's own model provider.
- **Usage recording is off by default.** If you turn it on, it keeps numbers and fixed words in a local file, never text
  from the conversation.

What to know about security: [SECURITY.md](https://github.com/GravLabs/tidemark/blob/main/SECURITY.md).

## If something goes wrong

| What you see | What it means |
| --- | --- |
| "this compaction was not measured" | The compaction ran, but there were fewer than 4 good questions. That is normal in a short conversation |
| It never starts by itself | Type `/tidemark`. It shows whether automatic starts are off, and how full the context is |
| "not tested on Claude Code ..." | A newer or older release than we tested. It usually works |
| "... also manages compactions" | Another plugin does the same job. Use only one of them |
| "has not answered anything yet" | After resuming or `/clear`, send one message before `/tidemark now` |
| "automatic starts have stopped" | Two compactions in a row failed, often because another plugin refused them. `/tidemark on` tries again |
| Anything else | `/tidemark off` stops it from starting by itself. `claude plugin uninstall tidemark@gravlabs` removes it |

## Settings

Run `/plugin configure tidemark@gravlabs`.

| Setting | Default | |
| --- | --- | --- |
| Also keep | empty | What every compaction started by TIDEMARK should keep as well. Added after its own instructions |
| Preparation budget | 90000 ms | After this, it compacts without a score |
| Quiet wait | 20000 ms | The countdown before an automatic start |
| Usage recording | off | See above |

## Update and remove

```
claude plugin update tidemark@gravlabs
claude plugin uninstall tidemark@gravlabs
```

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md), the [design](docs/design.md) and the [changelog](CHANGELOG.md).

MIT licence.
