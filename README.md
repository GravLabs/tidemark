# tidemark

A Claude Code plugin for measured, self-correcting managed compaction: it prepares a restore map and probes before compacting, quizzes the session afterwards, restores only what was lost, and scores each compaction.

Status: early build. Private. Design: `docs/design.md`. Run the checks with `./check.sh`.
Usage recording is on by default and writes `usage/<session>.jsonl` under the plugin data folder; `/tidemark usage` shows and toggles it. Before a public release, `dev/release-check.sh` must pass: it fails while the `usageLog` default is true.
