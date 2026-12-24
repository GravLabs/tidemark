// TIDEMARK state machine. Pure: no Claude Code API, no I/O. See docs/design.md.
//
// step() never changes its input. An event that means nothing in the current
// phase returns the same state and no actions.

import type { Action, Event, State, Step } from './types'

/**
 * State plus one private field: whether a `recorded` event has arrived in the
 * current COOL stay. Rule 11 needs it; `step` still accepts and returns State.
 */
export type InternalState = State & { recorded: boolean }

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
  }
  const actions: Action[] = []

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
        }
        break
      }
      if (event.type === 'foreignCompaction') {
        s.phase = 'PREPARE'
        s.origin = 'foreign'
        actions.push({ type: 'prepare' })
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
          actions.push({ type: 'record', measured: false })
        } else if (event.lost === 0) {
          s.phase = 'COOL'
          actions.push({ type: 'record', measured: true })
        } else {
          s.phase = 'RESTORE'
          actions.push({ type: 'restore' })
        }
        break
      }
      if (event.type === 'foreignCompaction') {
        s.phase = 'COOL'
        actions.push({ type: 'record', measured: false })
        actions.push({ type: 'letRun' })
        break
      }
      break
    }
    case 'RESTORE': {
      if (event.type === 'restoreAdded') {
        s.phase = 'AUDIT'
        break
      }
      if (event.type === 'foreignCompaction') {
        s.phase = 'COOL'
        actions.push({ type: 'record', measured: false })
        actions.push({ type: 'letRun' })
        break
      }
      break
    }
    case 'AUDIT': {
      if (event.type === 'turnEnded' && event.reason === 'answer') {
        // Rule 10: ask the lost probes again; still AUDIT.
        actions.push({ type: 'audit' })
        break
      }
      if (event.type === 'audited') {
        s.phase = 'COOL'
        actions.push({ type: 'record', measured: true })
        break
      }
      if (event.type === 'foreignCompaction') {
        s.phase = 'COOL'
        actions.push({ type: 'record', measured: false })
        actions.push({ type: 'letRun' })
        break
      }
      break
    }
    case 'COOL': {
      if (event.type === 'recorded') {
        s.trigger = event.trigger
        s.recorded = true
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

  return { state: s, actions }
}
