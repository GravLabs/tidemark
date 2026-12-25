import { expect, test } from 'claude-code/testing'

import { initialState, step } from '../src/machine'
import { ActionType, EventType, Origin, Phase, TurnEnd, type Event, type State } from '../src/types'

/** A state that is due and quiet, one event away from PREPARE. */
function dueQuiet(): State {
  return {
    ...initialState(),
    phase: Phase.Due,
    fill: 85,
    lastTurnNormal: true,
    idle: true,
    draftEmpty: true,
  }
}

// ---- Rule 1: updates happen in every phase ----

test('turnEnded updates fill and sets lastTurnNormal only for answer', () => {
  const s = initialState()
  const r = step(s, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 42 })
  expect(r.state.fill).toBe(42)
  expect(r.state.lastTurnNormal).toBe(true)
  const r2 = step(r.state, { type: EventType.TurnEnded, reason: TurnEnd.Error, fill: 50 })
  expect(r2.state.fill).toBe(50)
  expect(r2.state.lastTurnNormal).toBe(false)
})

test('stopped sets lastTurnNormal false', () => {
  const s = { ...dueQuiet() }
  const r = step(s, { type: EventType.Stopped })
  expect(r.state.lastTurnNormal).toBe(false)
})

test('quiet updates idle and draftEmpty', () => {
  const r = step(initialState(), { type: EventType.Quiet, idle: true, draftEmpty: false })
  expect(r.state.idle).toBe(true)
  expect(r.state.draftEmpty).toBe(false)
})

test('rule 1 updates happen in every phase, not just WATCH', () => {
  const s = { ...initialState(), phase: Phase.Prepare as const, origin: Origin.Own as const }
  const r = step(s, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 91 })
  expect(r.state.fill).toBe(91)
  expect(r.state.lastTurnNormal).toBe(true)
  expect(r.state.phase).toBe(Phase.Prepare)
})

// ---- Rule 2: WATCH -> DUE at the trigger ----

test('WATCH goes to DUE when fill reaches the trigger', () => {
  const r = step(initialState(80), { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 80 })
  expect(r.state.phase).toBe(Phase.Due)
  expect(r.actions).toEqual([])
})

test('WATCH stays when fill is unknown or below the trigger', () => {
  expect(step(initialState(80), { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: null }).state.phase).toBe(Phase.Watch)
  expect(step(initialState(80), { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 79 }).state.phase).toBe(Phase.Watch)
})

// ---- Rule 3: DUE -> PREPARE at a quiet moment ----

test('DUE waits through a quiet moment before it prepares', () => {
  const w = step(dueQuiet(), { type: EventType.Quiet, idle: true, draftEmpty: true })
  expect(w.state.phase).toBe(Phase.Due)
  expect(w.actions).toEqual([{ type: ActionType.Wait }])
  // Still quiet: the wait runs on, and is not started twice.
  expect(step(w.state, { type: EventType.Quiet, idle: true, draftEmpty: true }).actions).toEqual([])
  const r = step(w.state, { type: EventType.Waited })
  expect(r.state.phase).toBe(Phase.Prepare)
  expect(r.state.origin).toBe(Origin.Own)
  expect(r.actions).toEqual([{ type: ActionType.CancelWait }, { type: ActionType.Prepare }])
})

test('the event that made it due can also start the wait', () => {
  const r = step(
    { ...initialState(), idle: true, draftEmpty: true },
    { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 90 },
  )
  expect(r.state.phase).toBe(Phase.Due)
  expect(r.actions).toEqual([{ type: ActionType.Wait }])
})

test('DUE waits when the moment is not quiet', () => {
  const r = step({ ...dueQuiet(), lastTurnNormal: false }, { type: EventType.Quiet, idle: true, draftEmpty: true })
  expect(r.state.phase).toBe(Phase.Due)
  expect(r.actions).toEqual([])
})

// ---- Rule 4: manual ----

test('manual in WATCH goes to PREPARE when idle and draft empty', () => {
  const r = step({ ...initialState(), idle: true, draftEmpty: true }, { type: EventType.Manual })
  expect(r.state.phase).toBe(Phase.Prepare)
  expect(r.state.origin).toBe(Origin.Own)
  expect(r.actions).toEqual([{ type: ActionType.Prepare }])
})

