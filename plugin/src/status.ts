/** The status line in plain words; the fill and score sentences drop when unknown. */
export function statusLine(phase: string, fill: number | null, score: number | null): string {
  const words: Record<string, string> = {
    WATCH: 'ready',
    DUE: 'waiting for a quiet moment',
    PREPARE: 'preparing',
    COMPACT: 'compacting',
    QUIZ: 'checking what was kept',
    RESTORE: 'putting back what was lost',
    AUDIT: 'will recheck after your next message',
    COOL: 'will recheck after your next message',
  }
  const parts = ['TIDEMARK: ' + (words[phase] ?? phase) + '.']
  if (fill !== null) parts.push('Context is ' + Math.round(fill) + '% of the way to automatic compaction.')
  if (score !== null) parts.push('Last score: ' + score + ' of 100.')
  return parts.join(' ')
}
