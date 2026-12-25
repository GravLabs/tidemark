// The gap note and the receipt text. Pure: no API, no I/O. See docs/design.md,
// "Restore" and "Receipt".

import type { Entry, Grade, Probe, RestoreMap, Score } from './types'

/**
 * One note holding only the entries behind probes that were missed, wrong or
 * partial, with corrections for wrong ones, plus the path of the full map.
 */
export function gapNote(map: RestoreMap, grades: Grade[], mapPath: string, unchecked: Entry[] = []): string {
  const lost = grades.filter((g) => g.verdict !== 'correct')
  const byEntry = new Map(map.entries.map((e) => [e.id, e]))
  const lines = ['TIDEMARK restore — items the compaction lost:']
  for (const grade of lost) {
    const probe = map.probes.find((p) => p.id === grade.probe)
    if (!probe) continue
    const entry = byEntry.get(probe.entry)
    if (!entry) continue
    let line = '- ' + entry.text
    if (grade.verdict === 'wrong') line += ' (corrected: ' + probe.expected + ')'
    else if (!entry.text.includes(probe.expected)) line += ' (answer: ' + probe.expected + ')'
    if (entry.pointer) line += ' [' + entry.pointer + ']'
    lines.push(line)
  }
  if (unchecked.length > 0) {
    lines.push('Not checked, included to be safe:')
    for (const e of unchecked) {
      let line = '- ' + e.text
      if (e.pointer) line += ' [' + e.pointer + ']'
      lines.push(line)
    }
  }
  if (mapPath) lines.push('Full map: ' + mapPath)
  return lines.join('\n')
}

/** The one short line shown to the person at the end. */
export function finalLine(score: Score | null, restored: number): string {
  if (!score || score.score === null) return 'TIDEMARK: this compaction was not measured.'
  const kept = 'kept ' + score.score + ' of 100'
  if (restored > 0) return 'TIDEMARK: ' + kept + '. Put back ' + restored + (restored === 1 ? ' item.' : ' items.')
  return 'TIDEMARK: ' + kept + '.'
}

/** The one line shown when the restore note could not be added. */
export function restoreDeniedLine(score: Score | null): string {
  if (!score || score.score === null) return 'TIDEMARK: this compaction was not measured.'
  return 'TIDEMARK: kept ' + score.score + ' of 100. The lost items could not be put back.'
}

/** RESTORED only if every lost probe is answered correctly at the audit. */
export function auditOutcome(lost: Probe[], grades: Grade[]): { status: 'RESTORED' | 'PARTIAL'; missing: string[] } {
  const verdict = new Map(grades.map((g) => [g.probe, g.verdict]))
  const missing = lost.filter((p) => verdict.get(p.id) !== 'correct').map((p) => p.id)
  return { status: missing.length === 0 ? 'RESTORED' : 'PARTIAL', missing }
}