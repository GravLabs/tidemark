// TIDEMARK state machine. Pure: no Claude Code API, no I/O. See docs/design.md.
//
// step() never changes its input. An event that means nothing in the current
// phase returns the same state and no actions.

import { ActionType, EventType, Origin, Phase, TurnEnd, type Action, type Event, type State, type Step } from './types'

/** Each failed try costs requests over the whole conversation. */
const MAX_FAILURES = 2
/** Phases in which a compaction we did not start is not a new cycle: it takes over ours, or ours is running. */
const BUSY: ReadonlySet<Phase> = new Set([Phase.Prepare, Phase.Compact])
/** Phases after our compaction whose cycle is not recorded yet. */
const OPEN: ReadonlySet<Phase> = new Set([Phase.Quiz, Phase.Restore, Phase.Audit])
/** After a compaction, how much the context must grow before another may start by itself. */
const REGROWTH = 10

export function initialState(trigger = 80): State {
  return {
    phase: Phase.Watch,
    trigger,
    fill: null,
    lastTurnNormal: false,
    idle: false,
    draftEmpty: false,
    origin: null,
    measured: false,
    recorded: false,
    auditSent: false,
    dueByManual: false,
    waiting: false,
    auto: true,
    spent: false,
    low: null,
    failures: 0,
  }
}

/** Whether this quiet moment may start a compaction by itself. */
function mayStart(s: State): boolean {
  return !s.spent && s.failures < MAX_FAILURES
}

/** A quiet moment: idle, draft empty, last turn ended normally. */
function quiet(s: State): boolean {
  return s.idle && s.draftEmpty && s.lastTurnNormal
}

/** Start preparing. */
function prepare(s: State, actions: Action[], origin: Origin): void {
  s.phase = Phase.Prepare
  s.origin = origin
  actions.push({ type: ActionType.Prepare })
}

/** The person asked: idle and an empty box are enough, also after Esc. Otherwise wait in DUE. */
function asked(s: State, actions: Action[]): void {
  if (s.idle && s.draftEmpty) prepare(s, actions, Origin.Own)
  else {
    s.phase = Phase.Due
    s.dueByManual = true
  }
}

/** Due: start the quiet wait, if this moment allows it. */
function due(s: State, actions: Action[]): void {
  s.phase = Phase.Due
  if (quiet(s) && mayStart(s)) {
    s.waiting = true
    actions.push({ type: ActionType.Wait })
  }
}

/** Close the cycle. */
function close(s: State, actions: Action[], measured: boolean): void {
  s.phase = Phase.Cool
  s.recorded = false
  actions.push({ type: ActionType.Record, measured })
}

/** Our own preparation stops; a foreign compaction runs on. */
function cancel(s: State, actions: Action[]): void {
  if (s.origin !== Origin.Own) return
  s.phase = Phase.Due
  actions.push({ type: ActionType.CancelPrepare })
}

export function step(state: State, event: Event): Step {
  const s: State = { ...state }
  const actions: Action[] = []
  const wasDue = s.phase === Phase.Due

  note(s, event)
  advance(s, event, actions)

  // Our own preparation uses up this quiet moment, also when it is cancelled.
  if (s.phase === Phase.Prepare && s.origin === Origin.Own) s.spent = true

  // Leaving DUE clears the manual exemption and ends a wait, before anything
  // that starts instead.
  if (wasDue && s.phase !== Phase.Due) {
    s.dueByManual = false
    if (s.waiting) actions.unshift({ type: ActionType.CancelWait })
    s.waiting = false
  }
  return { state: s, actions }
}

/** What an event tells us in every phase. */
function note(s: State, event: Event): void {
  switch (event.type) {
    case EventType.TurnEnded:
      s.fill = event.fill
      s.lastTurnNormal = event.reason === TurnEnd.Answer
      s.spent = false
      if (s.fill !== null) s.low = Math.min(s.low ?? s.fill, s.fill)
      break
    case EventType.Stopped:
      s.lastTurnNormal = false
      break
    case EventType.Quiet:
      s.idle = event.idle
      s.draftEmpty = event.draftEmpty
      break
    case EventType.PromptSubmitted:
      // A reply is on its way: not idle until the next quiet event says so.
      s.idle = false
      break
    case EventType.Auto:
      s.auto = event.on
      if (event.on) {
        s.spent = false
        s.failures = 0
      }
      break
    case EventType.Recorded:
      // It always sets the trigger, but only counts toward leaving COOL when
      // it arrives there.
      s.trigger = event.trigger
      if (s.phase === Phase.Cool) s.recorded = true
      break
  }
}