test('manual works after Esc: lastTurnNormal is not required', () => {
  const s = { ...initialState(), idle: true, draftEmpty: true, lastTurnNormal: false }
  const r = step(s, { type: EventType.Manual })
  expect(r.state.phase).toBe(Phase.Prepare)
  expect(r.actions).toEqual([{ type: ActionType.Prepare }])
})

test('manual in WATCH without a quiet draft goes to DUE, not PREPARE', () => {
  const r = step({ ...initialState(), idle: true, draftEmpty: false }, { type: EventType.Manual })
  expect(r.state.phase).toBe(Phase.Due)
  expect(r.actions).toEqual([])
})

test('manual in DUE stays DUE when not idle and draft empty', () => {
  const r = step(dueQuiet(), { type: EventType.Manual })
  expect(r.state.phase).toBe(Phase.Prepare)
  const r2 = step({ ...dueQuiet(), draftEmpty: false }, { type: EventType.Manual })
  expect(r2.state.phase).toBe(Phase.Due)
  expect(r2.actions).toEqual([])
})

// ---- Rule 5: promptSubmitted during PREPARE ----

test('promptSubmitted cancels our own preparation', () => {
  const r = step({ ...initialState(), phase: Phase.Prepare, origin: Origin.Own }, { type: EventType.PromptSubmitted })
  expect(r.state.phase).toBe(Phase.Due)
  expect(r.actions).toEqual([{ type: ActionType.CancelPrepare }])
})

test('promptSubmitted changes nothing when the preparation is foreign', () => {
  const s = { ...initialState(), phase: Phase.Prepare as const, origin: Origin.Foreign as const }
  const r = step(s, { type: EventType.PromptSubmitted })
  expect(r.state).toEqual(s)
  expect(r.actions).toEqual([])
})

// ---- Rule 6: prepared ----

test('prepared ok compacts and marks measured', () => {
  const r = step({ ...initialState(), phase: Phase.Prepare, origin: Origin.Own }, { type: EventType.Prepared, ok: true })
  expect(r.state.phase).toBe(Phase.Compact)
  expect(r.state.measured).toBe(true)
  expect(r.actions).toEqual([{ type: ActionType.Compact }])
})

test('a failed preparation still compacts, unmeasured', () => {
  const r = step({ ...initialState(), phase: Phase.Prepare, origin: Origin.Own }, { type: EventType.Prepared, ok: false })
  expect(r.state.phase).toBe(Phase.Compact)
  expect(r.state.measured).toBe(false)
  expect(r.actions).toEqual([{ type: ActionType.Compact }])
})

test('a foreign preparation lets the compaction run', () => {
  const r = step({ ...initialState(), phase: Phase.Prepare, origin: Origin.Foreign }, { type: EventType.Prepared, ok: true })
  expect(r.state.phase).toBe(Phase.Compact)
  expect(r.actions).toEqual([{ type: ActionType.LetRun }])
})

// ---- Rule 7: compacted ok ----

test('compacted ok with a measured cycle quizzes and clears fill', () => {
  const r = step({ ...initialState(), phase: Phase.Compact, fill: 90, measured: true }, { type: EventType.Compacted, ok: true })
  expect(r.state.phase).toBe(Phase.Quiz)
  expect(r.state.fill).toBe(null)
  expect(r.actions).toEqual([{ type: ActionType.Quiz }])
})

test('compacted ok unmeasured records instead of quizzing', () => {
  const r = step({ ...initialState(), phase: Phase.Compact, measured: false }, { type: EventType.Compacted, ok: true })
  expect(r.state.phase).toBe(Phase.Cool)
  expect(r.actions).toEqual([{ type: ActionType.Record, measured: false }])
})

// ---- Rule 8: compacted not ok ----

test('a failed compaction returns to DUE waiting for a normal turn', () => {
  const r = step(
    { ...initialState(), phase: Phase.Compact, lastTurnNormal: true },
    { type: EventType.Compacted, ok: false },
  )
  expect(r.state.phase).toBe(Phase.Due)
  expect(r.state.lastTurnNormal).toBe(false)
})

