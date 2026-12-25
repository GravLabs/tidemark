import { expect, test } from 'claude-code/testing'

import { initialState, step } from '../src/machine'
import type { Event, State } from '../src/types'

/** A state that is due and quiet, one event away from PREPARE. */
function dueQuiet(): State {
  return {
    ...initialState(),
    phase: 'DUE',
    fill: 85,
    lastTurnNormal: true,
    idle: true,
    draftEmpty: true,
  }
}

// ---- Rule 1: updates happen in every phase ----

test('turnEnded updates fill and sets lastTurnNormal only for answer', () => {
  const s = initialState()
  const r = step(s, { type: 'turnEnded', reason: 'answer', fill: 42 })
  expect(r.state.fill).toBe(42)
  expect(r.state.lastTurnNormal).toBe(true)
  const r2 = step(r.state, { type: 'turnEnded', reason: 'error', fill: 50 })
  expect(r2.state.fill).toBe(50)
  expect(r2.state.lastTurnNormal).toBe(false)
})

test('stopped sets lastTurnNormal false', () => {
  const s = { ...dueQuiet() }
  const r = step(s, { type: 'stopped' })
  expect(r.state.lastTurnNormal).toBe(false)
})

test('quiet updates idle and draftEmpty', () => {
  const r = step(initialState(), { type: 'quiet', idle: true, draftEmpty: false })
  expect(r.state.idle).toBe(true)
  expect(r.state.draftEmpty).toBe(false)
})

test('rule 1 updates happen in every phase, not just WATCH', () => {
  const s = { ...initialState(), phase: 'PREPARE' as const, origin: 'own' as const }
  const r = step(s, { type: 'turnEnded', reason: 'answer', fill: 91 })
  expect(r.state.fill).toBe(91)
  expect(r.state.lastTurnNormal).toBe(true)
  expect(r.state.phase).toBe('PREPARE')
})

// ---- Rule 2: WATCH -> DUE at the trigger ----

test('WATCH goes to DUE when fill reaches the trigger', () => {
  const r = step(initialState(80), { type: 'turnEnded', reason: 'answer', fill: 80 })
  expect(r.state.phase).toBe('DUE')
  expect(r.actions).toEqual([])
})

test('WATCH stays when fill is unknown or below the trigger', () => {
  expect(step(initialState(80), { type: 'turnEnded', reason: 'answer', fill: null }).state.phase).toBe('WATCH')
  expect(step(initialState(80), { type: 'turnEnded', reason: 'answer', fill: 79 }).state.phase).toBe('WATCH')
})

// ---- Rule 3: DUE -> PREPARE at a quiet moment ----

test('DUE waits through a quiet moment before it prepares', () => {
  const w = step(dueQuiet(), { type: 'quiet', idle: true, draftEmpty: true })
  expect(w.state.phase).toBe('DUE')
  expect(w.actions).toEqual([{ type: 'wait' }])
  // Still quiet: the wait runs on, and is not started twice.
  expect(step(w.state, { type: 'quiet', idle: true, draftEmpty: true }).actions).toEqual([])
  const r = step(w.state, { type: 'waited' })
  expect(r.state.phase).toBe('PREPARE')
  expect(r.state.origin).toBe('own')
  expect(r.actions).toEqual([{ type: 'cancelWait' }, { type: 'prepare' }])
})

test('the event that made it due can also start the wait', () => {
  const r = step(
    { ...initialState(), idle: true, draftEmpty: true },
    { type: 'turnEnded', reason: 'answer', fill: 90 },
  )
  expect(r.state.phase).toBe('DUE')
  expect(r.actions).toEqual([{ type: 'wait' }])
})

test('DUE waits when the moment is not quiet', () => {
  const r = step({ ...dueQuiet(), lastTurnNormal: false }, { type: 'quiet', idle: true, draftEmpty: true })
  expect(r.state.phase).toBe('DUE')
  expect(r.actions).toEqual([])
})

// ---- Rule 4: manual ----

