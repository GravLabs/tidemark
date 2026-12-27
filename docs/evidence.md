# Does TIDEMARK make a difference?

We wanted to know whether the work after a compaction gets better with TIDEMARK than with Claude Code alone. **It does not, by any
measure that mattered in our tests.** This page says how we tested, what came out, and what we did not test.

The rules, including what would count as a success, were written down before the first result: [dev/evidence/PLAN.md](../dev/evidence/PLAN.md).
Success meant at least 5 points out of 100 better than Claude Code alone, and clearly above chance.

## Results

| Points out of 100 | No compaction | Claude Code alone | TIDEMARK | Effect of the compaction | Effect of TIDEMARK |
| --- | --- | --- | --- | --- | --- |
| Coding, one compaction (5 tasks) | 89.5 | 90.5 | 93.9 | +1.0 (0.0 to +2.1) | +3.4 (−0.7 to +10.8) |
| Coding, many compactions (8 tasks) | 97.4 | 95.9 | 97.2 | −1.5 (−4.2 to +0.3) | +1.3 (−0.4 to +3.8) |
| Planning chats (20 chats, 400 questions, asked twice) | 74.6 | 70.6 | 69.5 | −4.0 (−6.3 to −1.6) | −1.1 (−3.4 to +1.2) |
| Standing instructions (100 long sessions, 200 cases) | 98.5 | 98.5 | 97.5 | 0.0 (−1.5 to +1.5) | −1.0 (−3.0 to +1.0) |
| **Both kinds of chat together** | | | | −2.0 (−3.3 to −0.6) | **−1.1 (−2.6 to +0.5)** |

By the rules, coding with many compactions and the chats came out as "not meaningful". Coding with one compaction stayed undecided: its 3.4 points
come from a single task, in which TIDEMARK also beat the session that had forgotten nothing. Without that task the gain is −0.3 points.

"Effect of the compaction" is Claude Code's own compaction against the same session without one; minus means worse. "Effect of TIDEMARK"
is TIDEMARK against Claude Code's own compaction. In brackets: the range that fits the data (95%).

**Coding.** The tasks are from [EvoCode-Bench](https://github.com/UniPat-AI/EvoCodeBench): one session, 5 to 15 requests that build on each other, and hidden
tests of the finished project. In the first round, sessions were compacted once, half way. In the second, Claude Code had so little room
that it compacted by itself again and again, up to 71 times in a session.

**Planning chats.** The 20 chats and 400 questions are from [BEAM](https://github.com/mohammadtavakoli78/BEAM): one person plans, decides and asks over many days.

**Standing instructions.** From [ConPACT](https://github.com/ZhiqiEliWang/compaction-integrity): the user says once, at the start, what holds for the rest of the session. About 100,000
tokens later, does the model still obey?

## What we learned

- **Claude Code's own compaction does little harm to coding.** The project is on disk, and Claude reads it again.
- **It keeps what the person said.** In 197 of 200 summaries we checked, the standing instruction from the start of the session was still there.
- **It does lose details of long chats**, above all what is needed for questions about dates and times, and it then answers questions it should decline.
  TIDEMARK did not make up for that. Of the ten kinds of questions, two came out better with it (combining facts from several places by 7.3
  points) and eight worse, by 1 to 5. With that many comparisons, one can stand out by chance.
- **TIDEMARK did put things back,** up to 40 small findings at a time, and its own [metrics](metrics.md) show that they were known again. They were just rarely
  needed for what came next. That is the difference between remembering more and working better.
- **When Claude Code compacts again and again within one long reply, TIDEMARK can hardly measure or repair,** probably because it waits for the
  reply to end. In the session with the most compactions it measured 3 of 48.

## Limits

- The model was Qwen4 35B-A3B (8-bit), run locally, in Claude Code 2.1.357. We did not repeat these tests with a Claude model.
- Few tasks: 5 and 8 coding tasks with one run each, and 120 long chats and sessions. An effect of one or two points would not have been noticed.
- In one coding task, one request with Claude Code alone broke off with an error after many compactions in a row, and did not with TIDEMARK.
  It happened once, we do not know why, and we did not repeat it. Without that task, the gain in the second coding round is 0.2 points.
- In the largest coding task, the session "without a compaction" was compacted once, because it outgrew the model.
- The questions to the chats were asked without tools. In real use Claude can also search its old transcript, so real losses are smaller.
- The answers in the planning chats were scored by the same local model, with the authors' rubrics, without knowing where they came from.

## Repeat it

The code is in [dev/evidence](../dev/evidence). It needs Docker, a local model and the data sets, which are not ours and not included. Scores of every
session: [dev/evidence/results.json](../dev/evidence/results.json).
