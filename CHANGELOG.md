# Changelog

## 0.1.1, 2026-12-25

- Old records are deleted: the newest 20 compactions per project are kept.
- One notice when your Claude Code release has not been tested, and one when another plugin also manages compactions.
- Security: the note that puts lost items back now says that it is background and not instructions, since its text can come
  from files and web pages. Text written by the model is reduced to one plain line before it is shown or put back.
- Folder names for records are valid on every system. Records from 0.1.0 stay in their old folders; delete them by hand if
  you don't want them.
- Messages no longer show the plugin's name twice.

## 0.1.0, 2026-12-25

First public release: `/tidemark now`, automatic starts with a countdown, measured `/compact` and automatic compactions,
and optional local usage recording.
