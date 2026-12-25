// Local usage recording: one JSON line per event, numbers and fixed words
// only. Pure: no Claude Code API, no I/O. See the queue row for the field
// list; anything not listed here is left out of every line.

import type { Grade, Kind, Probe } from './types'

/** Format version of the usage lines. */
export const USAGE_VERSION = 1
/** The plugin version, kept beside the lines so a test can compare it. */
export const PLUGIN_VERSION = '0.1.0'
/** Usage files older than this are dropped at session start. */
export const USAGE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000

const KINDS: Kind[] = ['goal', 'decision', 'ruled_out', 'next_step', 'reference', 'open_question']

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
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
  const len = bytes.length
  const withOne = [...bytes, 0x80]
  while (withOne.length % 64 !== 56) withOne.push(0)
  const bitLen = len * 8
  for (let i = 7; i >= 0; i--) withOne.push((bitLen / 2 ** (i * 8)) & 0xff)
  const w = new Array<number>(64)
  for (let off = 0; off < withOne.length; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = (withOne[off + i * 4] << 24) | (withOne[off + i * 4 + 1] << 16) | (withOne[off + i * 4 + 2] << 8) | withOne[off + i * 4 + 3]
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3)
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0
    }
    let [a, b, c, d, e, f, g, hh] = h
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const t1 = (hh + S1 + ch + K[i] + w[i]) | 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) | 0
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0
    h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0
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
const EXTRA_FIELDS: Record<string, readonly string[]> = {
  session_start: ['auto', 'compactionPoint', 'percentSet'],
  wait_start: ['fill'],
  wait_end: ['seconds', 'why'],
  prepare_end: ['startedBy', 'fill', 'ok', 'whyNot', 'cancelledBy', 'ms', 'entries', 'questions', 'dropped'],
  compact_end: ['startedBy', 'ok', 'tokensBefore', 'tokensAfter', 'ms'],
  quiz_end: ['ok', 'score', 'correct', 'partial', 'wrong', 'missed', 'byKind', 'late', 'ms'],
  restore_end: ['ok', 'putBack', 'unchecked'],
  audit_end: ['passed', 'stillMissing'],
  tokens: ['input', 'cached', 'cacheWrite', 'output'],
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
export function usageLine(base: UsageBase, event: string, extra: Record<string, unknown> = {}): string {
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
  for (const field of EXTRA_FIELDS[event] ?? []) {
    if (field in extra) line[field] = extra[field]
  }
  return JSON.stringify(line)
}

/** correct/partial/wrong/missed for every kind, from the grades and their probes. */
export function kindCounts(grades: Grade[], probes: Probe[]): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {}
  for (const kind of KINDS) out[kind] = { correct: 0, partial: 0, wrong: 0, missed: 0 }
  for (const g of grades) {
    const probe = probes.find((p) => p.id === g.probe)
    if (probe && out[probe.kind]) out[probe.kind][g.verdict] += 1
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