# Does TIDEMARK make the work after a compaction better?

Written before any result exists. Changes after the first main run are listed at the end, with the reason.

## Question

Claude Code compacts a session and the work goes on. Is the finished work better with TIDEMARK than with Claude Code alone?
Not "does it remember more": only the finished work counts.

## Design

1. Play the first half of a coding task once. Save the project folder and the session.
2. Continue that same saved session in three ways:
   - **full:** no compaction. The best that can be expected.
   - **plain:** Claude Code's own `/compact`.
   - **tidemark:** the released plugin, `/tidemark now`.
3. Play the same second half in each. Hidden tests score the finished work. No model judges anything.

The three share every word up to the compaction, so a difference can only come from it or from chance. Several repeats per task
measure chance. A session in which TIDEMARK put nothing back should differ from plain only by chance; these are reported apart.

## Tasks

- Not written by anyone who knows how TIDEMARK works, and not chosen after seeing its results.
- Every task must pass with its reference solution and fail without the second half's work.
- All tasks are reported, including those where nothing happens.

## Measures

- **Main:** share of hidden tests passed, tidemark minus plain, averaged per task and then over tasks. 95% interval by resampling
  whole tasks.
- **Also:** tasks solved completely; how often plain loses to full by 10 points or more (how often a compaction really hurts); tokens and
  time in the second half; how often TIDEMARK put something back.

## Decision, fixed now

| Result | Meaning |
| --- | --- |
| Interval above 0, and the average gain is 5 points or more | It is meaningful |
| Upper end of the interval below 5 points | It is not: stop promoting it, or cut it down to the warning |
| Anything else | Undecided: add repeats, at most twice the first number. Still undecided counts as not shown |

First step, a check for room: full against plain. If plain is less than 5 points below full, compaction costs nothing there and no
tool can help. Then sessions get longer, with more compactions, once. If there is still no room, that is the answer.

## Order and cost

Qwen4 (local) first. Sonnet 5.6 last, only after the owner has seen the expected cost.
