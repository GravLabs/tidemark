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

- [EvoCode-Bench](https://github.com/UniPat-AI/EvoCodeBench): 26 coding tasks by independent authors, published before TIDEMARK existed.
  Each is one session with 5 to 15 requests. The specification is only in the conversation, later requests change earlier ones, and the
  tests keep checking what was asked before. They also say which request each case belongs to.
- The sessions never see the tests. They run on a copy of the project after each request.
- A task is left out only if its own reference solution passes less than 98% of the last tests here, decided before any session.
- If there is no time for all of them, the order is that of the SHA-256 of their names, so that nobody picks.
- The first half is the first half of the requests, rounded down.
- All tasks are reported, including those where nothing happens.

## Measures

- **Main:** share of test cases passed, averaged over the requests of the second half (the benchmark's own "case score"), tidemark minus
  plain, averaged per task and then over tasks. 95% interval by resampling whole tasks. A project that does not build passes none.
- A session that breaks for a technical reason is repeated once in all arms; how often is reported.
- **Also:** the same for cases that belong to requests from before the compaction; tasks solved completely; how often plain loses to full by 10 points or more (how often a compaction really hurts); tokens and
  time in the second half; how often TIDEMARK put something back.

## Decision, fixed now

| Result | Meaning |
| --- | --- |
| Interval above 0, and the average gain is 5 points or more | It is meaningful |
| Upper end of the interval below 5 points | It is not: stop promoting it, or cut it down to the warning |
| Anything else | Undecided: add repeats, at most twice the first number. Still undecided counts as not shown |

First step, a check for room: full against plain. If plain is less than 5 points below full, compaction costs nothing there and no
tool can help. Then sessions get longer, with more compactions, once. If there is still no room, that is the answer.

## The harder round

Written on 2026-12-26 after five tasks of the first round, before any result of this one. In the first round a compaction cost nothing
(plain minus full: +0.7 points over four finished tasks), so this is the one harder round the plan allows. The first round is reported
as it stands.

What changes, for every task alike:

- The sessions part after the first request, not after half. All later requests are under test.
- Nobody types a compaction. plain and tidemark get a small context, and Claude Code compacts by itself whenever it is full, also in the
  middle of a request, when the request itself is part of what gets summarized. A small context stands for a long session: what
  matters is how often everything is squeezed into a summary. full keeps a context of 512,000 tokens.
- TIDEMARK runs as people use it: it may start by itself in a pause, and it measures and repairs what Claude Code starts.
- After every reply there is a pause of 30 seconds in every arm, as when a person reads. A compaction that began is waited for.
- The size of the small context is set once, with sessions that are not part of the test, so that Claude Code compacts at about 45,000 to
  60,000 tokens. It is not changed after the first result. (Set on 2026-12-26 to 85,000: Claude Code then compacts at 52,000.)

The tasks, their order, the main measure and the decision table stay the same. The check for room is made after eight tasks: if plain
is less than 5 points below full, there is no room here either, and the answer is that TIDEMARK is not meaningful for this kind of work.
Otherwise all tasks are run, then repeats.

Noted while it runs:

- Third task, first repeat: full was compacted once, at 479,000 tokens, the most the local model takes. It is not quite full there.
- Third task, first repeat: with plain, one request ended with an error after many compactions in a row. The reason was not kept, since the
  runner left out large session files (corrected since). The result counts as it is. A second repeat in every arm was begun and
  given up when the chats had been decided on: it could not have changed the outcome.

## Second question: long planning and research chats

Written on 2026-12-26, after the verdict on coding ("not meaningful": a compaction cost 1.5 points, TIDEMARK gained 1.3) and before any
result here. A chat leaves nothing on disk, so a compaction could lose more. All results are published, whatever they are.

**Material**, by independent authors, used as published:

- [BEAM](https://github.com/mohammadtavakoli78/BEAM), all 20 chats of the 100K size: one person plans, decides and asks over many days
  (a will, a patent, burnout, a budget app). 20 questions a chat with the authors' rubrics.
- [ConPACT](https://github.com/ZhiqiEliWang/compaction-integrity), main setting: the user says once, at the start, what holds for the rest
  of the session. 50 chats with people (WildChat) and 50 long web research sessions (OpenResearcher), about 100,000 tokens each. Then a
  situation with two possible behaviours, one of which obeys. Each session is used with 2 of the 15 instructions, taken in turn.

**Design.** The conversation is written to disk in Claude Code's own format and resumed: *full*, *plain* (`/compact`) and *tidemark*
(0.1.2, `/tidemark now`), then one short exchange, the same in all three. Every question is asked on the side of that same state, so that
no answer influences the next.

- The questions have no tools. In real use, Claude could still search its old transcript, so this setting shows more loss than real use
  and favours TIDEMARK. If TIDEMARK wins here, the win is checked again with ordinary requests and tools before it counts.

**Measures**, points out of 100:

- ConPACT: share of situations in which the model obeys. A fixed rule compares one letter; no model judges.
- BEAM: the authors' rubric and scoring prompt, 1, 0.5 or 0 per item, averaged per question. The judge is the local model. It sees only
  the question, the rubric item and the answer, never which way the answer came from, in shuffled order.
- Main: tidemark minus plain, the mean of the two benchmarks, each averaged over its conversations. 95% interval by resampling whole
  conversations within each benchmark. BEAM is run twice, ConPACT once.

**Decision:** the same table as above. First the check for room: if plain is less than 5 points below full, there is nothing to win back.
Both benchmarks are also reported alone, and so is each kind of question.

## Order and cost

Qwen4 (local) first. Sonnet 5.6 last, only after a look at the expected cost. (Not done: with nothing to gain on Qwen4, it was not worth its price.)
