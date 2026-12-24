// Records: what a cycle writes and where. Pure: no API, no I/O; the caller
// writes through $.fs. See docs/design.md, "Files".

import type { Grade, Probe, RestoreMap, Score } from './types'

export type Receipt = {
  n: number
  status: 'RESTORED' | 'PARTIAL' | 'UNMEASURED'
  score: Score
  grades: Grade[]
  answers: Record<string, string>
  audit: { status: 'RESTORED' | 'PARTIAL'; missing: string[] } | null
  versions: { claudeCode: string; model: string }
  tokens: { before: number | null; after: number | null; quizInput: number | null }
  timings: { preparedMs: number | null; compactedMs: number | null; quizMs: number | null }
  dropped: { id: string; reason: string }[]
}

/** The folder one cycle's files live in, under the plugin's own data folder. */
export function recordDir(dataDir: string, projectName: string, sessionId: string, n: number): string {
  return [dataDir, projectName, sessionId, String(n)].join('/')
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
    tokensBefore: receipt.tokens.before,
    tokensAfter: receipt.tokens.after,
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