// ---- Rule 9: quizGraded ----

test('an ungradeable quiz records unmeasured', () => {
  const r = step({ ...initialState(), phase: Phase.Quiz }, { type: EventType.QuizGraded, ok: false, lost: 0 })
  expect(r.state.phase).toBe(Phase.Cool)
  expect(r.actions).toEqual([{ type: ActionType.Record, measured: false }])
})

test('a clean quiz records measured', () => {
  const r = step({ ...initialState(), phase: Phase.Quiz }, { type: EventType.QuizGraded, ok: true, lost: 0 })
  expect(r.state.phase).toBe(Phase.Cool)
  expect(r.actions).toEqual([{ type: ActionType.Record, measured: true }])
})

test('lost probes restore', () => {
  const r = step({ ...initialState(), phase: Phase.Quiz }, { type: EventType.QuizGraded, ok: true, lost: 2 })
  expect(r.state.phase).toBe(Phase.Restore)
  expect(r.actions).toEqual([{ type: ActionType.Restore }])
})

// ---- Rule 10: restoreAdded and AUDIT ----

test('restoreAdded goes to AUDIT with no action', () => {
  const r = step({ ...initialState(), phase: Phase.Restore }, { type: EventType.RestoreAdded, ok: true })
  expect(r.state.phase).toBe(Phase.Audit)
  expect(r.actions).toEqual([])
})

test('the next answered turn in AUDIT triggers the audit action and stays in AUDIT', () => {
  const r = step({ ...initialState(), phase: Phase.Audit }, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 60 })
  expect(r.state.phase).toBe(Phase.Audit)
  expect(r.actions).toEqual([{ type: ActionType.Audit }])
})

test('a non-answer turn in AUDIT does not audit', () => {
  const r = step({ ...initialState(), phase: Phase.Audit }, { type: EventType.TurnEnded, reason: TurnEnd.Aborted, fill: 60 })
  expect(r.state.phase).toBe(Phase.Audit)
  expect(r.actions).toEqual([])
})

test('audited records measured and goes to COOL', () => {
  const r = step({ ...initialState(), phase: Phase.Audit }, { type: EventType.Audited })
  expect(r.state.phase).toBe(Phase.Cool)
  expect(r.actions).toEqual([{ type: ActionType.Record, measured: true }])
})

// ---- Rule 11: recorded and COOL -> WATCH ----

test('recorded sets the trigger and COOL returns to WATCH below it', () => {
  const s = { ...initialState(), phase: Phase.Cool as const, fill: 30 }
  const r = step(s, { type: EventType.Recorded, trigger: 75 })
  expect(r.state.phase).toBe(Phase.Watch)
  expect(r.state.trigger).toBe(75)
})

test('COOL waits for the recorded event before returning to WATCH', () => {
  const s = { ...initialState(), phase: Phase.Cool as const, fill: 30 }
  const r = step(s, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 30 })
  expect(r.state.phase).toBe(Phase.Cool)
})

test('COOL stays when fill is unknown or not below the trigger', () => {
  const s = { ...initialState(), phase: Phase.Cool, fill: null, recorded: true }
  expect(step(s, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: null }).state.phase).toBe(Phase.Cool)
  const s2 = { ...initialState(), phase: Phase.Cool, fill: 80, recorded: true, trigger: 80 }
  expect(step(s2, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 80 }).state.phase).toBe(Phase.Cool)
})

// ---- Rule 12: foreignCompaction ----

test('foreignCompaction in WATCH, DUE and COOL prepares with origin foreign', () => {
  const phases: State['phase'][] = [Phase.Watch, Phase.Due, Phase.Cool]
  for (const phase of phases) {
    const r = step({ ...initialState(), phase }, { type: EventType.ForeignCompaction })
    expect(r.state.phase).toBe(Phase.Prepare)
    expect(r.state.origin).toBe(Origin.Foreign)
    expect(r.actions).toEqual([{ type: ActionType.Prepare }])
  }
})

