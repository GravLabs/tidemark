// Records: what a cycle writes and where. Pure: no API, no I/O; the caller
// writes through $.fs. See docs/design.md, "Files".

import type { Grade, Probe, RestoreMap, Score } from './types'

export type Receipt = {
  n: number
  status: 'KEPT' | 'RESTORED' | 'PARTIAL' | 'UNCHECKED' | 'UNMEASURED'
  score: Score
  grades: Grade[]
  answers: Record<string, string>
  audit: { status: 'RESTORED' | 'PARTIAL'; missing: string[] } | null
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

/** The three cycle files as text, ready to write after redaction. */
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