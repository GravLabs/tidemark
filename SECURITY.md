# Security

## Report a problem

Please report it privately: open the repository's **Security** tab and choose **Report a vulnerability**. Don't open a
public issue, and don't include real conversation text or the contents of your records.

Only the latest release gets fixes.

## What to expect from TIDEMARK

- It runs inside Claude Code as a mod. It has no dependencies, starts no programs and opens no network connections of its own.
  Its only requests go through Claude Code to your session's model provider.
- It reads your conversation to write its map, and saves that map on your computer. See "Cost and privacy" in the README.
- It writes and deletes only in its own data folder.
- A conversation can hold hostile text from web pages and files. The note that puts lost items back is marked as background,
  but no marking fully protects a model from hostile text. Claude Code's permission checks still apply to anything the
  session does afterwards.
