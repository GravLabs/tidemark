// What the person should know at the start of a session. Pure: no API, no I/O.

/** The Claude Code releases every test has passed on, oldest first. */
export const TESTED = ['2.1.357', '2.1.358']

/** Plugins that also act on compactions, as `name@marketplace` or a bare name. */
const OTHERS = ['handoff@claude-code-handoff', 'deep-handoff', 'compaction-handoff', 'context-budget', 'compact-plus']

function parts(version: string): number[] | null {
  const m = version.match(/^(\d+)\.(\d+)\.(\d+)/)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

function compare(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] ?? 0) - (b[i] ?? 0)
  return 0
}

/** One line when this release is older or newer than all we tested; null otherwise. */
export function versionNotice(version: string, tested: readonly string[] = TESTED): string | null {
  const v = parts(version)
  const first = parts(tested[0] ?? '')
  const last = parts(tested[tested.length - 1] ?? '')
  if (v === null || first === null || last === null) return null
  if (compare(v, first) >= 0 && compare(v, last) <= 0) return null
  return 'TIDEMARK: not tested on Claude Code ' + v.join('.') + ' yet. If something looks wrong, type /tidemark off.'
}

/** The enabled plugins that also manage compactions, from the `enabledPlugins` setting. */
export function otherPlugins(enabled: unknown): string[] {
  if (typeof enabled !== 'object' || enabled === null) return []
  return Object.entries(enabled)
    .filter(([id, on]) => on !== false && (OTHERS.includes(id) || OTHERS.includes(id.split('@')[0] ?? '')))
    .map(([id]) => id.split('@')[0] ?? id)
    .sort()
}

export function otherNotice(names: string[]): string | null {
  if (names.length === 0) return null
  return 'TIDEMARK: ' + names.join(' and ') + ' also manages compactions. Use only one of them, or scores and notes may be wrong.'
}