test('foreignCompaction during PREPARE only takes over, no action', () => {
  const r = step({ ...initialState(), phase: Phase.Prepare, origin: Origin.Own }, { type: EventType.ForeignCompaction })
  expect(r.state.phase).toBe(Phase.Prepare)
  expect(r.state.origin).toBe(Origin.Foreign)
  expect(r.actions).toEqual([])
})

test('F1: foreignCompaction in QUIZ closes unmeasured and prepares a new cycle', () => {
  const r = step({ ...initialState(), phase: Phase.Quiz }, { type: EventType.ForeignCompaction })
  expect(r.state.phase).toBe(Phase.Prepare)
  expect(r.state.origin).toBe(Origin.Foreign)
  expect(r.actions).toEqual([{ type: ActionType.Record, measured: false }, { type: ActionType.Prepare }])
})

test('F1: foreignCompaction in RESTORE and AUDIT keeps the graded score', () => {
  const phases: State['phase'][] = [Phase.Restore, Phase.Audit]
  for (const phase of phases) {
    const r = step({ ...initialState(), phase }, { type: EventType.ForeignCompaction })
    expect(r.state.phase).toBe(Phase.Prepare)
    expect(r.state.origin).toBe(Origin.Foreign)
    expect(r.actions).toEqual([{ type: ActionType.Record, measured: true }, { type: ActionType.Prepare }])
  }
})

test('recorded sets the trigger in any phase but only counts in COOL', () => {
  const r = step(initialState(80), { type: EventType.Recorded, trigger: 70 })
  expect(r.state.trigger).toBe(70)
  expect(r.state.phase).toBe(Phase.Watch)
  const s = { ...initialState(70), phase: Phase.Cool as const, fill: 30 }
  const r2 = step(s, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 30 })
  expect(r2.state.phase).toBe(Phase.Cool)
  const r3 = step(r2.state, { type: EventType.Recorded, trigger: 70 })
  expect(r3.state.phase).toBe(Phase.Watch)
})

test('F2: a failed restore note closes the cycle measured', () => {
  const r = step({ ...initialState(), phase: Phase.Restore }, { type: EventType.RestoreAdded, ok: false })
  expect(r.state.phase).toBe(Phase.Cool)
  expect(r.actions).toEqual([{ type: ActionType.Record, measured: true }])
})

test('F3: audit is emitted at most once per AUDIT stay', () => {
  let r = step({ ...initialState(), phase: Phase.Audit }, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 60 })
  expect(r.actions).toEqual([{ type: ActionType.Audit }])
  r = step(r.state, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 55 })
  expect(r.actions).toEqual([])
  r = step(r.state, { type: EventType.Audited })
  expect(r.state.phase).toBe(Phase.Cool)
  const r2 = step({ ...initialState(), phase: Phase.Audit, auditSent: true }, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 50 })
  expect(r2.actions).toEqual([])
})

test('F4: Esc cancels our own preparation, not a foreign one', () => {
  const r = step({ ...initialState(), phase: Phase.Prepare, origin: Origin.Own }, { type: EventType.Stopped })
  expect(r.state.phase).toBe(Phase.Due)
  expect(r.actions).toEqual([{ type: ActionType.CancelPrepare }])
  const s = { ...initialState(), phase: Phase.Prepare as const, origin: Origin.Foreign as const }
  const r2 = step(s, { type: EventType.Stopped })
  expect(r2.state.phase).toBe(Phase.Prepare)
  expect(r2.state.origin).toBe(Origin.Foreign)
  expect(r2.actions).toEqual([])
})

test('a draft during our own preparation cancels it, and a late prepared cannot compact', () => {
  let r = step({ ...initialState(), phase: Phase.Prepare, origin: Origin.Own }, { type: EventType.Quiet, idle: true, draftEmpty: false })
  expect(r.state.phase).toBe(Phase.Due)
  expect(r.actions).toEqual([{ type: ActionType.CancelPrepare }])
  r = step(r.state, { type: EventType.Prepared, ok: true })
  expect(r.state.phase).toBe(Phase.Due)
  expect(r.actions).toEqual([])
  const r2 = step({ ...initialState(), phase: Phase.Prepare, origin: Origin.Own }, { type: EventType.Quiet, idle: false, draftEmpty: true })
  expect(r2.state.phase).toBe(Phase.Due)
  expect(r2.actions).toEqual([{ type: ActionType.CancelPrepare }])
  const r3 = step({ ...initialState(), phase: Phase.Prepare, origin: Origin.Foreign }, { type: EventType.Quiet, idle: true, draftEmpty: false })
  expect(r3.state.phase).toBe(Phase.Prepare)
  expect(r3.actions).toEqual([])
})

