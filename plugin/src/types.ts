// Shared contract for the pure modules. See docs/design.md for the reasons.
// Nothing in src/ calls the Claude Code API in step 1.

// ---- State machine (src/machine.ts) ----

export type Phase =
  | 'WATCH' | 'DUE' | 'PREPARE' | 'COMPACT' | 'QUIZ' | 'RESTORE' | 'AUDIT' | 'COOL'

export type State = {
  phase: Phase
  /** Fill at which a compaction is due, as a percentage of the auto-compaction point. */
  trigger: number
  /** Last known fill, same unit; null when unknown (just after a compaction). */
  fill: number | null
  /** False after Esc, an error or a failed compaction, until a turn ends normally. */
  lastTurnNormal: boolean
  idle: boolean
  draftEmpty: boolean
  /** 'own': we call compact. 'foreign': automatic or typed, already under way. */
  origin: 'own' | 'foreign' | null
  /** False when this cycle has no usable probes. */
  measured: boolean
}

export type Event =
  | { type: 'turnEnded'; reason: 'answer' | 'aborted' | 'refusal' | 'error'; fill: number | null }
  /** The person pressed Esc. */
  | { type: 'stopped' }
  | { type: 'quiet'; idle: boolean; draftEmpty: boolean }
  | { type: 'promptSubmitted' }
  /** /tidemark now */
  | { type: 'manual' }
  /** /tidemark on or off: whether a compaction may start by itself. */
  | { type: 'auto'; on: boolean }
  /** The quiet wait has run its full time. */
  | { type: 'waited' }
  /** A compaction we did not start reached our hook. */
  | { type: 'foreignCompaction' }
  /** ok: false covers failure, timeout and too few usable probes. */
  | { type: 'prepared'; ok: boolean }
  | { type: 'compacted'; ok: boolean }
  /** ok: false means the quiz could not be graded. lost counts missed, wrong and partial. */
  | { type: 'quizGraded'; ok: boolean; lost: number }
  /** ok: false means the note could not be added. */
  | { type: 'restoreAdded'; ok: boolean }
  /** Always sent once the audit ends, even if it failed or timed out. */
  | { type: 'audited' }
  | { type: 'recorded'; trigger: number }

export type Action =
  /** Tell the person, and start the quiet wait before an automatic start. */
  | { type: 'wait' }
  | { type: 'cancelWait' }
  | { type: 'prepare' }
  | { type: 'cancelPrepare' }
  /** Call $.session.compact. */
  | { type: 'compact' }
  /** Let the compaction already under way continue. */
  | { type: 'letRun' }
  | { type: 'quiz' }
  | { type: 'restore' }
  | { type: 'audit' }
  /** Save the cycle's receipt and score. */
  | { type: 'record'; measured: boolean }
  /** Say that automatic starts have stopped, because compactions keep failing. */
  | { type: 'giveUp' }

export type Step = { state: State; actions: Action[] }

// ---- Map and probes (src/probes.ts) ----

export type Kind =
  | 'goal' | 'decision' | 'ruled_out' | 'next_step' | 'reference' | 'open_question'

export type Entry = { id: string; kind: Kind; text: string; pointer?: string }

export type Probe = {
  id: string
  /** The id of the entry this probe tests. */
  entry: string
  kind: Kind
  grade: 'exact' | 'model'
  question: string
  expected: string
}

export type RestoreMap = { entries: Entry[]; probes: Probe[] }

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

export type Dropped = { id: string; reason: string }

// ---- Grading (src/grade.ts) ----

export type Verdict = 'correct' | 'partial' | 'wrong' | 'missed'

export type Grade = { probe: string; verdict: Verdict }

export type Score = {
  /** 0 to 100, rounded; null when there are no grades. */
  score: number | null
  correct: number
  partial: number
  wrong: number
  missed: number
}
