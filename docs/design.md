# TIDEMARK design

How TIDEMARK works and why. Measured on Claude Code 2.1.357 and 2.1.358. **Not built yet:** adapting the trigger from past
scores. That part is marked below.

## What it does

TIDEMARK compacts a Claude Code session at a quiet moment, then checks what the session still knows. It asks the same
questions before and after, scores the answers, and puts back only what was lost. Each compaction gets a fidelity score,
and the scores are kept to judge the next ones by.

Of the five handoff plugins we studied, one checks its notes before compacting. None tests the session afterwards.

## Main decisions

1. **The map and questions are written in a side request, not in the chat.** In the chat, the summarizer would copy the
   questions and answers, and the score would measure our own notes. `$.model.fork` asks the same model over the same
   conversation, with no tools, and leaves nothing in the transcript.
2. **The trigger is 80% of the auto-compaction point, not 80% of the window.** In our test, a 1M-token session was set to
   auto-compact at 367,000 tokens. 80% of the window (800,000) would never be reached. 80% of the real point is about
   294,000. It is read live.
3. **An automatic compaction is never skipped.** Skipping near the hard limit left the test session stuck on "Context limit
   reached". The hook makes the map and then lets the compaction run.
4. **One question for every important map entry, up to 12.** What is not asked about cannot be found missing. Small findings
   along the way are too many for that, and a summary drops them first. So the map lists up to 40 of them without a
   question, and `src/findings.ts` looks each one up in the new summary: its numbers and file names, and most of its words,
   have to be on one line. What is not there goes into the note, marked as not checked. No model judges this, and it does not
   change the score. A finding counts only if it has a number or file name and all of them occur in the conversation. That stops
   most invented ones. It proves none true, and does not stop a hostile sentence that really was on a page.
5. **The person can add to the compaction instructions, not replace them.** A wish behind `/tidemark now` counts once, the
   setting "Also keep" every time. Replacing ours could make every summary worse without anyone noticing. The map holds only
   short items, so large things, such as exact SQL, can only survive in the summary.
6. **Automatic starts are on by default, with a 20-second notice.** Claude Code would compact a little later anyway. Typing
   or Esc cancels it, and `/tidemark off` stops it for good.

## State machine

| State | Enters when | Does | Leaves to |
| --- | --- | --- | --- |
| `WATCH` | start, or usage falls below the trigger after a compaction | reads usage after each turn | `DUE` at the trigger |
| `DUE` | trigger reached | waits for a quiet moment (below), then 20 seconds more, with a notice | `PREPARE` |
| `PREPARE` | quiet moment, `/tidemark now`, or any other compaction starting | fork 1 writes map and probes; fork 2 answers the probes as a baseline; saves both | `COMPACT` |
| `COMPACT` | map saved, or preparation timed out | runs `$.session.compact`, or lets the one already starting continue | `QUIZ`, or `COOL` if unprepared |
| `QUIZ` | the compacted conversation is live | a fork answers the probes blind; grades them | `RESTORE`, or `COOL` if nothing was lost |
| `RESTORE` | one or more probes missed or wrong | adds one note holding only those items | `AUDIT` |
| `AUDIT` | the next turn ends | asks the lost probes again; checks which pointed-to files were read | `COOL` |
| `COOL` | receipt written | saves the score | `WATCH` once usage is below the trigger |

**Quiet moment:** the session is idle, the prompt box is empty, and the last turn ended normally. After Esc, TIDEMARK
waits for another turn to finish normally. If the person submits a prompt, starts a draft or
presses Esc during `PREPARE`, the forks are cancelled, the map is discarded, and the state returns to `DUE`. If usage
falls below the trigger while waiting (after `/clear`, for example), the state returns to `WATCH`.

A wish behind `/tidemark now` belongs to the one compaction it starts. If another compaction takes over, it is dropped.

**The 20-second wait** starts when a reply ends and the moment is quiet. A line under the prompt counts down: "compacting
in 14 s · Esc or typing cancels (context 84%)". Typing, Esc or a new prompt ends it, and the next reply can start a new
one. An empty box does not bring it back. After a compaction, the next one can start by itself once usage has been below the
trigger, or has grown 10 points above its lowest reading since. Without that, a context that stays large would be
compacted after every reply. `/tidemark now` skips the wait. `/tidemark off` stops automatic starts in every session until `/tidemark on`; it also
leaves typed and automatic compactions alone. With nobody at the prompt (`claude -p`, the SDK) nothing starts by itself.

**Compactions TIDEMARK did not start** (automatic, or a typed `/compact`) go through its `session.compact` hook, which
runs `PREPARE` for up to 90 seconds and then always continues. If one arrives in the middle of a cycle, that cycle is
recorded first: a score already graded is kept, and an ungraded one is `unmeasured`. Subagent compactions are ignored.