test('DUE with a known fill below the trigger returns to WATCH; manual stays', () => {
  const r = step({ ...initialState(), phase: Phase.Due, fill: 30 }, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 30 })
  expect(r.state.phase).toBe(Phase.Watch)
  expect(r.actions).toEqual([])
  const m = step({ ...initialState(), idle: true, draftEmpty: false }, { type: EventType.Manual })
  expect(m.state.phase).toBe(Phase.Due)
  const r2 = step(m.state, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 10 })
  expect(r2.state.phase).toBe(Phase.Due)
  const r3 = step(r2.state, { type: EventType.Quiet, idle: true, draftEmpty: true })
  expect(r3.state.phase).toBe(Phase.Prepare)
})

test('manual in COOL works once recorded, and is ignored before', () => {
  const before = step({ ...initialState(), phase: Phase.Cool, fill: 30, idle: true, draftEmpty: true }, { type: EventType.Manual })
  expect(before.state.phase).toBe(Phase.Cool)
  expect(before.actions).toEqual([])
  const after = step({ ...initialState(), phase: Phase.Cool, fill: 30, recorded: true, idle: true, draftEmpty: true }, { type: EventType.Manual })
  expect(after.state.phase).toBe(Phase.Prepare)
  expect(after.actions).toEqual([{ type: ActionType.Prepare }])
  const dirty = step({ ...initialState(), phase: Phase.Cool, fill: 30, recorded: true, idle: true, draftEmpty: false }, { type: EventType.Manual })
  expect(dirty.state.phase).toBe(Phase.Due)
  expect(dirty.actions).toEqual([])
})

test('foreignCompaction in COMPACT changes nothing', () => {
  const s = { ...initialState(), phase: Phase.Compact as const }
  const r = step(s, { type: EventType.ForeignCompaction })
  expect(r.state).toEqual(s)
  expect(r.actions).toEqual([])
})

// ---- Meaningless events change nothing ----

test('an event that means nothing in the phase returns the same state', () => {
  const s = { ...initialState(), phase: Phase.Prepare as const, origin: Origin.Own as const, spent: true }
  const r = step(s, { type: EventType.Compacted, ok: true })
  expect(r.state).toEqual(s)
  expect(r.actions).toEqual([])
})

// ---- Full cycles ----

test('a full own cycle from WATCH to WATCH', () => {
  let s = initialState(80)
  let r = step(s, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 85 })
  expect(r.state.phase).toBe(Phase.Due)
  r = step(r.state, { type: EventType.Quiet, idle: true, draftEmpty: true })
  expect(r.actions).toEqual([{ type: ActionType.Wait }])
  r = step(r.state, { type: EventType.Waited })
  expect(r.state.phase).toBe(Phase.Prepare)
  r = step(r.state, { type: EventType.Prepared, ok: true })
  expect(r.actions).toEqual([{ type: ActionType.Compact }])
  r = step(r.state, { type: EventType.Compacted, ok: true })
  expect(r.state.phase).toBe(Phase.Quiz)
  r = step(r.state, { type: EventType.QuizGraded, ok: true, lost: 1 })
  expect(r.state.phase).toBe(Phase.Restore)
  r = step(r.state, { type: EventType.RestoreAdded, ok: true })
  expect(r.state.phase).toBe(Phase.Audit)
  r = step(r.state, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 40 })
  expect(r.actions).toEqual([{ type: ActionType.Audit }])
  r = step(r.state, { type: EventType.Audited })
  expect(r.state.phase).toBe(Phase.Cool)
  r = step(r.state, { type: EventType.Recorded, trigger: 75 })
  expect(r.state.phase).toBe(Phase.Watch)
  expect(r.state.trigger).toBe(75)
})