test('manual in WATCH goes to PREPARE when idle and draft empty', () => {
  const r = step({ ...initialState(), idle: true, draftEmpty: true }, { type: 'manual' })
  expect(r.state.phase).toBe('PREPARE')
  expect(r.state.origin).toBe('own')
  expect(r.actions).toEqual([{ type: 'prepare' }])
})

test('manual works after Esc: lastTurnNormal is not required', () => {
  const s = { ...initialState(), idle: true, draftEmpty: true, lastTurnNormal: false }
  const r = step(s, { type: 'manual' })
  expect(r.state.phase).toBe('PREPARE')
  expect(r.actions).toEqual([{ type: 'prepare' }])
})

test('manual in WATCH without a quiet draft goes to DUE, not PREPARE', () => {
  const r = step({ ...initialState(), idle: true, draftEmpty: false }, { type: 'manual' })
  expect(r.state.phase).toBe('DUE')
  expect(r.actions).toEqual([])
})

test('manual in DUE stays DUE when not idle and draft empty', () => {
  const r = step(dueQuiet(), { type: 'manual' })
  expect(r.state.phase).toBe('PREPARE')
  const r2 = step({ ...dueQuiet(), draftEmpty: false }, { type: 'manual' })
  expect(r2.state.phase).toBe('DUE')
  expect(r2.actions).toEqual([])
})

// ---- Rule 5: promptSubmitted during PREPARE ----

test('promptSubmitted cancels our own preparation', () => {
  const r = step({ ...initialState(), phase: 'PREPARE', origin: 'own' }, { type: 'promptSubmitted' })
  expect(r.state.phase).toBe('DUE')
  expect(r.actions).toEqual([{ type: 'cancelPrepare' }])
})

test('promptSubmitted changes nothing when the preparation is foreign', () => {
  const s = { ...initialState(), phase: 'PREPARE' as const, origin: 'foreign' as const }
  const r = step(s, { type: 'promptSubmitted' })
  expect(r.state).toEqual(s)
  expect(r.actions).toEqual([])
})

// ---- Rule 6: prepared ----

test('prepared ok compacts and marks measured', () => {
  const r = step({ ...initialState(), phase: 'PREPARE', origin: 'own' }, { type: 'prepared', ok: true })
  expect(r.state.phase).toBe('COMPACT')
  expect(r.state.measured).toBe(true)
  expect(r.actions).toEqual([{ type: 'compact' }])
})

test('a failed preparation still compacts, unmeasured', () => {
  const r = step({ ...initialState(), phase: 'PREPARE', origin: 'own' }, { type: 'prepared', ok: false })
  expect(r.state.phase).toBe('COMPACT')
  expect(r.state.measured).toBe(false)
  expect(r.actions).toEqual([{ type: 'compact' }])
})

test('a foreign preparation lets the compaction run', () => {
  const r = step({ ...initialState(), phase: 'PREPARE', origin: 'foreign' }, { type: 'prepared', ok: true })
  expect(r.state.phase).toBe('COMPACT')
  expect(r.actions).toEqual([{ type: 'letRun' }])
})

// ---- Rule 7: compacted ok ----

test('compacted ok with a measured cycle quizzes and clears fill', () => {
  const r = step({ ...initialState(), phase: 'COMPACT', fill: 90, measured: true }, { type: 'compacted', ok: true })
  expect(r.state.phase).toBe('QUIZ')
  expect(r.state.fill).toBe(null)
  expect(r.actions).toEqual([{ type: 'quiz' }])
})

test('compacted ok unmeasured records instead of quizzing', () => {
  const r = step({ ...initialState(), phase: 'COMPACT', measured: false }, { type: 'compacted', ok: true })
  expect(r.state.phase).toBe('COOL')
  expect(r.actions).toEqual([{ type: 'record', measured: false }])
})

// ---- Rule 8: compacted not ok ----

test('a failed compaction returns to DUE waiting for a normal turn', () => {
  const r = step(
    { ...initialState(), phase: 'COMPACT', lastTurnNormal: true },
    { type: 'compacted', ok: false },
  )
  expect(r.state.phase).toBe('DUE')
  expect(r.state.lastTurnNormal).toBe(false)
})

