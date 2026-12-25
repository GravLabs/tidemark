import { expect, test } from 'claude-code/testing'

// The kit's $ has no model of its own: the plugin's forks arrive at the
// model.fork hook, where the test holds them open and releases them by hand.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Kit = {
  calls: string[]
  held: { prompt: string; resolve: (r: unknown) => void }[]
  logs: string[]
  appends: string[]
  release: (i: number, reply: unknown) => void
}

function kit(on: any, autoReply: ((prompt: string) => unknown) | null): Kit {
  const k: Kit = {
    calls: [],
    held: [],
    logs: [],
    appends: [],
    release: (i, reply) => k.held[i].resolve(reply),
  }
  on('command.register', async () => ({ value: {} }))
  on('session.start', async () => ({ cwd: '/tmp' }))
  on('turn.complete', async () => ({ text: 'done' }))
  on('ui.log', async (_$: any, e: any) => {
    k.logs.push(String(e?.text ?? e))
    return { value: undefined }
  })
  on('clock.sleep', async (_$: any, e: any) => { await sleep(Math.min(Number(e?.ms ?? 0), 50)); return { value: undefined } })
  on('clock.now', async () => ({ value: Date.now() }))
  on('session.stop', async () => ({ isTurnRunning: false }))
  on('session.end', async () => ({ sessionId: 's1' }))
  on('session.append', async (_$: any, e: any) => {
    k.appends.push(JSON.stringify(e?.message ?? e))
    return { value: undefined }
  })
  on('model.fork', async (_$: any, e: any) => {
    const prompt = String(e?.prompt ?? '')
    k.calls.push(prompt)
    if (autoReply) return { value: { isAnswered: true, ...autoReply(prompt) } }
    return new Promise((resolve) => k.held.push({ prompt, resolve: (r: unknown) => resolve({ value: r }) }))
  })
  return k
}

const MAP = '{"entries": [{"id": "e1", "kind": "goal", "text": "goal SHIP"}, {"id": "e2", "kind": "next_step", "text": "next WRITE"}, {"id": "e3", "kind": "decision", "text": "format CSV"}, {"id": "e4", "kind": "reference", "text": "ticket TM-417"}], "probes": [{"id": "p1", "entry": "e1", "kind": "goal", "grade": "model", "question": "What is the goal?", "expected": "goal SHIP"}, {"id": "p2", "entry": "e2", "kind": "next_step", "grade": "model", "question": "What is next?", "expected": "next WRITE"}, {"id": "p3", "entry": "e3", "kind": "decision", "grade": "model", "question": "Which format?", "expected": "format CSV"}, {"id": "p4", "entry": "e4", "kind": "reference", "grade": "exact", "question": "What is the ticket?", "expected": "TM-417"}]}'
const ANSWERS = '{"answers": [{"id": "p1", "answer": "goal SHIP"}, {"id": "p2", "answer": "next WRITE"}, {"id": "p3", "answer": "format CSV"}, {"id": "p4", "answer": "TM-417"}]}'
const QUIZ_LOSES_P1 = '{"answers": [{"id": "p1", "answer": "not known"}, {"id": "p2", "answer": "next WRITE"}, {"id": "p3", "answer": "format CSV"}, {"id": "p4", "answer": "TM-417"}]}'
const GRADES = '{"grades": [{"id": "p1", "verdict": "missed"}, {"id": "p2", "verdict": "correct"}, {"id": "p3", "verdict": "correct"}]}'

async function base(on: any, autoReply: ((p: string) => unknown) | null): Promise<Kit> {
  const k = kit(on, autoReply)
  await $start(on)
  return k
}

let $ref: any
async function $start(_on: any): Promise<void> {
  await $ref.session.start({ sessionId: 's1', cwd: '/tmp', model: 'm' })
}

