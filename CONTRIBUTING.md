# Contributing

Bug reports and ideas are welcome as issues. For a larger change, open an issue first, so we can agree on it.

## Layout

| Folder | What is in it |
| --- | --- |
| `plugin/` | What people install. `src/machine.ts` makes every decision, the rest of `src/` is pure, and `hooks/register.ts` connects them to Claude Code |
| `docs/` | The design, and what we measured |
| `dev/session/` | Tests in real, throwaway Claude Code sessions against a fake local API |
| `dev/trials/` | Trials that compare the score with the truth on real models |

## Tests

```
./check.sh                # validates the plugin and runs the unit tests
dev/session/selftest      # one session test; the others are beside it
dev/release-check.sh      # must pass before a release
dev/session/all           # every session test, about 15 minutes
dev/daily-check.py        # is there a reason to release: a new Claude Code, an alert, a failed check?
```

They use Claude Code from `~/.local/share/claude/versions/2.1.357`. Set `TIDEMARK_CLAUDE` to use another one. Session tests
need Linux, `tmux` and Python 3, and never touch your own Claude Code settings.

To try a checkout, copy `plugin/` somewhere and run `claude --plugin-dir <copy>`. Claude Code writes type files into a folder
it loads that way.

## Rules

- A change in behaviour changes `docs/design.md` in the same commit, and comes with a test that fails without it.
- Anything about a key press or the screen needs a session test. The unit tests cannot press keys.
- No runtime dependencies.
- A fixed word that means something is an enum in `src/types.ts`, not a string in the code. The enum's values are in saved
  files, so don't change them.
- Say each thing in one place. Prefer sets and maps over nested searches.
- No type warnings: `check.sh` fails on them.
- Raise `version` in `plugin.json` and `PLUGIN_VERSION` in `src/usage.ts` together, and add to `CHANGELOG.md`.
