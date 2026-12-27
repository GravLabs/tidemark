# Changelog

## End of development, 2026-12-27

No new version. A test on independent coding tasks and long chats found no meaningful benefit: [docs/evidence.md](docs/evidence.md).

## 0.1.2, 2026-12-25

- **Small findings survive.** A limit you came across or a bug you left alone is what a summary drops first. TIDEMARK now
  lists up to 40 of them, looks each one up in the new summary, and puts back what is missing.
- Summaries are asked to copy names, numbers, paths and table rows exactly. Of the wordings we compared in large sessions, this
  one kept the most.
- `/tidemark` shows where the last map is saved, so you can read what was put back.
- One bad line in the model's reply costs that line and no longer the whole measurement.
- Every release publishes the same [metrics](docs/metrics.md).
- `/tidemark now the exact SQL` asks this one summary to keep that as well. The new setting "Also keep" does it for every
  compaction TIDEMARK starts. Both are added to TIDEMARK's own instructions.
- `/tidemark now` before the first reply of a resumed session compacted without measuring. It now says to send one message
  first.
- Security: an item is no longer put back when its question was unusable, since it may be made up. Texts are now redacted
  before they are shortened: a key cut in half was shown and saved.
- An unknown word behind `/tidemark` says what there is, instead of showing the state.
- A compaction in the first moment of a session is recorded too, when usage recording is on.
- Under the hood: named values instead of fixed words in the code, one place for each step, and no type warnings.

## 0.1.1, 2026-12-25

**Security**, from a review of 0.1.0. Please update.

- Keys right behind a line break could be saved unhidden in the records. Texts are now redacted one by one, before they are
  put into a file. Records made with 0.1.0 may hold such keys: delete `~/.claude/plugins/data/tidemark-gravlabs` if in doubt.
- A huge or malformed reply from the model could hold up your prompts and crash the plugin. It is now refused.
- The note that puts lost items back says that it is background and not instructions, since its text can come from files and
  web pages. Items the conversation never contained, or the session could not confirm, are no longer put back. Every item is
  one plain line without hidden characters.

**New**

- Old records are deleted: the newest 20 compactions per project are kept.
- One notice when your Claude Code release has not been tested, and one when another plugin also manages compactions.
- After two failed compactions in a row, automatic starts stop and say so.

**Fixed**

- Typing cancels a preparation to the end, also with a budget above 90 seconds.
- Exact answers with a backslash or quotes, such as Windows paths, are no longer thrown out.
- Folder names for records are valid on every system. Records from 0.1.0 stay in their old folders and are not deleted by
  themselves.
- Messages no longer show the plugin's name twice.

## 0.1.0, 2026-12-25

First public release: `/tidemark now`, automatic starts with a countdown, measured `/compact` and automatic compactions,
and optional local usage recording.