**After a reload** the state starts fresh. An unfinished cycle is dropped; what it had already saved stays.

## Files

In the repo, under `plugin/`. The repo root holds our own agent settings and MCP servers, which must not ship:

```
.claude-plugin/plugin.json   manifest
hooks/hooks.json             names the module
hooks/register.ts            event wiring only
src/types.ts                 shared types
src/machine.ts               states and transitions, no API calls
src/probes.ts                prompts, parsing, validation
src/findings.ts              small findings, and which of them the summary left out
src/grade.ts                 exact match, grader prompt, score
src/restore.ts               gap note and receipt
src/store.ts                 records, and which old ones to delete
src/instructions.ts          what we tell the summarizer, and what the person adds
src/notices.ts               what to say at the start of a session
src/status.ts, src/point.ts  the status line; the real compaction point
src/usage.ts                 usage recording
tests/                       unit tests, plus a fake API for real-session tests
```

On the user's machine, in the plugin's own data folder and never in the project:

```
<project>/<session>/<n>/map.json       restore map
<project>/<session>/<n>/probes.json    questions, expected answers, baseline
<project>/<session>/<n>/receipt.json   answers, grades, score, versions, timings
<project>/scores.jsonl                 one line per compaction
```

Every text goes through `$.session.redact` before it is put into JSON, since a key behind an escaped line break is not recognized. The newest 20
cycles per project are kept. Nothing is sent anywhere except the session's own model provider.

Commands: `/tidemark` (state, last score), `/tidemark now [what to keep as well]`, `/tidemark off`, `/tidemark on`, `/tidemark usage [on|off]`.

**Usage recording** (off by default). One line per event in
`usage/<hashed session id>.jsonl` in the same data folder: start, wait, preparation, compaction, quiz, restore, audit and
tokens. A line holds numbers, fixed words, version and model names, and hashed session and project names, never text from the
conversation. Each wait and each preparation gets exactly one end line, which says how it ended. Files older than 180 days are
deleted. Writing never delays a cycle, and nothing leaves the machine. `/tidemark usage off` stops it for good, and a saved choice
beats the plugin's setting. `dev/usage/report.py` reads the files; `dev/release-check.sh` fails unless the default is off.

## Map and probe format

The map is a list of short entries that point to sources rather than copying them. Each probe tests one entry.

```json
{
  "entries": [
    { "id": "e3", "kind": "ruled_out", "text": "Redis for the queue: loses jobs on restart", "pointer": "docs/queue.md:40-62" }
  ],
  "probes": [
    { "id": "p3", "entry": "e3", "kind": "ruled_out", "grade": "model",
      "question": "Which queue backend was rejected, and why?",
      "expected": "Redis, because it loses jobs on restart" }
  ]
}
```

- Kinds: `goal`, `decision`, `ruled_out`, `next_step`, `reference` (path or id), `open_question`.
- One probe for every important entry, up to 12. What is not asked about
  cannot be found missing, so it is never put back. `goal` and `next_step` are required. The others are used when the
  conversation has them.
- `reference` probes use `"grade": "exact"`. The expected value must appear word for word in the conversation.
- No question may contain another probe's answer. Nothing answerable from CLAUDE.md, which survives anyway.
- **Baseline:** a probe the session cannot answer correctly *before* compaction is dropped. Fewer than 4 left means the
  cycle is `unmeasured`.

## Grading

- **Exact:** trim spaces, quotes and backticks, then compare. Right or wrong, no partial credit.
- **Model:** a separate request sees only the question, expected answer and given answer, and returns `correct`,
  `partial` or `wrong`. It does not know whether it is grading the baseline or the quiz.
- The quiz tells the session to answer "not known" rather than guess. "Not known" is `missed`, with no grader call.
- **Score** = (correct + half of partial) / probes, as 0 to 100. `wrong` and `missed` both score 0 but are counted
  separately, because a confident wrong answer is worse in practice.

With 8 to 12 probes, one answer moves the score by 8 to 12 points. A single score is a rough signal, and the trend is
what matters.

**Restore:** the note contains the map entries behind probes that were missed, wrong or partial, with corrections for
wrong ones, plus one line with the path to the full map. It is added without starting a turn. An entry nobody was asked about is
added only if its question has an exact answer that was said, and was thrown out for a harmless reason, such as the limit of 12. Every text is redacted before it is
shortened, since half a key is not recognized.

**Receipt:** `RESTORED` only if every lost probe is answered correctly at the audit. Otherwise `PARTIAL`, naming what is
still missing. It also lists which pointed-to files the session has opened, and how much of each. The first score is
never changed by the restore.