// ---- Rule 9: quizGraded ----

test('an ungradeable quiz records unmeasured', () => {
  const r = step({ ...initialState(), phase: 'QUIZ' }, { type: 'quizGraded', ok: false, lost: 0 })
  expect(r.state.phase).toBe('COOL')
  expect(r.actions).toEqual([{ type: 'record', measured: false }])
})

test('a clean quiz records measured', () => {
  const r = step({ ...initialState(), phase: 'QUIZ' }, { type: 'quizGraded', ok: true, lost: 0 })
  expect(r.state.phase).toBe('COOL')
  expect(r.actions).toEqual([{ type: 'record', measured: true }])
})

test('lost probes restore', () => {
  const r = step({ ...initialState(), phase: 'QUIZ' }, { type: 'quizGraded', ok: true, lost: 2 })
  expect(r.state.phase).toBe('RESTORE')
  expect(r.actions).toEqual([{ type: 'restore' }])
})

// ---- Rule 10: restoreAdded and AUDIT ----

test('restoreAdded goes to AUDIT with no action', () => {
  const r = step({ ...initialState(), phase: 'RESTORE' }, { type: 'restoreAdded', ok: true })
  expect(r.state.phase).toBe('AUDIT')
  expect(r.actions).toEqual([])
})

test('the next answered turn in AUDIT triggers the audit action and stays in AUDIT', () => {
  const r = step({ ...initialState(), phase: 'AUDIT' }, { type: 'turnEnded', reason: 'answer', fill: 60 })
  expect(r.state.phase).toBe('AUDIT')
  expect(r.actions).toEqual([{ type: 'audit' }])
})

test('a non-answer turn in AUDIT does not audit', () => {
  const r = step({ ...initialState(), phase: 'AUDIT' }, { type: 'turnEnded', reason: 'aborted', fill: 60 })
  expect(r.state.phase).toBe('AUDIT')
  expect(r.actions).toEqual([])
})

test('audited records measured and goes to COOL', () => {
  const r = step({ ...initialState(), phase: 'AUDIT' }, { type: 'audited' })
  expect(r.state.phase).toBe('COOL')
  expect(r.actions).toEqual([{ type: 'record', measured: true }])
})

// ---- Rule 11: recorded and COOL -> WATCH ----

test('recorded sets the trigger and COOL returns to WATCH below it', () => {
  const s = { ...initialState(), phase: 'COOL' as const, fill: 30 }
  const r = step(s, { type: 'recorded', trigger: 75 })
  expect(r.state.phase).toBe('WATCH')
  expect(r.state.trigger).toBe(75)
})

test('COOL waits for the recorded event before returning to WATCH', () => {
  const s = { ...initialState(), phase: 'COOL' as const, fill: 30 }
  const r = step(s, { type: 'turnEnded', reason: 'answer', fill: 30 })
  expect(r.state.phase).toBe('COOL')
})

test('COOL stays when fill is unknown or not below the trigger', () => {
  const s = { ...initialState(), phase: 'COOL', fill: null, recorded: true }
  expect(step(s, { type: 'turnEnded', reason: 'answer', fill: null }).state.phase).toBe('COOL')
  const s2 = { ...initialState(), phase: 'COOL', fill: 80, recorded: true, trigger: 80 }
  expect(step(s2, { type: 'turnEnded', reason: 'answer', fill: 80 }).state.phase).toBe('COOL')
})

// ---- Rule 12: foreignCompaction ----

test('foreignCompaction in WATCH, DUE and COOL prepares with origin foreign', () => {
  const phases: State['phase'][] = ['WATCH', 'DUE', 'COOL']
  for (const phase of phases) {
    const r = step({ ...initialState(), phase }, { type: 'foreignCompaction' })
    expect(r.state.phase).toBe('PREPARE')
    expect(r.state.origin).toBe('foreign')
    expect(r.actions).toEqual([{ type: 'prepare' }])
  }
})

