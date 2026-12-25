/** The status line in plain words; the fill and score sentences drop when unknown. */
export function statusLine(phase: string, fill: number | null, score: number | null, waiting = false, auto = true): string {
  const words: Record<string, string> = {
    WATCH: 'ready',
    DUE: 'waiting for a quiet moment',
    PREPARE: 'preparing',
    COMPACT: 'compacting',
    QUIZ: 'checking what was kept',
    RESTORE: 'putting back what was lost',
    AUDIT: 'will recheck after your next message',
    COOL: 'ready',
  }
  const parts = ['TIDEMARK: ' + (waiting ? 'about to compact' : (words[phase] ?? phase)) + '.']
  if (!auto) parts.push('Automatic starts are off; /tidemark on turns them on.')
  if (fill !== null) parts.push('Context is ' + Math.round(fill) + '% of the way to automatic compaction.')
  if (score !== null) parts.push('Last score: ' + score + ' of 100.')
  return parts.join(' ')
}
