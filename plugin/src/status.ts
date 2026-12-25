/** The status line in plain words; the fill and score sentences drop when unknown. */
import { Phase } from './types'
export function statusLine(phase: string, fill: number | null, score: number | null, waiting = false, auto = true): string {
  const words: Record<string, string> = {
    [Phase.Watch]: 'ready',
    [Phase.Due]: 'waiting for a quiet moment',
    [Phase.Prepare]: 'preparing',
    [Phase.Compact]: 'compacting',
    [Phase.Quiz]: 'checking what was kept',
    [Phase.Restore]: 'putting back what was lost',
    [Phase.Audit]: 'will recheck after your next message',
    [Phase.Cool]: 'ready',
  }
  const parts = [(waiting ? 'about to compact' : (words[phase] ?? phase)) + '.']
  if (!auto) parts.push('Automatic starts are off; /tidemark on turns them on.')
  if (fill !== null) parts.push('Context is ' + Math.round(fill) + '% of the way to automatic compaction.')
  if (score !== null) parts.push('Last score: ' + score + ' of 100.')
  return parts.join(' ')
}