test('foreignCompaction during PREPARE only takes over, no action', () => {
  const r = step({ ...initialState(), phase: 'PREPARE', origin: 'own' }, { type: 'foreignCompaction' })
  expect(r.state.phase).toBe('PREPARE')
  expect(r.state.origin).toBe('foreign')
  expect(r.actions).toEqual([])
})

test('F1: foreignCompaction in QUIZ closes unmeasured and prepares a new cycle', () => {
  const r = step({ ...initialState(), phase: 'QUIZ' }, { type: 'foreignCompaction' })
  expect(r.state.phase).toBe('PREPARE')
  expect(r.state.origin).toBe('foreign')
  expect(r.actions).toEqual([{ type: 'record', measured: false }, { type: 'prepare' }])
})

test('F1: foreignCompaction in RESTORE and AUDIT keeps the graded score', () => {
  const phases: State['phase'][] = ['RESTORE', 'AUDIT']
  for (const phase of phases) {
    const r = step({ ...initialState(), phase }, { type: 'foreignCompaction' })
    expect(r.state.phase).toBe('PREPARE')
    expect(r.state.origin).toBe('foreign')
    expect(r.actions).toEqual([{ type: 'record', measured: true }, { type: 'prepare' }])
  }
})

test('recorded sets the trigger in any phase but only counts in COOL', () => {
  const r = step(initialState(80), { type: 'recorded', trigger: 70 })
  expect(r.state.trigger).toBe(70)
  expect(r.state.phase).toBe('WATCH')
  const s = { ...initialState(70), phase: 'COOL' as const, fill: 30 }
  const r2 = step(s, { type: 'turnEnded', reason: 'answer', fill: 30 })
  expect(r2.state.phase).toBe('COOL')
  const r3 = step(r2.state, { type: 'recorded', trigger: 70 })
  expect(r3.state.phase).toBe('WATCH')
})

test('F2: a failed restore note closes the cycle measured', () => {
  const r = step({ ...initialState(), phase: 'RESTORE' }, { type: 'restoreAdded', ok: false })
  expect(r.state.phase).toBe('COOL')
  expect(r.actions).toEqual([{ type: 'record', measured: true }])
})

test('F3: audit is emitted at most once per AUDIT stay', () => {
  let r = step({ ...initialState(), phase: 'AUDIT' }, { type: 'turnEnded', reason: 'answer', fill: 60 })
  expect(r.actions).toEqual([{ type: 'audit' }])
  r = step(r.state, { type: 'turnEnded', reason: 'answer', fill: 55 })
  expect(r.actions).toEqual([])
  r = step(r.state, { type: 'audited' })
  expect(r.state.phase).toBe('COOL')
  const r2 = step({ ...initialState(), phase: 'AUDIT', auditSent: true }, { type: 'turnEnded', reason: 'answer', fill: 50 })
  expect(r2.actions).toEqual([])
})

test('F4: Esc cancels our own preparation, not a foreign one', () => {
  const r = step({ ...initialState(), phase: 'PREPARE', origin: 'own' }, { type: 'stopped' })
  expect(r.state.phase).toBe('DUE')
  expect(r.actions).toEqual([{ type: 'cancelPrepare' }])
  const s = { ...initialState(), phase: 'PREPARE' as const, origin: 'foreign' as const }
  const r2 = step(s, { type: 'stopped' })
  expect(r2.state.phase).toBe('PREPARE')
  expect(r2.state.origin).toBe('foreign')
  expect(r2.actions).toEqual([])
})

test('a draft during our own preparation cancels it, and a late prepared cannot compact', () => {
  let r = step({ ...initialState(), phase: 'PREPARE', origin: 'own' }, { type: 'quiet', idle: true, draftEmpty: false })
  expect(r.state.phase).toBe('DUE')
  expect(r.actions).toEqual([{ type: 'cancelPrepare' }])
  r = step(r.state, { type: 'prepared', ok: true })
  expect(r.state.phase).toBe('DUE')
  expect(r.actions).toEqual([])
  const r2 = step({ ...initialState(), phase: 'PREPARE', origin: 'own' }, { type: 'quiet', idle: false, draftEmpty: true })
  expect(r2.state.phase).toBe('DUE')
  expect(r2.actions).toEqual([{ type: 'cancelPrepare' }])
  const r3 = step({ ...initialState(), phase: 'PREPARE', origin: 'foreign' }, { type: 'quiet', idle: true, draftEmpty: false })
  expect(r3.state.phase).toBe('PREPARE')
  expect(r3.actions).toEqual([])
})