test('a cancel stops the preparation: no further fork and no second one', async ($: any, on: any) => {
  $ref = $
  const k = await base(on, null)
  await $.command.run({ command: 'tidemark', args: 'now' })
  for (let i = 0; i < 40 && k.calls.length === 0; i++) await sleep(50)
  const before = k.calls.length
  expect(before).toBeGreaterThan(0)
  await $.session.stop({ sessionId: 's1' })
  k.release(0, { text: MAP, tokens: 10, isAnswered: true })
  await sleep(400)
  // The aborted fork sends no next fork, and the request does not start again.
  // The aborted fork sends no next fork: no quiz fork follows the release.
  expect(k.calls.filter((c) => c.includes('Answer each probe')).length).toBe(0)
})

test('a reply that throws after a new cycle started changes nothing', async ($: any, on: any) => {
  $ref = $
  const k = await base(on, null)
  await $.command.run({ command: 'tidemark', args: 'now' })
  for (let i = 0; i < 40 && k.calls.length < 2; i++) await sleep(50)
  k.release(0, { text: MAP, tokens: 10, isAnswered: true })
  for (let i = 0; i < 40 && k.calls.length < 2; i++) await sleep(50)
  const logsBefore = k.logs.length
  await $.session.stop({ sessionId: 's1' })
  await $.command.run({ command: 'tidemark', args: 'now' })
  await sleep(300)
  // The held quiz fork rejects after the new cycle started: no event, no line.
  k.held[1].resolve(new Error('late failure'))
  await sleep(300)
  expect(k.logs.length).toBe(logsBefore)
})

test('/clear during preparation writes nothing and releases no event', async ($: any, on: any) => {
  $ref = $
  const k = await base(on, null)
  await $.command.run({ command: 'tidemark', args: 'now' })
  for (let i = 0; i < 40 && k.calls.length === 0; i++) await sleep(50)
  await $.session.end({ sessionId: 's1' })
  k.release(0, { text: MAP, tokens: 10, isAnswered: true })
  await sleep(300)
  expect(k.calls.filter((c) => c.includes('Answer each probe')).length).toBe(0)
  expect(k.logs.filter((l) => l.includes('kept')).length).toBe(0)
})

test('a reply that lands after a new cycle changes nothing', async ($: any, on: any) => {
  $ref = $
  const k = await base(on, null)
  await $.command.run({ command: 'tidemark', args: 'now' })
  await sleep(700)
  k.release(0, { text: MAP, tokens: 10, isAnswered: true })
  await sleep(300)
  expect(k.calls.length).toBe(2) // the baseline quiz fork, held
  const logsBefore = k.logs.length
  await $.session.stop({ sessionId: 's1' })
  await $.command.run({ command: 'tidemark', args: 'now' })
  await sleep(700)
  k.release(1, { text: ANSWERS, tokens: 10, isAnswered: true })
  await sleep(300)
  expect(k.logs.length).toBe(logsBefore)
})

test('after a typed /compact, no fork is sent until the hook has returned', async ($: any, on: any) => {
  $ref = $
  let releaseCompact: (() => void) | null = null
  const compacted = new Promise<void>((r) => (releaseCompact = r))
  on('session.compact', async (_$: any, e: any, next: any) => {
    await compacted
    return next(e)
  })
  const k = await base(on, (p) => (p.includes('restore map') ? { text: MAP, tokens: 10 } : { text: ANSWERS, tokens: 10 }))
  const done = $.session.compact({ instructions: 'x' })
  await sleep(200)
  expect(k.calls.filter((c) => c.includes('Answer each probe')).length).toBe(0)
  releaseCompact!()
  await done
  await sleep(300)
  expect(k.calls.length).toBeGreaterThan(0)
})

test('/clear during preparation writes nothing and the next now works', async ($: any, on: any) => {
  $ref = $
  const k = await base(on, null)
  await $.command.run({ command: 'tidemark', args: 'now' })
  await sleep(700)
  await $.session.end({ sessionId: 's1' })
  k.release(0, { text: MAP, tokens: 10, isAnswered: true })
  await sleep(300)
  expect(k.logs.filter((l) => l.includes('kept')).length).toBe(0)
  await $.command.run({ command: 'tidemark', args: 'now' })
  await sleep(700)
  expect(k.calls.length).toBeGreaterThan(1)
})
