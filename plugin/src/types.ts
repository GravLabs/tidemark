// Shared contract for the pure modules. See docs/design.md for the reasons.
// The values of the enums are what the records and usage files hold: a changed
// value makes old files unreadable.

// ---- State machine (src/machine.ts) ----

/** Where a cycle stands. See docs/design.md, "State machine". */
export enum Phase {
  Watch = 'WATCH',
  Due = 'DUE',
  Prepare = 'PREPARE',
  Compact = 'COMPACT',
  Quiz = 'QUIZ',
  Restore = 'RESTORE',
  Audit = 'AUDIT',
  Cool = 'COOL',
}

/** Own: we call compact. Foreign: automatic or typed, already under way. */
export enum Origin {
  Own = 'own',
  Foreign = 'foreign',
}

export enum EventType {
  TurnEnded = 'turnEnded',
  Stopped = 'stopped',
  Quiet = 'quiet',
  PromptSubmitted = 'promptSubmitted',
  Manual = 'manual',
  Auto = 'auto',
  Waited = 'waited',
  ForeignCompaction = 'foreignCompaction',
  Prepared = 'prepared',
  Compacted = 'compacted',
  QuizGraded = 'quizGraded',
  RestoreAdded = 'restoreAdded',
  Audited = 'audited',
  Recorded = 'recorded',
}

export enum ActionType {
  Wait = 'wait',
  CancelWait = 'cancelWait',
  Prepare = 'prepare',
  CancelPrepare = 'cancelPrepare',
  Compact = 'compact',
  LetRun = 'letRun',
  Quiz = 'quiz',
  Restore = 'restore',
  Audit = 'audit',
  Record = 'record',
  GiveUp = 'giveUp',
}

/** How a turn ended, in the engine's words. */
export enum TurnEnd {
  Answer = 'answer',
  Aborted = 'aborted',
  Refusal = 'refusal',
  Error = 'error',
}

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
  origin: Origin | null
  /** False when this cycle has no usable probes. */
  measured: boolean
  /** Whether a `recorded` event has arrived during the current COOL stay; it must arrive there to count. */
  recorded: boolean
  /** Whether the audit has been asked for during the current AUDIT stay. */
  auditSent: boolean
  /** Whether /tidemark now put us in DUE, which exempts DUE from the fill-below-trigger exit (the /clear case). */
  dueByManual: boolean
  /** Whether the quiet wait before an automatic start is running. */
  waiting: boolean
  /** Whether a compaction may start by itself (/tidemark off). */
  auto: boolean
  /** This quiet moment has had its automatic start: it ran, or the person stopped it. Only another reply opens a new one. */
  spent: boolean
  /** The lowest fill seen since the last compaction, or null. */
  low: number | null
  /** Our own compactions that failed in a row. Enough of them, and nothing starts by itself until one works or /tidemark on. */
  failures: number
}

export type Event =
  | { type: EventType.TurnEnded; reason: TurnEnd; fill: number | null }
  /** The person pressed Esc. */
  | { type: EventType.Stopped }
  | { type: EventType.Quiet; idle: boolean; draftEmpty: boolean }
  | { type: EventType.PromptSubmitted }
  /** /tidemark now */
  | { type: EventType.Manual }
  /** /tidemark on or off: whether a compaction may start by itself. */
  | { type: EventType.Auto; on: boolean }
  /** The quiet wait has run its full time. */
  | { type: EventType.Waited }
  /** A compaction we did not start reached our hook. */
  | { type: EventType.ForeignCompaction }
  /** ok: false covers failure, timeout and too few usable probes. */
  | { type: EventType.Prepared; ok: boolean }
  | { type: EventType.Compacted; ok: boolean }
  /** ok: false means the quiz could not be graded. lost counts missed, wrong and partial. */
  | { type: EventType.QuizGraded; ok: boolean; lost: number }
  /** ok: false means the note could not be added. */
  | { type: EventType.RestoreAdded; ok: boolean }
  /** Always sent once the audit ends, even if it failed or timed out. */
  | { type: EventType.Audited }
  | { type: EventType.Recorded; trigger: number }