/** What an event does in the phase we are in. */
function advance(s: State, event: Event, actions: Action[]): void {
  // A compaction we did not start. In these phases it begins a new cycle; one
  // that was still open is closed first, and a score it already has survives.
  if (event.type === EventType.ForeignCompaction && !BUSY.has(s.phase)) {
    if (OPEN.has(s.phase)) actions.push({ type: ActionType.Record, measured: s.phase !== Phase.Quiz })
    return prepare(s, actions, Origin.Foreign)
  }

  switch (s.phase) {
    case Phase.Watch:
      if (event.type === EventType.Manual) asked(s, actions)
      // Checked after every event, so the one that made it due starts the wait.
      else if (s.auto && s.fill !== null && s.fill >= s.trigger) due(s, actions)
      return

    case Phase.Due:
      if (event.type === EventType.Manual) return asked(s, actions)
      // A known fill below the trigger means we are not due any more (/clear).
      // Neither are we when the person has switched automatic starts off.
      // Manual keeps us here until a quiet moment.
      if (!s.dueByManual && (!s.auto || (s.fill !== null && s.fill < s.trigger))) {
        s.phase = Phase.Watch
      } else if (!quiet(s)) {
        // A draft, Esc or a new prompt ends the wait. An empty box does not
        // bring it back: the person is there.
        if (!s.waiting) return
        s.waiting = false
        s.spent = true
        actions.push({ type: ActionType.CancelWait })
      } else if (s.dueByManual || (s.waiting && event.type === EventType.Waited)) {
        // The person asked for it, or the full wait has passed in quiet.
        prepare(s, actions, Origin.Own)
      } else if (!s.waiting) due(s, actions)
      return

    case Phase.Prepare:
      switch (event.type) {
        case EventType.PromptSubmitted:
        case EventType.Stopped:
          return cancel(s, actions)
        case EventType.Quiet:
          // Never compact over a draft.
          if (!event.idle || !event.draftEmpty) cancel(s, actions)
          return
        case EventType.ForeignCompaction:
          s.origin = Origin.Foreign
          return
        case EventType.Prepared:
          // A failed preparation still compacts, just unmeasured.
          s.measured = event.ok
          s.phase = Phase.Compact
          actions.push({ type: s.origin === Origin.Foreign ? ActionType.LetRun : ActionType.Compact })
      }
      return

    case Phase.Compact:
      if (event.type !== EventType.Compacted) return
      if (!event.ok) {
        // Wait for another normal turn.
        s.phase = Phase.Due
        s.lastTurnNormal = false
        if (s.origin === Origin.Own) s.failures += 1
        if (s.origin === Origin.Own && s.auto && s.failures === MAX_FAILURES) actions.push({ type: ActionType.GiveUp })
        return
      }
      // The fill is unknown until the next turn reports it.
      s.fill = null
      s.low = null
      s.failures = 0
      if (!s.measured) return close(s, actions, false)
      s.phase = Phase.Quiz
      actions.push({ type: ActionType.Quiz })
      return

    case Phase.Quiz:
      if (event.type !== EventType.QuizGraded) return
      if (!event.ok || event.lost === 0) return close(s, actions, event.ok)
      s.phase = Phase.Restore
      actions.push({ type: ActionType.Restore })
      return

    case Phase.Restore:
      if (event.type !== EventType.RestoreAdded) return
      // A failed note still closes the cycle, measured.
      if (!event.ok) return close(s, actions, true)
      s.phase = Phase.Audit
      s.auditSent = false
      return

    case Phase.Audit:
      if (event.type === EventType.Audited) return close(s, actions, true)
      // At most one audit per stay.
      if (event.type !== EventType.TurnEnded || event.reason !== TurnEnd.Answer || s.auditSent) return
      s.auditSent = true
      actions.push({ type: ActionType.Audit })
      return

    case Phase.Cool:
      if (!s.recorded) return
      if (event.type === EventType.Manual) return asked(s, actions)
      if (s.fill === null) return
      if (s.fill < s.trigger) s.phase = Phase.Watch
      // Never seen below the trigger since the compaction, but well grown
      // again. Without the growth, a context that stays large would be
      // compacted after every reply.
      else if (s.auto && s.low !== null && s.fill >= s.low + REGROWTH) due(s, actions)
  }
}