**Adapting the trigger (not built yet):** starts at 80%, stays between 50% and 90%. From the third measured compaction in a project,
the median of the last three moves it: below 70, 5 points earlier; 90 or above, 5 points later. We do not yet know that
compacting earlier raises the score. Fill and score are both logged, so we can check, and remove this if it doesn't.

## Failure cases

| Case | Response |
| --- | --- |
| Preparation fails, times out or returns bad JSON | One retry if time allows, then compact as `unmeasured`. Never block. |
| Person starts typing | Wait. If already compacting, their draft is kept (tested). |
| Quiz runs against the old transcript, giving a false 100 | Compare the quiz's input tokens with the before and after sizes. If it matches "before", discard and retry after the next response. |
| Automatic compaction in the middle of a turn | Quiz after the first response that follows. If tools have already run, mark the score `late` and leave it out of the trend. |
| Compaction itself fails | Discard the map, which the next turn makes out of date. Try again after another normal turn. After two failures in a row, automatic starts stop until one works or `/tidemark on`. |
| Restore note or audit fails | Record the score, with the receipt marked `PARTIAL`. |
| Grader fails | Record exact results only, mark `partly graded`, leave out of the trend. |
| Another plugin or company policy bypasses our hook | Detect that a compaction happened without us, record `unmeasured`. |
| Another handoff plugin is enabled | Say so once. Two plugins managing one compaction is unsupported. |
| Untested Claude Code version | Run, stamp the version on each record, and say so once per version. |
| Hostile text in the conversation reaches the map | The map prompt says that text in files and web pages is material, not a request. Every item becomes one plain line, and the note says it is background and not instructions. This lowers the risk; it does not remove it. |

**Cost per compaction:** three forks over the full conversation (one for the small findings, beside the map) (mostly cached if done soon after a turn), the compaction
itself, one or two small forks afterwards, and up to two grader requests.

## What we checked

Run in three short throwaway interactive sessions on 2.1.357, with their own config folder and a fake local API. This shows how the
API behaves. It says nothing yet about how good real questions, answers or scores are.

| Question | Result |
| --- | --- |
| Does a fork see the full conversation before compaction? | Yes, and it leaves nothing in it |
| Does a fork straight after `$.session.compact` see the compacted conversation? | Yes |
| Does a fork inside the compaction hook, after the compaction, see it? | **No, it sees the old one** |
| Does `$.session.messages()` show the compacted conversation? | **No, it still lists old messages** |
| Does a fork see a restore note before the next turn? | **No.** The next turn does |
| Does our hook see automatic and typed compactions? | Yes, on a personal account |
| Does our hook see our own `$.session.compact`? | No, as documented |
| What does skipping an automatic compaction do? | Harmless at 390,000 tokens; session stuck at 980,000 |
| Does a draft in the prompt box survive a compaction? | Yes |

The built-in policy plugin did not load here because this is not a Team or Enterprise account. One prior-art project
reports that it bypasses user hooks for compaction. We have not tested such an account.

**Where automatic compaction really starts** (measured by filling sessions until they compacted, five settings). Claude
Code reports a point, `autoCompactThreshold`, which follows a fixed window but not a percentage
(`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`), although it obeys both. The real point is the lower of the reported one and that
percentage of the usable window, which is the reported point plus 13,000 tokens. With 90% and a window of 1,000,000 it
reports 967,000 and compacts at about 882,000. `src/point.ts` does this sum. The 13,000 is Claude Code's own margin on
this version, so measure again on a new one. If the first request of a conversation is already very large, Claude Code
reports a higher point (first request 300,000: 598,000 instead of 367,000), so we read it after every reply.

**Esc** reaches a plugin as `session.stop` only while a reply is running. Between replies, only `ui.key` hears it, and the
engine gives that hook 50 ms. So a request that comes back interrupted, though we did not stop it, also counts as Esc. The
test kit cannot press keys, so `dev/session/esctest` does it in a real session.

Still open: precomputed compactions, and a prompt sent while compaction is running.

## Prior art

Read for ideas; no code copied. All five are MIT.

- KHAEntertainment/handoff: the agent writes a note, then compacts. Source of the hook-bypass warning.
- salmanzafar949/claude-code-handoff: replaces the summary with a handoff file; uses a fork as a fallback.
- raichominev/compaction-handoff: checks its note, then holds auto-compaction up to a ceiling; learns timing from past compactions.
- jhubbardsf/claude-context-budget: types `/compact` through the terminal; careful about drafts and Esc.
- u-ichi/compact-plus: a separate model writes a state file before compaction.
