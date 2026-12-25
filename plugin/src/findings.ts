// Small findings along the way: a hard-coded limit, an odd value, a bug left
// alone. A summary drops these first, and they are too many to ask about. So
// each is looked up in the new summary, by its words. Pure: no API, no I/O.
import { plain } from './restore'

/** Most findings a map keeps. */
export const FINDINGS_MAX = 40
/** Longest finding. */
const LENGTH_MAX = 240
/** Share of a finding's words that one line of the summary must have. */
const ENOUGH = 0.7

/** The findings in a reply: plain lines, each once, as many as we keep. Anything else in the list is skipped. */
export function parseFindings(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const texts = value.filter((v): v is string => typeof v === 'string').map((v) => plain(v, LENGTH_MAX))
  return [...new Set(texts.filter((t) => t !== ''))].slice(0, FINDINGS_MAX)
}

/** The words that carry a text: numbers, names, and longer words. Of a path only the file, since a summary shortens paths. */
function words(text: string): Set<string> {
  const all = text.toLowerCase().match(/[\p{L}\p{N}_][\p{L}\p{N}_./-]*/gu) ?? []
  const bare = all.map((w) => (w.split('/').at(-1) ?? w).replace(/[.-]+$/, ''))
  return new Set(bare.filter((w) => /\p{N}/u.test(w) || w.length > 3))
}

/** The findings that no line of the summary still tells. Every number and file name of a finding has to be there. */
export function lostFindings(findings: string[], summary: string): string[] {
  const lines = summary.split('\n').map(words)
  return findings.filter((finding) => {
    const wanted = words(finding)
    const needed = [...wanted].filter((w) => /^\p{N}|\.\p{L}/u.test(w))
    return !lines.some((line) => needed.every((x) => line.has(x)) && [...wanted].filter((w) => line.has(w)).length >= ENOUGH * wanted.size)
  })
}