test('DUE with a known fill below the trigger returns to WATCH; manual stays', () => {
  const r = step({ ...initialState(), phase: 'DUE', fill: 30 }, { type: 'turnEnded', reason: 'answer', fill: 30 })
  expect(r.state.phase).toBe('WATCH')
  expect(r.actions).toEqual([])
  const m = step({ ...initialState(), idle: true, draftEmpty: false }, { type: 'manual' })
  expect(m.state.phase).toBe('DUE')
  const r2 = step(m.state, { type: 'turnEnded', reason: 'answer', fill: 10 })
  expect(r2.state.phase).toBe('DUE')
  const r3 = step(r2.state, { type: 'quiet', idle: true, draftEmpty: true })
  expect(r3.state.phase).toBe('PREPARE')
})

test('manual in COOL works once recorded, and is ignored before', () => {
  const before = step({ ...initialState(), phase: 'COOL', fill: 30, idle: true, draftEmpty: true }, { type: 'manual' })
  expect(before.state.phase).toBe('COOL')
  expect(before.actions).toEqual([])
  const after = step({ ...initialState(), phase: 'COOL', fill: 30, recorded: true, idle: true, draftEmpty: true }, { type: 'manual' })
  expect(after.state.phase).toBe('PREPARE')
  expect(after.actions).toEqual([{ type: 'prepare' }])
  const dirty = step({ ...initialState(), phase: 'COOL', fill: 30, recorded: true, idle: true, draftEmpty: false }, { type: 'manual' })
  expect(dirty.state.phase).toBe('DUE')
  expect(dirty.actions).toEqual([])
})

test('foreignCompaction in COMPACT changes nothing', () => {
  const s = { ...initialState(), phase: 'COMPACT' as const }
  const r = step(s, { type: 'foreignCompaction' })
  expect(r.state).toEqual(s)
  expect(r.actions).toEqual([])
})

// ---- Meaningless events change nothing ----

test('an event that means nothing in the phase returns the same state', () => {
  const s = { ...initialState(), phase: 'PREPARE' as const, origin: 'own' as const, spent: true }
  const r = step(s, { type: 'compacted', ok: true })
  expect(r.state).toEqual(s)
  expect(r.actions).toEqual([])
})

// ---- Full cycles ----

test('a full own cycle from WATCH to WATCH', () => {
  let s = initialState(80)
  let r = step(s, { type: 'turnEnded', reason: 'answer', fill: 85 })
  expect(r.state.phase).toBe('DUE')
  r = step(r.state, { type: 'quiet', idle: true, draftEmpty: true })
  expect(r.actions).toEqual([{ type: 'wait' }])
  r = step(r.state, { type: 'waited' })
  expect(r.state.phase).toBe('PREPARE')
  r = step(r.state, { type: 'prepared', ok: true })
  expect(r.actions).toEqual([{ type: 'compact' }])
  r = step(r.state, { type: 'compacted', ok: true })
  expect(r.state.phase).toBe('QUIZ')
  r = step(r.state, { type: 'quizGraded', ok: true, lost: 1 })
  expect(r.state.phase).toBe('RESTORE')
  r = step(r.state, { type: 'restoreAdded', ok: true })
  expect(r.state.phase).toBe('AUDIT')
  r = step(r.state, { type: 'turnEnded', reason: 'answer', fill: 40 })
  expect(r.actions).toEqual([{ type: 'audit' }])
  r = step(r.state, { type: 'audited' })
  expect(r.state.phase).toBe('COOL')
  r = step(r.state, { type: 'recorded', trigger: 75 })
  expect(r.state.phase).toBe('WATCH')
  expect(r.state.trigger).toBe(75)
})

