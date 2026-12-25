#!/usr/bin/env python3
"""Readable report over TIDEMARK usage files. Standard library only.

Takes files or folders of usage.jsonl files and prints: cycles by how they
started; how waits ended; scores (median, spread, share under 70); what was
lost by kind; the share unmeasured and why; seconds and tokens per cycle;
score against how full the context was; the same splits by version and model.
Every number says how many cycles it rests on.
"""
import json
import os
import statistics
import sys
from collections import Counter, defaultdict

KINDS = ["goal", "decision", "ruled_out", "next_step", "reference", "open_question", "finding"]


def read_lines(paths):
    """Every line of every file, in order, per file."""
    files = []
    for p in paths:
        if os.path.isdir(p):
            for name in sorted(os.listdir(p)):
                if name.endswith(".jsonl"):
                    files.append(os.path.join(p, name))
        else:
            files.append(p)
    out = []
    for f in files:
        with open(f, "r", encoding="utf-8") as fh:
            out.append((f, [json.loads(l) for l in fh if l.strip()]))
    return out


def cycles_of(lines):
    """Split one file's lines into cycles at each prepare_end. Lines before
    the first prepare_end (session_start, waits) ride the first cycle."""
    cycles = []
    current = None
    pending = []
    for o in lines:
        if o.get("event") == "prepare_end":
            current = {"prepare": o, "events": pending}
            pending = []
            cycles.append(current)
        elif current is not None:
            current["events"].append(o)
        else:
            pending.append(o)
    return cycles


def median(values):
    return statistics.median(values) if values else None


def fmt(v, suffix=""):
    return "unknown" if v is None else f"{v}{suffix}"


def report(files):
    all_cycles = []
    waits = Counter()
    wait_seconds = []
    sessions = Counter()
    for path, lines in files:
        for o in lines:
            if o.get("event") == "session_start":
                sessions["total"] += 1
            elif o.get("event") == "wait_end":
                waits[o.get("why", "unknown")] += 1
                if isinstance(o.get("seconds"), (int, float)):
                    wait_seconds.append(o["seconds"])
        for c in cycles_of(lines):
            c["file"] = path
            all_cycles.append(c)

    preps = [c["prepare"] for c in all_cycles if c["prepare"]]
    measured = [c for c in all_cycles if c["prepare"] and c["prepare"].get("ok")]
    # A cycle the person stopped did not fail to measure; it never compacted.
    stopped = [c for c in all_cycles if c["prepare"].get("whyNot") == "cancelled"]
    unmeasured = [c for c in all_cycles if not c["prepare"].get("ok") and c not in stopped]

    print(f"files: {len(files)}; sessions started: {sessions['total']}; cycles: {len(all_cycles)} "
          f"({len(measured)} measured, {len(unmeasured)} unmeasured, {len(stopped)} stopped)")

    print("\ncycles by how they started")
    by = Counter(p.get("startedBy", "unknown") for p in preps)
    for k in sorted(by):
        print(f"  {k}: {by[k]}")

    print("\nhow waits ended")
    total_waits = sum(waits.values())
    for k in sorted(waits):
        print(f"  {k}: {waits[k]} of {total_waits}")
    if wait_seconds:
        print(f"  median wait: {fmt(median(wait_seconds), ' s')} over {len(wait_seconds)} waits")

    scores = []
    for c in measured:
        for o in c["events"]:
            if o.get("event") == "quiz_end" and o.get("ok") and isinstance(o.get("score"), (int, float)):
                scores.append((o["score"], c))
                break
    vals = [s for s, _ in scores]
    print("\nscores")
    print(f"  measured cycles with a score: {len(vals)} of {len(measured)}")
    if vals:
        print(f"  median: {fmt(median(vals))}; spread: {min(vals)} to {max(vals)}")
        under = sum(1 for v in vals if v < 70)
        print(f"  under 70: {under} of {len(vals)}")

    print("\nwhat was lost by kind (wrong, missed and partial)")
    lost = Counter()
    rest = 0
    for c in measured:
        for o in c["events"]:
            if o.get("event") == "quiz_end" and o.get("byKind"):
                for kind in KINDS:
                    k = o["byKind"].get(kind, {})
                    lost[kind] += k.get("wrong", 0) + k.get("missed", 0) + k.get("partial", 0)
                rest += 1
                break
    for kind in KINDS:
        print(f"  {kind}: {lost[kind]} over {rest} cycles")

    print("\nunmeasured, and why")
    why = Counter(c["prepare"].get("whyNot") or "unknown" for c in unmeasured)
    for k in sorted(why):
        print(f"  {k}: {why[k]} of {len(unmeasured)}")

    print("\npreparations stopped, and how")
    how = Counter(c["prepare"].get("cancelledBy") or "unknown" for c in stopped)
    for k in sorted(how):
        print(f"  {k}: {how[k]} of {len(stopped)}")

    print("\nseconds and tokens per cycle")
    def per_cycle(event, key):
        vals = []
        for c in all_cycles:
            for o in c["events"] + ([c["prepare"]] if c["prepare"] else []):
                if o.get("event") == event and isinstance(o.get(key), (int, float)):
                    vals.append(o[key])
                    break
        return vals
    for event, label in (("prepare_end", "prepare"), ("compact_end", "compact"), ("quiz_end", "quiz")):
        vals = per_cycle(event, "ms")
        if vals:
            print(f"  {label}: median {fmt(median(vals), ' ms')} over {len(vals)} cycles")
    tok = []
    for c in all_cycles:
        for o in c["events"]:
            if o.get("event") == "tokens":
                tok.append(o)
                break
    if tok:
        for key in ("input", "cached", "cacheWrite", "output"):
            vals = [t[key] for t in tok if isinstance(t.get(key), (int, float))]
            if vals:
                print(f"  tokens {key}: median {fmt(median(vals))} over {len(vals)} cycles")

    print("\nscore against how full the context was")
    pairs = []
    for c in all_cycles:
        fill = c["prepare"].get("fill")
        score = None
        for o in c["events"]:
            if o.get("event") == "quiz_end" and o.get("ok") and isinstance(o.get("score"), (int, float)):
                score = o["score"]
                break
        if fill is not None and score is not None:
            pairs.append((fill, score))
    if pairs:
        for fill, score in sorted(pairs):
            print(f"  {round(fill)}% full: score {score}")
        print(f"  {len(pairs)} cycles with both; mean fill {fmt(round(sum(f for f, _ in pairs) / len(pairs), 1), '%')}, "
              f"mean score {fmt(round(sum(s for _, s in pairs) / len(pairs), 1))}")
    else:
        print("  no cycle has both a fill and a score yet")

    print("\nsame splits by version and model")
    groups = defaultdict(list)
    for c in all_cycles:
        src = c["prepare"] or (c["events"][0] if c["events"] else {})
        key = (src.get("claudeCodeVersion", "unknown"), src.get("model", "unknown"))
        groups[key].append(c)
    for (ver, model), cs in sorted(groups.items()):
        vals = []
        for c in cs:
            for o in c["events"]:
                if o.get("event") == "quiz_end" and o.get("ok") and isinstance(o.get("score"), (int, float)):
                    vals.append(o["score"])
                    break
        print(f"  claude {ver} / {model}: {len(cs)} cycles, "
              f"{len(vals)} scored, median score {fmt(median(vals))}")


def main(argv):
    if not argv:
        print(__doc__)
        return 2
    report(read_lines(argv))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))