export type Action =
  /** Tell the person, and start the quiet wait before an automatic start. */
  | { type: ActionType.Wait }
  | { type: ActionType.CancelWait }
  | { type: ActionType.Prepare }
  | { type: ActionType.CancelPrepare }
  /** Call $.session.compact. */
  | { type: ActionType.Compact }
  /** Let the compaction already under way continue. */
  | { type: ActionType.LetRun }
  | { type: ActionType.Quiz }
  | { type: ActionType.Restore }
  | { type: ActionType.Audit }
  /** Save the cycle's receipt and score. */
  | { type: ActionType.Record; measured: boolean }
  /** Say that automatic starts have stopped, because compactions keep failing. */
  | { type: ActionType.GiveUp }

export type Step = { state: State; actions: Action[] }

// ---- Map and probes (src/probes.ts) ----

/** What an entry of the map is about. */
export enum Kind {
  Goal = 'goal',
  Decision = 'decision',
  RuledOut = 'ruled_out',
  NextStep = 'next_step',
  Reference = 'reference',
  OpenQuestion = 'open_question',
}

/** Exact: the bare value has to match. Model: a separate request judges the meaning. */
export enum GradeBy {
  Exact = 'exact',
  Model = 'model',
}

export type Entry = { id: string; kind: Kind; text: string; pointer?: string }

export type Probe = {
  id: string
  /** The id of the entry this probe tests. */
  entry: string
  kind: Kind
  grade: GradeBy
  question: string
  expected: string
}

export type RestoreMap = {
  entries: Entry[]
  probes: Probe[]
  /** Small things that came up along the way and nobody acted on; asked for separately, see src/findings.ts. */
  findings?: string[]
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

/** Why a question is thrown out before the compaction. */
export enum DropReason {
  NoQuestion = 'empty question',
  NoAnswer = 'empty expected answer',
  NotSaid = 'expected text not found in the conversation',
  LineNumbers = 'line numbers are not stable',
  GivesAway = 'question gives away an answer',
  TooMany = 'over the 12-probe cap',
}

export type Dropped = { id: string; reason: DropReason }

// ---- Grading (src/grade.ts) ----

export enum Verdict {
  Correct = 'correct',
  Partial = 'partial',
  Wrong = 'wrong',
  Missed = 'missed',
}

/** What the receipt says. Kept: nothing was lost. Unchecked: lost items were put back, and not asked again yet. */
export enum Status {
  Kept = 'KEPT',
  Restored = 'RESTORED',
  Partial = 'PARTIAL',
  Unchecked = 'UNCHECKED',
  Unmeasured = 'UNMEASURED',
}

export type Grade = { probe: string; verdict: Verdict }

export type Score = {
  /** 0 to 100, rounded; null when there are no grades. */
  score: number | null
  correct: number
  partial: number
  wrong: number
  missed: number
}

// ---- What ends and starts things (hooks/register.ts, src/usage.ts) ----

/** What ended a wait or a preparation. */
export enum EndedBy {
  Ran = 'ran',
  Typing = 'typing',
  Esc = 'esc',
  Prompt = 'prompt',
  Busy = 'busy',
  Off = 'off',
  Asked = 'asked',
  OtherCompaction = 'other_compaction',
  SessionEnd = 'session_end',
  /** Claude Code answers nothing on the side before the session's first reply. */
  TooEarly = 'too_early',
  Unknown = 'unknown',
}

export enum StartedBy {
  Auto = 'auto',
  Asked = 'asked',
  OtherCompaction = 'other_compaction',
}

/** Why a compaction is not measured. */
export enum WhyNot {
  Timeout = 'timeout',
  NoReply = 'no_reply',
  UnreadableMap = 'unreadable_map',
  MissingQuestions = 'missing_questions',
  TooFewAfterBaseline = 'too_few_after_baseline',
  Cancelled = 'cancelled',
  Interrupted = 'interrupted',
  Error = 'error',
}

/** The lines a usage file can hold. */
export enum UsageEvent {
  SessionStart = 'session_start',
  WaitStart = 'wait_start',
  WaitEnd = 'wait_end',
  PrepareEnd = 'prepare_end',
  CompactEnd = 'compact_end',
  QuizEnd = 'quiz_end',
  RestoreEnd = 'restore_end',
  AuditEnd = 'audit_end',
  Tokens = 'tokens',
}