test('a full foreign cycle ends measured and never waits without an action', () => {
  let s = initialState(80)
  let r = step(s, { type: EventType.ForeignCompaction })
  expect(r.state.phase).toBe(Phase.Prepare)
  r = step(r.state, { type: EventType.Prepared, ok: true })
  expect(r.actions).toEqual([{ type: ActionType.LetRun }])
  r = step(r.state, { type: EventType.Compacted, ok: true })
  expect(r.state.phase).toBe(Phase.Quiz)
  r = step(r.state, { type: EventType.QuizGraded, ok: true, lost: 0 })
  expect(r.state.phase).toBe(Phase.Cool)
  expect(r.actions).toEqual([{ type: ActionType.Record, measured: true }])
  r = step(r.state, { type: EventType.Recorded, trigger: 80 })
  // Fill is null until the next turn reports it, so WATCH waits for that.
  expect(r.state.phase).toBe(Phase.Cool)
  r = step(r.state, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 30 })
  expect(r.state.phase).toBe(Phase.Watch)
})

// ---- Purity ----

test('step never changes its input', () => {
  const s = dueQuiet()
  const before = JSON.parse(JSON.stringify(s))
  step(s, { type: EventType.Quiet, idle: true, draftEmpty: true })
  step(s, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 99 })
  step(s, { type: EventType.Manual })
  expect(s).toEqual(before)
})

test('manual while already in DUE also survives a fill below the trigger', () => {
  const m = step({ ...dueQuiet(), draftEmpty: false }, { type: EventType.Manual })
  expect(m.state.phase).toBe(Phase.Due)
  expect(step(m.state, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 10 }).state.phase).toBe(Phase.Due)
})

test('leaving DUE ends the manual exemption', () => {
  let s = step({ ...dueQuiet(), draftEmpty: false }, { type: EventType.Manual }).state
  s = step(s, { type: EventType.ForeignCompaction }).state
  s = step(s, { type: EventType.Prepared, ok: true }).state
  s = step(s, { type: EventType.Compacted, ok: false }).state
  expect(s.phase).toBe(Phase.Due)
  expect(step(s, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 10 }).state.phase).toBe(Phase.Watch)
})

// ---- The quiet wait before an automatic start ----

function waiting(): State {
  return step(dueQuiet(), { type: EventType.Quiet, idle: true, draftEmpty: true }).state
}
const ENDS_THE_WAIT: [string, Event][] = [
  ['a draft', { type: EventType.Quiet, idle: true, draftEmpty: false }],
  ['Esc', { type: EventType.Stopped }],
  ['a new prompt', { type: EventType.PromptSubmitted }],
  ['work in the session', { type: EventType.Quiet, idle: false, draftEmpty: true }],
]
for (const [name, event] of ENDS_THE_WAIT) {
  test('the wait ends with ' + name + ', and a wait that ends late starts nothing', () => {
    const r = step(waiting(), event)
    expect(r.state.phase).toBe(Phase.Due)
    expect(r.actions).toEqual([{ type: ActionType.CancelWait }])
    const late = step(r.state, { type: EventType.Waited })
    expect(late.state.phase).toBe(Phase.Due)
    expect(late.actions).toEqual([])
  })
}

test('after a draft or Esc, only another reply starts a new wait', () => {
  const draft = step(waiting(), { type: EventType.Quiet, idle: true, draftEmpty: false }).state
  const empty = step(draft, { type: EventType.Quiet, idle: true, draftEmpty: true })
  expect(empty.actions).toEqual([])
  expect(step(empty.state, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 85 }).actions).toEqual([{ type: ActionType.Wait }])
  const esc = step(waiting(), { type: EventType.Stopped }).state
  expect(step(esc, { type: EventType.Quiet, idle: true, draftEmpty: true }).actions).toEqual([])
  expect(step(esc, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 85 }).actions).toEqual([{ type: ActionType.Wait }])
})

