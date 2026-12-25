# Metrics

Every release publishes these numbers, measured by the same suite (`dev/metrics/metrics.py`). "Kept" is the share of planted facts the
session still knows, out of 100, asked with hidden questions and graded by fixed rules, not by a model. One run per number, so differences
of a few points mean nothing.

## 0.1.2

| | Sonnet 5.6 | Qwen4 35B-A3B, 8-bit, local |
| --- | --- | --- |
| Kept after a normal compaction | 100 | - |
| Kept after a poor compaction, then after the repair | 23 → 96 | - → - |
| How far the score is from the truth, in points | 2.8 | - |
| Compactions that got a score | 100% | - |
| Long session, 273 facts, three compactions: Claude Code alone, with TIDEMARK | 98, 100 | -, - |
| Largest session tested, in tokens | 940,082 | 410,270 |
| Kept in it, all 313 facts: Claude Code alone, with TIDEMARK | 86, 100 | 75, 91 |
| Of these, small findings along the way | 0, 100 | 0, 52 |
| Time TIDEMARK adds to a compaction | 11 s | - |
| Requests it adds, and tokens the model writes for them | 4, 1,794 | -, - |

## What is measured

- **Normal and poor compaction:** eight scripted conversations. "Poor" tells the summarizer to keep only the goal, to see what the repair can do.
- **Long session:** 14 different pieces of work in one session, with logs read in between, compacted three times.
- **Largest session:** real source code and test runs from public projects, with the same 273 facts spread over the whole length, and 40 small
  findings that the assistant mentions once. It is written to disk and resumed, so nobody's real session is used. 40 findings is also the most
  TIDEMARK keeps: in a session with more, the rest is lost.
- **Time, requests and tokens** are what TIDEMARK adds to the compaction itself.

Runs on Claude Code 2.1.357, at low effort. How to repeat them: `dev/trials/README.md`.
