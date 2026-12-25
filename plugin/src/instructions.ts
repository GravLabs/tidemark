// What we tell the summarizer. Pure: no API, no I/O.
import { plain } from './restore'

const OURS = 'Keep goals, decisions with reasons, rejected options, the next step, and open questions. Copy names, numbers, file paths, commands and table rows exactly.'
/** Longest addition: it is an instruction, not a place for notes. */
const ADDED_MAX = 500

/** Our own instructions, and what the person wants kept as well. Theirs is added, so it cannot drop anything of ours. */
export function compactInstructions(...added: string[]): string {
  const theirs = new Set(added.map((a) => plain(a, ADDED_MAX)).filter((a) => a !== ''))
  return [OURS, ...[...theirs].map((a) => 'Also keep: ' + a)].join(' ')
}
