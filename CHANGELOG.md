# Changelog

## 0.1.1, 2026-12-25

- Old records are deleted: the newest 20 compactions per project are kept.
- One notice when your Claude Code release has not been tested, and one when another plugin also manages compactions.
- Security, found in a review before this release:
  - Keys right behind a line break could be saved unhidden in the records. Texts are now redacted one by one.
  - A huge or malformed reply from the model could hold up your prompts and crash the plugin. It is now refused.
  - Items the conversation never contained, or the session could not confirm, are no longer put back.
- Typing cancels a preparation to the end, also with a budget above 90 seconds.
- After two failed compactions in a row, automatic starts stop and say so.
- Exact answers with a backslash or quotes, such as Windows paths, are no longer thrown out.
- Security: the note that puts lost items back now says that it is background and not instructions, since its text can come
  from files and web pages. Text written by the model is reduced to one plain line before it is shown or put back.
- Folder names for records are valid on every system. Records from 0.1.0 stay in their old folders; delete them by hand if
  you don't want them.
- Messages no longer show the plugin's name twice.

## 0.1.0, 2026-12-25

First public release: `/tidemark now`, automatic starts with a countdown, measured `/compact` and automatic compactions,
and optional local usage recording.