test('a full foreign cycle ends measured and never waits without an action', () => {
  let s = initialState(80)
  let r = step(s, { type: 'foreignCompaction' })
  expect(r.state.phase).toBe('PREPARE')
  r = step(r.state, { type: 'prepared', ok: true })
  expect(r.actions).toEqual([{ type: 'letRun' }])
  r = step(r.state, { type: 'compacted', ok: true })
  expect(r.state.phase).toBe('QUIZ')
  r = step(r.state, { type: 'quizGraded', ok: true, lost: 0 })
  expect(r.state.phase).toBe('COOL')
  expect(r.actions).toEqual([{ type: 'record', measured: true }])
  r = step(r.state, { type: 'recorded', trigger: 80 })
  // Fill is null until the next turn reports it, so WATCH waits for that.
  expect(r.state.phase).toBe('COOL')
  r = step(r.state, { type: 'turnEnded', reason: 'answer', fill: 30 })
  expect(r.state.phase).toBe('WATCH')
})

// ---- Purity ----

test('step never changes its input', () => {
  const s = dueQuiet()
  const before = JSON.parse(JSON.stringify(s))
  step(s, { type: 'quiet', idle: true, draftEmpty: true })
  step(s, { type: 'turnEnded', reason: 'answer', fill: 99 })
  step(s, { type: 'manual' })
  expect(s).toEqual(before)
})

test('manual while already in DUE also survives a fill below the trigger', () => {
  const m = step({ ...dueQuiet(), draftEmpty: false }, { type: 'manual' })
  expect(m.state.phase).toBe('DUE')
  expect(step(m.state, { type: 'turnEnded', reason: 'answer', fill: 10 }).state.phase).toBe('DUE')
})

test('leaving DUE ends the manual exemption', () => {
  let s = step({ ...dueQuiet(), draftEmpty: false }, { type: 'manual' }).state
  s = step(s, { type: 'foreignCompaction' }).state
  s = step(s, { type: 'prepared', ok: true }).state
  s = step(s, { type: 'compacted', ok: false }).state
  expect(s.phase).toBe('DUE')
  expect(step(s, { type: 'turnEnded', reason: 'answer', fill: 10 }).state.phase).toBe('WATCH')
})

// ---- The quiet wait before an automatic start ----

function waiting(): State {
  return step(dueQuiet(), { type: 'quiet', idle: true, draftEmpty: true }).state
}
const ENDS_THE_WAIT: [string, Event][] = [
  ['a draft', { type: 'quiet', idle: true, draftEmpty: false }],
  ['Esc', { type: 'stopped' }],
  ['a new prompt', { type: 'promptSubmitted' }],
  ['work in the session', { type: 'quiet', idle: false, draftEmpty: true }],
]
for (const [name, event] of ENDS_THE_WAIT) {
  test('the wait ends with ' + name + ', and a wait that ends late starts nothing', () => {
    const r = step(waiting(), event)
    expect(r.state.phase).toBe('DUE')
    expect(r.actions).toEqual([{ type: 'cancelWait' }])
    const late = step(r.state, { type: 'waited' })
    expect(late.state.phase).toBe('DUE')
    expect(late.actions).toEqual([])
  })
}

test('after a draft or Esc, only another reply starts a new wait', () => {
  const draft = step(waiting(), { type: 'quiet', idle: true, draftEmpty: false }).state
  const empty = step(draft, { type: 'quiet', idle: true, draftEmpty: true })
  expect(empty.actions).toEqual([])
  expect(step(empty.state, { type: 'turnEnded', reason: 'answer', fill: 85 }).actions).toEqual([{ type: 'wait' }])
  const esc = step(waiting(), { type: 'stopped' }).state
  expect(step(esc, { type: 'quiet', idle: true, draftEmpty: true }).actions).toEqual([])
  expect(step(esc, { type: 'turnEnded', reason: 'answer', fill: 85 }).actions).toEqual([{ type: 'wait' }])
})

