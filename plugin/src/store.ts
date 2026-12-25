// Records: what a cycle writes and where. Pure: no API, no I/O; the caller
// writes through $.fs. See docs/design.md, "Files".

import { Status, type Grade, type Probe, type RestoreMap, type Score } from './types'
import { hash12 } from './usage'

/** How many cycles a project keeps; older ones are deleted. */
export const KEEP = 20
/** The files of one cycle, the only ones ever deleted. */
export const CYCLE_FILES = ['map.json', 'probes.json', 'receipt.json']

export type Receipt = {
  n: number
  status: Status.Kept | Status.Restored | Status.Partial | Status.Unchecked | Status.Unmeasured
  score: Score
  grades: Grade[]
  answers: Record<string, string>
  audit: { status: Status.Restored | Status.Partial; missing: string[] } | null
  versions: { claudeCode: string; model: string }
  usage: { before: number | null; after: number | null; quizInput: number | null }
  timings: { preparedMs: number | null; compactedMs: number | null; quizMs: number | null }
  dropped: { id: string; reason: string }[]
  /** Tools ran between the compaction and the quiz. */
  late: boolean
}

/**
 * The folder one cycle's files live in, under the plugin's own data folder.
 * Named after the cycle's start time, not its number: the number restarts at
 * 1 on a reload and would overwrite older records.
 */
export function recordDir(dataDir: string, projectName: string, sessionId: string, folder: string): string {
  return [dataDir, projectName, sessionId, folder].join('/')
}

/**
 * The folder name of a project: readable, valid on every system, and unique
 * through the hash, because two projects can share a name.
 */
export function projectFolder(root: string): string {
  const tail = root.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(-60)
  return (tail === '' ? 'project' : tail) + '-' + hash12(root)
}

/** The cycles to delete: all but the newest `keep`. Only folders named by a start time count. */
export function oldCycles(cycles: { session: string; folder: string }[], keep = KEEP): { session: string; folder: string }[] {
  return cycles
    .filter((c) => /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d+Z$/.test(c.folder))
    .sort((a, b) => (a.folder < b.folder ? 1 : a.folder > b.folder ? -1 : 0))
    .slice(keep)
}

/** One line of scores.jsonl. */
export function scoreLine(receipt: Receipt): string {
  return JSON.stringify({
    n: receipt.n,
    score: receipt.score.score,
    status: receipt.status,
    correct: receipt.score.correct,
    partial: receipt.score.partial,
    wrong: receipt.score.wrong,
    missed: receipt.score.missed,
    model: receipt.versions.model,
    claudeCode: receipt.versions.claudeCode,
    late: receipt.late,
    tokensBefore: receipt.usage.before,
    tokensAfter: receipt.usage.after,
  })
}

/** The three cycle files as text. Redact the values first: see redacted() in register.ts. */
export function recordFiles(
  map: RestoreMap,
  kept: Probe[],
  receipt: Receipt,
): { mapJson: string; probesJson: string; receiptJson: string } {
  return {
    mapJson: JSON.stringify(map, null, 2),
    probesJson: JSON.stringify({ probes: kept }, null, 2),
    receiptJson: JSON.stringify(receipt, null, 2),
  }
}