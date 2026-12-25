"""Where the current run is recorded: the one place that says so."""
import os
import sys

# In a folder of our own: anyone can plant a file at a fixed path in /tmp, and
# stop deletes the folder the record names.
MANIFEST = os.environ.get('TIDEMARK_MANIFEST') or os.path.join(os.path.expanduser('~/.cache/tidemark-dev'), 'session-run.json')


def from_args():
    """The run a check looks at: its first argument, or the current one."""
    return sys.argv[1] if len(sys.argv) > 1 else MANIFEST