test('asking during the wait starts at once', () => {
  const r = step(waiting(), { type: 'manual' })
  expect(r.state.phase).toBe('PREPARE')
  expect(r.actions).toEqual([{ type: 'cancelWait' }, { type: 'prepare' }])
})

test('a compaction that is not ours ends the wait and is prepared', () => {
  const r = step(waiting(), { type: 'foreignCompaction' })
  expect(r.state.origin).toBe('foreign')
  expect(r.actions).toEqual([{ type: 'cancelWait' }, { type: 'prepare' }])
})

test('switched off: nothing starts by itself, a wait ends, and asking still works', () => {
  const off = step(waiting(), { type: 'auto', on: false })
  expect(off.state.phase).toBe('WATCH')
  expect(off.actions).toEqual([{ type: 'cancelWait' }])
  const turn = step(off.state, { type: 'turnEnded', reason: 'answer', fill: 95 })
  expect(turn.state.phase).toBe('WATCH')
  expect(turn.actions).toEqual([])
  expect(step(turn.state, { type: 'manual' }).actions).toEqual([{ type: 'prepare' }])
  expect(step(turn.state, { type: 'auto', on: true }).actions).toEqual([{ type: 'wait' }])
})

test('a prompt in the wait: a quiet reading taken just before it cannot bring the wait back', () => {
  const s = step(waiting(), { type: 'promptSubmitted' }).state
  const stale = step(s, { type: 'quiet', idle: true, draftEmpty: true })
  expect(stale.state.phase).toBe('DUE')
  expect(stale.actions).toEqual([])
})

test('a cancelled preparation of our own does not start again until another reply', () => {
  const prep = step(waiting(), { type: 'waited' }).state
  const draft = step(prep, { type: 'quiet', idle: true, draftEmpty: false })
  expect(draft.actions).toEqual([{ type: 'cancelPrepare' }])
  const empty = step(draft.state, { type: 'quiet', idle: true, draftEmpty: true })
  expect(empty.actions).toEqual([])
  expect(step(empty.state, { type: 'turnEnded', reason: 'answer', fill: 85 }).actions).toEqual([{ type: 'wait' }])
})

/** A finished cycle in a quiet session, before the first reply after it. */
function finished(): State {
  let s = step(waiting(), { type: 'waited' }).state
  s = step(s, { type: 'prepared', ok: true }).state
  s = step(s, { type: 'compacted', ok: true }).state
  s = step(s, { type: 'quizGraded', ok: true, lost: 0 }).state
  return step(s, { type: 'recorded', trigger: 80 }).state
}
const reply = (s: State, fill: number) => step(s, { type: 'turnEnded', reason: 'answer', fill })

test('a context that stays large after a compaction is not compacted after every reply', () => {
  let s = finished()
  for (const fill of [84, 85, 88, 93]) {
    const r = reply(s, fill)
    expect(r.state.phase).toBe('COOL')
    expect(r.actions).toEqual([])
    s = r.state
  }
  // Ten points above the lowest reading, it is worth another go.
  expect(reply(s, 94).actions).toEqual([{ type: 'wait' }])
})

test('the usual case: small after a compaction, and the next time at the trigger', () => {
  const small = reply(finished(), 20)
  expect(small.state.phase).toBe('WATCH')
  expect(reply(small.state, 79).actions).toEqual([])
  expect(reply(small.state, 80).actions).toEqual([{ type: 'wait' }])
})

test('the lowest reading counts from the last compaction, not from the start of the session', () => {
  // This session began at 5 percent. After its compaction it only gets down to 84.
  const early = step({ ...waiting(), low: 5 } as State, { type: 'waited' }).state
  let s = step(early, { type: 'prepared', ok: true }).state
  s = step(s, { type: 'compacted', ok: true }).state
  s = step(s, { type: 'quizGraded', ok: true, lost: 0 }).state
  s = step(s, { type: 'recorded', trigger: 80 }).state
  const r = reply(s, 84)
  expect(r.state.phase).toBe('COOL')
  expect(r.actions).toEqual([])
})
