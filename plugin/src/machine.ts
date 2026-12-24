// TIDEMARK state machine. Pure: no Claude Code API, no I/O. See docs/design.md.
//
// step() never changes its input. An event that means nothing in the current
// phase returns the same state and no actions.

import type { Action, Event, State, Step } from './types'

/**
 * State plus private fields:
 * - recorded: whether a `recorded` event has arrived during the current COOL
 *   stay (rule 11; it must arrive in COOL to count).
 * - auditSent: whether the audit action has been emitted during the current
 *   AUDIT stay (decision F3).
 * - dueByManual: whether manual put us in DUE, which exempts DUE from the
 *   fill-below-trigger exit (the /clear case).
 * `step` still accepts and returns State.
 */
export type InternalState = State & {
  recorded: boolean
  auditSent: boolean
  dueByManual: boolean
}

export function initialState(trigger = 80): InternalState {
  return {
    phase: 'WATCH',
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
  }
}

/** A quiet moment: idle, draft empty, last turn ended normally. */
function quiet(s: State): boolean {
  return s.idle && s.draftEmpty && s.lastTurnNormal
}

export function step(state: State, event: Event): Step {
  const s: InternalState = {
    ...(state as InternalState),
    recorded: (state as InternalState).recorded ?? false,
    auditSent: (state as InternalState).auditSent ?? false,
    dueByManual: (state as InternalState).dueByManual ?? false,
  }
  const actions: Action[] = []
  const wasDue = s.phase === 'DUE'

  // Rule 1: these updates happen in every phase.
  switch (event.type) {
    case 'turnEnded':
      s.fill = event.fill
      s.lastTurnNormal = event.reason === 'answer'
      break
    case 'stopped':
      s.lastTurnNormal = false
      break
    case 'quiet':
      s.idle = event.idle
      s.draftEmpty = event.draftEmpty
      break
  }

  // recorded can arrive in any phase: it always sets the trigger, but only
  // counts toward leaving COOL when it arrives in COOL.
  if (event.type === 'recorded') {
    s.trigger = event.trigger
    if (s.phase === 'COOL') s.recorded = true
  }

  switch (s.phase) {
    case 'WATCH': {
      if (event.type === 'manual') {
        // Rule 4: the person asked, so idle and draft empty are enough,
        // even after Esc. Otherwise wait in DUE.
        if (s.idle && s.draftEmpty) {
          s.phase = 'PREPARE'
          s.origin = 'own'
          actions.push({ type: 'prepare' })
        } else {
          s.phase = 'DUE'
          s.dueByManual = true
        }
        break
      }
      if (event.type === 'foreignCompaction') {
        s.phase = 'PREPARE'
        s.origin = 'foreign'
        actions.push({ type: 'prepare' })
        break
      }
      // Rule 2: due when fill is known and at or past the trigger.
      if (s.fill !== null && s.fill >= s.trigger) {
        s.phase = 'DUE'
        // Rule 3: checked after every event, including the one that made it due.
        if (quiet(s)) {
          s.phase = 'PREPARE'
          s.origin = 'own'
          actions.push({ type: 'prepare' })
        }
      }
      break
    }
    case 'DUE': {
      if (event.type === 'manual') {
        if (s.idle && s.draftEmpty) {
          s.phase = 'PREPARE'
          s.origin = 'own'
          actions.push({ type: 'prepare' })
        } else {
          s.dueByManual = true
        }
        break
      }
      if (event.type === 'foreignCompaction') {
        s.phase = 'PREPARE'
        s.origin = 'foreign'
        actions.push({ type: 'prepare' })
        break
      }
      // A known fill below the trigger means we are not due any more (/clear).
      // Manual keeps us here until a quiet moment.
      if (!s.dueByManual && s.fill !== null && s.fill < s.trigger) {
        s.phase = 'WATCH'
        break
      }
      if (quiet(s)) {
        s.phase = 'PREPARE'
        s.origin = 'own'
        actions.push({ type: 'prepare' })
      }
      break
    }
    case 'PREPARE': {
      if (event.type === 'promptSubmitted') {
        // Rule 5: our own forks are cancelled; a foreign compaction runs on.
        if (s.origin === 'own') {
          s.phase = 'DUE'
          actions.push({ type: 'cancelPrepare' })
        }
        break
      }
      if (event.type === 'stopped') {
        // Decision F4: Esc cancels our own preparation like a submitted prompt.
        if (s.origin === 'own') {
          s.phase = 'DUE'
          actions.push({ type: 'cancelPrepare' })
        }
        break
      }
      if (event.type === 'quiet') {
        // A draft started during our own preparation stops us: never compact
        // over a draft. A foreign preparation is not affected.
        if (s.origin === 'own' && (!event.idle || !event.draftEmpty)) {
          s.phase = 'DUE'
          actions.push({ type: 'cancelPrepare' })
        }
        break
      }
      if (event.type === 'foreignCompaction') {
        s.origin = 'foreign'
        break
      }
      if (event.type === 'prepared') {
        // Rule 6: a failed preparation still compacts, just unmeasured.
        s.measured = event.ok
        s.phase = 'COMPACT'
        actions.push(s.origin === 'foreign' ? { type: 'letRun' } : { type: 'compact' })
        break
      }
      break
    }
    case 'COMPACT': {
      if (event.type === 'compacted') {
        if (event.ok) {
          // Rule 7: fill is unknown until the next turn reports it.
          s.fill = null
          if (s.measured) {
            s.phase = 'QUIZ'
            actions.push({ type: 'quiz' })
          } else {
            s.phase = 'COOL'
            s.recorded = false
            actions.push({ type: 'record', measured: false })
          }
        } else {
          // Rule 8: wait for another normal turn.
          s.phase = 'DUE'
          s.lastTurnNormal = false
        }
      }
      break
    }
    case 'QUIZ': {
      if (event.type === 'quizGraded') {
        if (!event.ok) {
          s.phase = 'COOL'
          s.recorded = false
          actions.push({ type: 'record', measured: false })
        } else if (event.lost === 0) {
          s.phase = 'COOL'
          s.recorded = false
          actions.push({ type: 'record', measured: true })
        } else {
          s.phase = 'RESTORE'
          actions.push({ type: 'restore' })
        }
        break
      }
      if (event.type === 'foreignCompaction') {
        // Decision F1: close this cycle unmeasured and start a new one.
        s.phase = 'PREPARE'
        s.origin = 'foreign'
        actions.push({ type: 'record', measured: false })
        actions.push({ type: 'prepare' })
        break
      }
      break
    }
    case 'RESTORE': {
      if (event.type === 'restoreAdded') {
        if (event.ok) {
          s.phase = 'AUDIT'
          s.auditSent = false
        } else {
          // Decision F2: a failed restore note still closes the cycle, measured.
          s.phase = 'COOL'
          s.recorded = false
          actions.push({ type: 'record', measured: true })
        }
        break
      }
      if (event.type === 'foreignCompaction') {
        // Decision F1: the graded score survives; close and start a new one.
        s.phase = 'PREPARE'
        s.origin = 'foreign'
        actions.push({ type: 'record', measured: true })
        actions.push({ type: 'prepare' })
        break
      }
      break
    }
    case 'AUDIT': {
      if (event.type === 'turnEnded' && event.reason === 'answer') {
        // Rule 10, decision F3: audit at most once per AUDIT stay.
        if (!s.auditSent) {
          s.auditSent = true
          actions.push({ type: 'audit' })
        }
        break
      }
      if (event.type === 'audited') {
        s.phase = 'COOL'
        s.recorded = false
        actions.push({ type: 'record', measured: true })
        break
      }
      if (event.type === 'foreignCompaction') {
        // Decision F1: the graded score survives; close and start a new one.
        s.phase = 'PREPARE'
        s.origin = 'foreign'
        actions.push({ type: 'record', measured: true })
        actions.push({ type: 'prepare' })
        break
      }
      break
    }
    case 'COOL': {
      if (event.type === 'manual') {
        // Once recorded has arrived, manual behaves as it does in WATCH.
        if (s.recorded) {
          if (s.idle && s.draftEmpty) {
            s.phase = 'PREPARE'
            s.origin = 'own'
            actions.push({ type: 'prepare' })
          } else {
            s.phase = 'DUE'
            s.dueByManual = true
          }
        }
        break
      }
      if (event.type === 'foreignCompaction') {
        s.phase = 'PREPARE'
        s.origin = 'foreign'
        actions.push({ type: 'prepare' })
        break
      }
      // Rule 11: back to WATCH only once recorded, with a known fill below it.
      if (s.recorded && s.fill !== null && s.fill < s.trigger) {
        s.phase = 'WATCH'
      }
      break
    }
  }

  // Leaving DUE clears the manual exemption.
  if (wasDue && s.phase !== 'DUE') s.dueByManual = false

  return { state: s, actions }
}
