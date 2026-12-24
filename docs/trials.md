# Score trials

Does the score mean anything? Each run plays a scripted design conversation in a throwaway session, then runs one
measured compaction with the real `probes.ts` and `grade.ts`. Hidden questions are ours: they ask about facts planted in
the conversation, and the plugin never sees them. Every quiz is asked twice.

Local model (qwen3.8-flash-next), Claude Code 2.1.357, 2026-12-24:

| Conversation | Summary | Plugin's score after | Hidden questions after |
| --- | --- | --- | --- |
| 50,000 tokens | normal | 100, 100 | 100, 100 |
| 50,000 tokens | forced to be poor | 38, 44 | 44, 44 |
| 188,000 tokens | normal | 94, 94 | 100, 100 |
| 184,000 tokens | forced to be poor | 38, 25 | 9, no valid reply |

What we take from it:

- The score falls when things are lost and stays high when they are not.
- After a poor summary it can read higher than the truth (38 and 25 against 9), because some questions are easy or are
  answered by the messages a compaction keeps.
- Repeat quizzes differed by up to 13 points. Act on the trend, not on one score.
- In the long normal run it caught one lost detail: the previous value of a changed decision.
- When something was lost, the session said "not known". It did not invent answers.
- Exact questions need a bare answer. Asked plainly, the model replied in a sentence and was marked wrong. Line numbers
  were unstable even before compaction.
- One quiz in this set came back without valid JSON, so the quiz needs a retry.

Limits: one local model, two scripts, one compaction per run. No hosted model, no real working session, and no repeated
compactions yet.