test('asking during the wait starts at once', () => {
  const r = step(waiting(), { type: EventType.Manual })
  expect(r.state.phase).toBe(Phase.Prepare)
  expect(r.actions).toEqual([{ type: ActionType.CancelWait }, { type: ActionType.Prepare }])
})

test('a compaction that is not ours ends the wait and is prepared', () => {
  const r = step(waiting(), { type: EventType.ForeignCompaction })
  expect(r.state.origin).toBe(Origin.Foreign)
  expect(r.actions).toEqual([{ type: ActionType.CancelWait }, { type: ActionType.Prepare }])
})

test('switched off: nothing starts by itself, a wait ends, and asking still works', () => {
  const off = step(waiting(), { type: EventType.Auto, on: false })
  expect(off.state.phase).toBe(Phase.Watch)
  expect(off.actions).toEqual([{ type: ActionType.CancelWait }])
  const turn = step(off.state, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 95 })
  expect(turn.state.phase).toBe(Phase.Watch)
  expect(turn.actions).toEqual([])
  expect(step(turn.state, { type: EventType.Manual }).actions).toEqual([{ type: ActionType.Prepare }])
  expect(step(turn.state, { type: EventType.Auto, on: true }).actions).toEqual([{ type: ActionType.Wait }])
})

test('a prompt in the wait: a quiet reading taken just before it cannot bring the wait back', () => {
  const s = step(waiting(), { type: EventType.PromptSubmitted }).state
  const stale = step(s, { type: EventType.Quiet, idle: true, draftEmpty: true })
  expect(stale.state.phase).toBe(Phase.Due)
  expect(stale.actions).toEqual([])
})

test('a cancelled preparation of our own does not start again until another reply', () => {
  const prep = step(waiting(), { type: EventType.Waited }).state
  const draft = step(prep, { type: EventType.Quiet, idle: true, draftEmpty: false })
  expect(draft.actions).toEqual([{ type: ActionType.CancelPrepare }])
  const empty = step(draft.state, { type: EventType.Quiet, idle: true, draftEmpty: true })
  expect(empty.actions).toEqual([])
  expect(step(empty.state, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill: 85 }).actions).toEqual([{ type: ActionType.Wait }])
})

/** A finished cycle in a quiet session, before the first reply after it. */
function finished(): State {
  let s = step(waiting(), { type: EventType.Waited }).state
  s = step(s, { type: EventType.Prepared, ok: true }).state
  s = step(s, { type: EventType.Compacted, ok: true }).state
  s = step(s, { type: EventType.QuizGraded, ok: true, lost: 0 }).state
  return step(s, { type: EventType.Recorded, trigger: 80 }).state
}
const reply = (s: State, fill: number) => step(s, { type: EventType.TurnEnded, reason: TurnEnd.Answer, fill })

test('a context that stays large after a compaction is not compacted after every reply', () => {
  let s = finished()
  for (const fill of [84, 85, 88, 93]) {
    const r = reply(s, fill)
    expect(r.state.phase).toBe(Phase.Cool)
    expect(r.actions).toEqual([])
    s = r.state
  }
  // Ten points above the lowest reading, it is worth another go.
  expect(reply(s, 94).actions).toEqual([{ type: ActionType.Wait }])
})

test('the usual case: small after a compaction, and the next time at the trigger', () => {
  const small = reply(finished(), 20)
  expect(small.state.phase).toBe(Phase.Watch)
  expect(reply(small.state, 79).actions).toEqual([])
  expect(reply(small.state, 80).actions).toEqual([{ type: ActionType.Wait }])
})

test('the lowest reading counts from the last compaction, not from the start of the session', () => {
  // This session began at 5 percent. After its compaction it only gets down to 84.
  const early = step({ ...waiting(), low: 5 } as State, { type: EventType.Waited }).state
  let s = step(early, { type: EventType.Prepared, ok: true }).state
  s = step(s, { type: EventType.Compacted, ok: true }).state
  s = step(s, { type: EventType.QuizGraded, ok: true, lost: 0 }).state
  s = step(s, { type: EventType.Recorded, trigger: 80 }).state
  const r = reply(s, 84)
  expect(r.state.phase).toBe(Phase.Cool)
  expect(r.actions).toEqual([])
})
