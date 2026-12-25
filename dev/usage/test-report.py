#!/usr/bin/env python3
"""Test for report.py on a small made-up file. Run: python3 dev/usage/test-report.py"""
import io
import json
import os
import sys
import tempfile
from contextlib import redirect_stdout

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import report

BASE = {
    "v": 1, "at": "2026-12-25T00:00:00.000Z", "session": "aaaa", "project": "bbbb",
    "pluginVersion": "0.0.1", "claudeCodeVersion": "2.1.357", "model": "m1",
}


def line(event, **extra):
    return json.dumps(dict(BASE, event=event, **extra))


LINES = [
    line("session_start", auto=True, compactionPoint=5000, percentSet=False),
    line("wait_start", fill=82),
    line("wait_end", seconds=4, why="typing"),
    line("prepare_end", startedBy="auto", fill=82, ok=True, whyNot=None, ms=1200, entries=6, questions=5, dropped=1),
    line("compact_end", startedBy="auto", ok=True, tokensBefore=4100, tokensAfter=1500, ms=800),
    line("quiz_end", ok=True, score=80, correct=4, partial=0, wrong=1, missed=0,
         byKind={"goal": {"correct": 1, "partial": 0, "wrong": 0, "missed": 0},
                 "next_step": {"correct": 1, "partial": 0, "wrong": 0, "missed": 0},
                 "decision": {"correct": 1, "partial": 0, "wrong": 0, "missed": 0},
                 "reference": {"correct": 1, "partial": 0, "wrong": 1, "missed": 0},
                 "ruled_out": {"correct": 0, "partial": 0, "wrong": 0, "missed": 0},
                 "open_question": {"correct": 0, "partial": 0, "wrong": 0, "missed": 0}},
         late=False, ms=900),
    line("restore_end", ok=True, putBack=1, unchecked=1),
    line("audit_end", passed=True, stillMissing=0),
    line("tokens", input=100, cached=50, output=20),
    line("prepare_end", startedBy="asked", ok=False, whyNot="timeout", ms=90000, entries=0, questions=0, dropped=0),
    line("prepare_end", startedBy="auto", fill=85, ok=False, whyNot="cancelled", cancelledBy="esc", ms=900, entries=0, questions=0, dropped=0),
    line("wait_start", fill=99),
    line("prepare_end", startedBy="other_compaction", fill=91, ok=True, whyNot=None, ms=1100, entries=6, questions=4, dropped=0),
    line("quiz_end", ok=True, score=60, correct=2, partial=1, wrong=1, missed=0,
         byKind={"goal": {"correct": 1, "partial": 0, "wrong": 0, "missed": 0},
                 "next_step": {"correct": 1, "partial": 1, "wrong": 0, "missed": 0},
                 "decision": {"correct": 0, "partial": 0, "wrong": 1, "missed": 0},
                 "reference": {"correct": 0, "partial": 0, "wrong": 0, "missed": 0},
                 "ruled_out": {"correct": 0, "partial": 0, "wrong": 0, "missed": 0},
                 "open_question": {"correct": 0, "partial": 0, "wrong": 0, "missed": 0}},
         late=False, ms=800),
    line("tokens", input=90, cached=40, output=15),
]

with tempfile.TemporaryDirectory() as d:
    path = os.path.join(d, "s.jsonl")
    with open(path, "w") as fh:
        fh.write("\n".join(LINES) + "\n")
    buf = io.StringIO()
    with redirect_stdout(buf):
        report.report(report.read_lines([d]))
    out = buf.getvalue()

checks = [
    ("cycles: 4", "cycles: 4 (2 measured, 1 unmeasured, 1 stopped)" in out),
    ("by startedBy auto: 2", "auto: 2" in out),
    ("by startedBy asked: 1", "asked: 1" in out),
    ("by startedBy other_compaction: 1", "other_compaction: 1" in out),
    ("wait ended typing: 1 of 1", "typing: 1 of 1" in out),
    ("median score 70", "median: 70.0" in out),
    ("spread 60 to 80", "spread: 60 to 80" in out),
    ("under 70: 1 of 2", "under 70: 1 of 2" in out),
    ("lost reference: 1", "reference: 1 over 2 cycles" in out),
    ("unmeasured timeout: 1 of 1", "timeout: 1 of 1" in out),
    ("prepare median 1150 ms", "prepare: median 1150.0 ms over 4 cycles" in out),
    ("tokens input median 95", "tokens input: median 95.0 over 2 cycles" in out),
    ("stopped by esc", "esc: 1 of 1" in out),
    ("each score has its own fill", "82% full: score 80" in out and "91% full: score 60" in out),
    ("version split", "claude 2.1.357 / m1: 4 cycles, 2 scored, median score 70.0" in out),
]
bad = [name for name, ok in checks if not ok]
if bad:
    print("FAILED:", bad)
    print(out)
    sys.exit(1)
print("report.py: all", len(checks), "checks pass")