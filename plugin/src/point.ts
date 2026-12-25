// Where automatic compaction really starts. Pure: no API, no I/O.

/** Claude Code stops this far below the usable window by default (2.1.357). */
const MARGIN = 13000

/**
 * The token count at which Claude Code compacts by itself.
 *
 * `reported` is the engine's own figure. It follows a fixed window
 * (autoCompactWindow, /autocompact), but not CLAUDE_AUTOCOMPACT_PCT_OVERRIDE,
 * although the engine obeys that: a percentage of the usable window, or the
 * reported point if that is lower. Measured on 2.1.357, see docs/design.md.
 */
export function compactionPoint(reported: number, percentSetting: string | null | undefined): number {
  const percent = Number.parseFloat(percentSetting ?? '')
  if (!(percent > 0 && percent <= 100)) return reported
  return Math.min(reported, ((reported + MARGIN) * percent) / 100)
}
