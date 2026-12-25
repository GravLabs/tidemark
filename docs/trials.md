# Score trials

Does the score mean anything? Each run plays a scripted conversation in a throwaway session, runs a real compaction, and
compares the plugin's score with the truth: hidden questions about planted facts, graded by fixed rules, not by a model.
The suite and how to run it are in `dev/trials/`. Everything here is Claude Code 2.1.357, 2026-12-24.

## The finished `/tidemark now`

Commit 82c460c: one question per map entry, up to 12, and every fix so far. 35 sessions per model: the nine conversations
with three levels of summary, and eight long ones with about 80,000 tokens of logs (brief and poor summaries). The table
leaves out `little-to-lose` (3 sessions): it has one planted fact, so its truth is only ever 0 or 100.

| | Sonnet 5.6 | Local (Qwen4 35B-A3B, 8-bit) |
| --- | --- | --- |
| Measured | 35 of 35 | 35 of 35 |
| Normal summary: plugin's score, truth | 100, 100 | 99, 100 |
| Brief summary | 97, 95 | 86, 86 |
| Poor summary | 27, 23 | 58, 58 |
| Correlation of score and truth | 0.99 | 0.96 |
| Typical distance | 3 points | 5 points |
| Poor summary: truth before and after putting back | 23, 97 (n=12) | 50, 95 (n=10) |
| Brief summary: the same | 92, 95 (n=6) | 84, 93 (n=9) |
| Same quiz asked twice: largest difference | 12 | 25 |

With `little-to-lose` included, the correlations are 0.89 and 0.83. In that conversation the map left out the one planted
fact, so the plugin scored 94 and 50 where the truth was 0.

- Compared with the first version (below), on the same Sonnet conversations: distance 3 points instead of 5, and 97
  instead of 87 after a poor summary.
- What is left is what the map does not mention. In one long conversation it left out the agreed next step, and nothing
  could notice.
- One local session got no reply to its first message. It passed when run again.

**A real task.** The actual plugin, on Sonnet 5.6, in a small Python project: seven messages with about a dozen decisions,
some only for later, then `/tidemark now`, then "do the next step we agreed on". The compaction took 36 seconds, asked 11
questions and lost nothing. The code written afterwards met all 12 separate checks. This shows that the whole path works in
real use. It does not test the repair, because nothing was lost.

**The same task with the automatic start** (commit 3016315, Sonnet 5.6, Claude Code 2.1.358, compaction point set to
16,200 tokens). Nobody typed `/tidemark now`. At 80% the notice appeared, counted down 20 seconds, and the cycle ran:
score 95, one item put back, and the audit after the next message passed. All 12 checks on the code passed again.

## The first version of the suite

Nine conversations, three levels of summary, with and without about 80,000 to 110,000 tokens of logs read along the way.
Up to 8 questions per compaction (commit 7a07998).

| | Sonnet 5.6 | Local (Qwen4 35B-A3B, 8-bit) |
| --- | --- | --- |
| Measured / all compactions | 39 / 39 | 51 / 66 |
| Normal summary: plugin's score, truth | 99, 100 | 97, 100 |
| Brief summary | 90, 92 | 81, 80 |
| Poor summary | 32, 29 | 62, 63 |
| Correlation of score and truth | 0.94 | 0.88 |
| Typical distance | 7 points | 7 points |
| Truth under 70 but score 90 or more | 1 | 0 |
| Truth 95 or more but score under 80 | 1 | 2 |
| Same quiz asked twice: largest difference | 0 | 20 |
| Truth before and after putting lost items back | 56, 87 (n=23) | 69, 87 (n=26) |
| Model grader agrees with the fixed rules | 98% | 96% |

The local model often ignored the instruction to write a poor summary, so its "poor" row holds several good summaries.

What we take from it:

- The score follows the truth on both models, across good, middling and bad compactions.
- Normal compactions lose almost nothing, also three in a row in one session (local, four conversations). The value lies
  in noticing a bad one and repairing it.
- Rejected ideas and open questions are lost most often: 56% and 67% of them survive on Sonnet over all summaries, against
  91% for the next step.
- Nothing in the results says early facts are lost more than late ones.
- After a loss the session says "not known". It gave a wrong answer instead in about 1 of 100 answers, mostly when asked
  what was still open.

## One question for every map entry

The map held about 95% of the planted facts, but only about 75% were asked about, and what is not asked about is not put
back. Asking about every entry, up to 12 (trial commit 8fd9d9a), on Sonnet 5.6:

| | Up to 8 | Every entry, up to 12 |
| --- | --- | --- |
| Poor summary: truth before, after putting back | 29, 80 | 22, 99 |
| Brief summary: truth at the end | 96 | 98 |
| Typical distance, brief and poor | 10 and 10 points | 5 and 6 points |
| Questions, model time, output tokens | 6.8, 9.8 s, 1,550 | 8.8, 11.4 s, 1,860 |
| Not measured; maps needing a second try | 0 of 39; 0 | 1 of 35; 2 |

This is now how TIDEMARK works.

## Problems the trials found

- Sonnet copies the ids in a prompt's example. Right answers were filed under the wrong ids and counted as lost.
- 13 of the 15 unmeasured local compactions were thrown away because one question about the goal or the next step was not
  fully right before the compaction, although 4 or more good questions remained.
- Exact questions need a bare answer; line numbers were unstable even before compaction.
- Yes-or-no questions invite invented answers.

## Limits

Each case ran once, with one set of names and numbers. The conversations are scripted, in English, and padded with
made-up logs. Two models, both at low effort. No real working session yet, and repeated compactions only on the local
model with normal summaries.

## First runs

Before the suite there were nine runs of two conversations (six local, three on Sonnet). They pointed the same way: 94 to
100 after normal summaries, 25 to 64 after poor ones.
