// Local usage recording: one JSON line per event, numbers and fixed words
// only. Pure: no Claude Code API, no I/O. See the queue row for the field
// list; anything not listed here is left out of every line.

import { Kind, UsageEvent, Verdict, type Grade, type Probe } from './types'

/** Format version of the usage lines. */
export const USAGE_VERSION = 1
/** The plugin version, kept beside the lines so a test can compare it. */
export const PLUGIN_VERSION = '0.1.2'
/** Usage files older than this are dropped at session start. */
export const USAGE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000

const KINDS = Object.values(Kind)

// SHA-256, pure, because a hooks module may import only its own files.
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

function sha256(bytes: number[]): number[] {
  // Reading outside an array cannot happen here; the 0 is for the type checker.
  const at = (list: ArrayLike<number>, i: number): number => list[i] ?? 0
  const turn = (x: number, by: number): number => (x >>> by) | (x << (32 - by))
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  const data = [...bytes, 0x80]
  while (data.length % 64 !== 56) data.push(0)
  for (let i = 7; i >= 0; i--) data.push(((bytes.length * 8) / 2 ** (i * 8)) & 0xff)
  const w = new Int32Array(64)
  for (let off = 0; off < data.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = [0, 1, 2, 3].reduce((word, b) => (word << 8) | at(data, off + i * 4 + b), 0)
    }
    for (let i = 16; i < 64; i++) {
      const [a, b] = [at(w, i - 15), at(w, i - 2)]
      w[i] = at(w, i - 16) + (turn(a, 7) ^ turn(a, 18) ^ (a >>> 3)) + at(w, i - 7) + (turn(b, 17) ^ turn(b, 19) ^ (b >>> 10))
    }
    const v = [...h]
    for (let i = 0; i < 64; i++) {
      const [a, b, c, d, e, f, g, last] = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => at(v, n)) as [number, number, number, number, number, number, number, number]
      const one = (last + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + at(K, i) + at(w, i)) | 0
      const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0
      v.splice(0, 8, (one + two) | 0, a, b, c, (d + one) | 0, e, f, g)
    }
    v.forEach((x, n) => { h[n] = (at(h, n) + x) | 0 })
  }
  return h
}

/** The first 12 characters of the SHA-256 hex digest; session and project names. */
export function hash12(s: string): string {
  const bytes = Array.from(new TextEncoder().encode(s))
  const h = sha256(bytes)
  return h.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('').slice(0, 12)
}

/** The extra fields each event may carry, in order. Everything else is dropped. */
const EXTRA_FIELDS: Record<UsageEvent, readonly string[]> = {
  [UsageEvent.SessionStart]: ['auto', 'compactionPoint', 'percentSet'],
  [UsageEvent.WaitStart]: ['fill'],
  [UsageEvent.WaitEnd]: ['seconds', 'why'],
  [UsageEvent.PrepareEnd]: ['startedBy', 'fill', 'ok', 'whyNot', 'cancelledBy', 'ms', 'entries', 'questions', 'dropped'],
  [UsageEvent.CompactEnd]: ['startedBy', 'ok', 'tokensBefore', 'tokensAfter', 'ms'],
  [UsageEvent.QuizEnd]: ['ok', 'score', Verdict.Correct, Verdict.Partial, Verdict.Wrong, Verdict.Missed, 'byKind', 'late', 'ms'],
  [UsageEvent.RestoreEnd]: ['ok', 'putBack', 'unchecked', 'findings'],
  [UsageEvent.AuditEnd]: ['passed', 'stillMissing'],
  [UsageEvent.Tokens]: ['input', 'cached', 'cacheWrite', 'output'],
}

export type UsageBase = {
  at: string
  session: string
  project: string
  pluginVersion: string
  claudeCodeVersion: string
  model: string
}

/** One usage.jsonl line: the fixed base fields, then the event's allowed extras. */
export function usageLine(base: UsageBase, event: UsageEvent, extra: Record<string, unknown> = {}): string {
  const line: Record<string, unknown> = {
    v: USAGE_VERSION,
    at: base.at,
    session: base.session,
    project: base.project,
    pluginVersion: base.pluginVersion,
    claudeCodeVersion: base.claudeCodeVersion,
    model: base.model,
    event,
  }
  for (const field of EXTRA_FIELDS[event]) {
    if (field in extra) line[field] = extra[field]
  }
  return JSON.stringify(line)
}

/** correct/partial/wrong/missed for every kind, from the grades and their probes. */
export function kindCounts(grades: Grade[], probes: Probe[]): Record<Kind, Record<Verdict, number>> {
  const none = (): Record<Verdict, number> => ({ [Verdict.Correct]: 0, [Verdict.Partial]: 0, [Verdict.Wrong]: 0, [Verdict.Missed]: 0 })
  const out = Object.fromEntries(KINDS.map((k) => [k, none()])) as Record<Kind, Record<Verdict, number>>
  const kindOf = new Map(probes.map((p) => [p.id, p.kind]))
  for (const g of grades) {
    const kind = kindOf.get(g.probe)
    if (kind !== undefined) out[kind][g.verdict] += 1
  }
  return out
}

/**
 * Whether usage recording is on: a saved choice wins; without one the plugin
 * setting decides, and the setting defaults to on.
 */
export function usageEnabled(setting: boolean | undefined, saved: boolean | null | undefined): boolean {
  if (typeof saved === 'boolean') return saved
  return setting !== false
}

/** The usage file names older than the age limit, given their modification times. */
export function staleFiles(names: string[], mtime: (name: string) => number | null, now: number): string[] {
  return names.filter((name) => {
    const m = mtime(name)
    return m !== null && now - m > USAGE_MAX_AGE_MS
  })
}

/** The one file a session writes. */
export function usagePath(dataDir: string, sid: string): string {
  return dataDir + '/usage/' + hash12(sid) + '.jsonl'
}

/** Two lines about a usage file, for /tidemark usage. */
export function usageSummary(text: string): string {
  const lines = text.split('\n').flatMap((line): Record<string, unknown>[] => {
    try {
      return [JSON.parse(line)]
    } catch {
      return []
    }
  })
  const cycles = lines.filter((l) => l.event === UsageEvent.PrepareEnd).length
  const score = lines.filter((l) => l.event === UsageEvent.QuizEnd && typeof l.score === 'number').at(-1)?.score
  return (
    cycles + (cycles === 1 ? ' cycle' : ' cycles') + ' recorded this session.\n' +
    (score === undefined ? 'no measured compaction yet' : 'last score ' + score + ' of 100') + '. Last event: ' + (lines.at(-1)?.event ?? 'nothing recorded') + '.'
  )
}
