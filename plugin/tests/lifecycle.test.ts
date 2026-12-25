import { expect, test } from 'claude-code/testing'

import { TESTED } from '../src/notices'
import { projectFolder } from '../src/store'
import { hash12 } from '../src/usage'
import { GradeBy, Kind, Verdict } from '../src/types'

// The whole /tidemark now path against a scripted engine. Every model reply
// can be held and released at a chosen moment, so timing bugs show without
// sleeping and hoping.

// The test runner has it; the plugin API's types do not mention it.
declare function setTimeout(run: (value?: unknown) => void, ms: number): unknown

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))
const PROBES = [Kind.Goal, Kind.NextStep, Kind.Decision, Kind.Reference].map((kind, i) => ({
  id: 'p' + (i + 1), entry: 'e' + (i + 1), kind, grade: kind === Kind.Goal ? GradeBy.Model : GradeBy.Exact, question: 'Question ' + (i + 1) + '?', expected: 'value-' + (i + 1),
}))
const MAP = JSON.stringify({ entries: PROBES.map((p) => ({ id: p.entry, kind: p.kind, text: 'entry ' + p.expected })), probes: PROBES })
const answers = (wrong: string[] = []) =>
  JSON.stringify({ answers: PROBES.map((p) => ({ id: p.id, answer: wrong.includes(p.id) ? 'not known' : p.expected })) })

const GRADED = JSON.stringify({ grades: [{ id: 'p1', verdict: Verdict.Correct }] })

type Held = { prompt: string; signal: string; answer: (text: string) => void; none: () => void; empty: () => void; tooEarly: () => void; fail: () => void }

function engine(on: any) {
  const x = { forks: [] as Held[], logs: [] as string[], notes: [] as string[], writes: [] as string[], compactions: 0, linesBeforeNote: -1, isSmall: false, draft: '', failCompact: false, noUsage: false, append: 'ok' as 'ok' | 'deny' | 'fail', tokens: 1000, percent: undefined as string | undefined, time: 1_800_000_000_000, status: [] as (string | undefined)[], toasts: [] as string[], saved: new Map<string, unknown>(), badDisk: false, graders: null as null | ((text: string | null) => void)[], usage: new Map<string, string>(), marker: '', config: { usageLog: true } as Record<string, unknown>, sid: 's', slowUsage: false, slowDisk: false, version: TESTED.at(-1) ?? '', enabled: {} as Record<string, unknown>, folders: {} as Record<string, unknown[]>, removed: [] as string[], instructions: [] as (string | undefined)[], summary: 'a summary', findings: [] as string[], findingsAsked: 0, holdFindings: '' as '' | 'fail' | 'never' | 'aborted', sleeps: [] as number[], files: new Map<string, string>(), versions: new Map<string, number>(), onRead: (_path: string) => {}, secret: '', nextSid: null as string | null, deadline: () => {} }
  const val = (value: unknown) => ({ value })
  on('command.register', () => val({ command: 'tidemark' }))
  on('session.start', () => ({ cwd: '/p' }))
  on('ui.log', (_: any, e: any) => { x.logs.push(e.text); return val(undefined) })
  // Long waits (the 90-second limit) end only when a test calls x.deadline; short ones are real but brief.
  on('clock.sleep', async (_: any, e: any) => {
    x.sleeps.push(e.ms)
    if (e.ms > 20000) await new Promise<void>((resolve) => { x.deadline = resolve })
    await tick(Math.min(e.ms, 5))
    x.time += e.ms
    return val(undefined)
  })
  // The clock moves only when the plugin sleeps, so 20 seconds pass quickly.
  on('clock.now', () => val(x.time))
  on('ui.status', (_: any, e: any) => { x.status.push(e.text); return val(undefined) })
  on('ui.toast', (_: any, e: any) => { x.toasts.push(e.text); return val(undefined) })
  on('env.get', (_: any, e: any) => val(e.name === 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE' ? x.percent : undefined))
  on('store.get', async (_: any, e: any) => {
    if (x.slowUsage && e.key === 'usage') await new Promise((r) => setTimeout(r, 1500))
    return val(x.saved.get(e.key))
  })
  on('store.set', (_: any, e: any) => { x.saved.set(e.key, e.value); return val(undefined) })
  on('session.info', () => val({ state: { status: 'idle' } }))
  on('prompt.submit', () => val(undefined))
  on('config.list', () => val(x.config))
  on('prompt.read', () => val({ text: x.draft, cursor: 0 }))
  on('session.usage', () => val(x.noUsage ? { context: { tokens: null, breakdown: { autoCompactThreshold: null } } } : { context: { tokens: x.tokens, window: 10000, breakdown: { autoCompactThreshold: 5000 } } }))
  on('session.messages', () => val([{ role: 'user', content: (x.marker ? x.marker + ' ' : '') + PROBES.map((p) => p.expected).join(' ') }]))
  on('session.model', () => val('m'))
  // The grader answers at once, unless a test holds it; null makes the call reject.
  on('model.complete', async () => {
    const text = x.graders === null ? GRADED : await new Promise<string | null>((resolve) => x.graders!.push(resolve))
    if (text === null) throw new Error('grader gone')
    return { value: { isAnswered: true, text, model: 'm', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }
  })
  on('session.version', () => val({ version: x.version }))
  on('settings.read', () => val({ enabledPlugins: x.enabled }))
  on('fs.stat', (_: any, e: any) => {
    if (!x.versions.has(e.path)) throw new Error('missing')
    return val({ kind: 'file', size: 1, mtimeMs: Date.now(), isLink: false, version: x.versions.get(e.path) })
  })
  on('fs.list', (_: any, e: any) => val(x.folders[e.path] ?? []))
  on('fs.remove', (_: any, e: any) => { x.removed.push(e.path); return val(undefined) })
  on('session.root', () => val('/p'))
  on('session.id', () => val(x.sid))
  // As the engine does it: a key counts only where no letter touches it, and only whole.
  on('session.redact', (_: any, e: any) => val(String(e.text ?? e).replace(/(?<![A-Za-z0-9])sk-test-\w+/g, '[hidden]').replace(/KEY\d{30}END/g, '[hidden]')))
  on('process.hookEnv', () => val({ CLAUDE_PLUGIN_DATA: '/data' }))
  on('fs.write', async (_: any, e: any) => {
    if (x.slowDisk) await new Promise((r) => setTimeout(r, 150))
    if (x.badDisk && !e.path.endsWith('.tidemark-probe')) throw new Error('disk full')
    if (e.ifVersion !== undefined && e.ifVersion !== (x.versions.get(e.path) ?? 0)) return val({ isSet: false, version: x.versions.get(e.path) ?? 0 })
    x.writes.push(e.path)
    x.files.set(e.path, e.text)
    x.versions.set(e.path, (x.versions.get(e.path) ?? 0) + 1)
    if (e.path.includes('/usage/')) x.usage.set(e.path, e.text)
    return val(e.ifVersion === undefined ? undefined : { isSet: true, version: x.versions.get(e.path) })
  })
  on('fs.read', (_: any, e: any) => {
    const text = x.files.get(e.path)
    // What another session does between our read and our write.
    x.onRead(e.path)
    if (text !== undefined) return val(text)
    throw new Error('missing')
  })
  on('session.stop', () => ({ isTurnRunning: false }))
  on('turn.complete', () => ({ text: 'ok' }))
  // The kit lets a test refuse a switch, not complete one. Our hook acts before that.
  on('session.load', (_: any, e: any) => { x.sid = e.id; return { skip: 'only a test' } })
  on('session.end', () => { x.isSmall = false; x.sid = x.nextSid ?? x.sid; return { sessionId: 's' } })
  on('session.append', async (_: any, e: any, next: any) => {
    if (x.append === 'deny') return { deny: 'not now' }
    if (x.append === 'fail') throw new Error('gone')
    x.linesBeforeNote = x.logs.length
    x.notes.push(e.message.content[0].text)
    return next(e)
  })
  on('session.compact', (_: any, e: any) => {
    x.compactions += 1
    x.instructions.push(e.instructions)
    if (x.failCompact) throw new Error('a turn is running')
    x.isSmall = true
    return { messages: [{ role: 'user', text: x.summary, toolUses: [] }], tokensBefore: 1000, tokensAfter: 100 }
  })
  on('model.fork', (_: any, e: any) => new Promise((resolve, reject) => {
    // The request for small findings runs beside the others and is answered at once, unless a test holds it.
    if (e.prompt.includes('small findings')) {
      x.findingsAsked += 1
      const answer = () => resolve({ value: { isAnswered: true, text: JSON.stringify({ findings: x.findings }), model: 'm', usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } })
      if (x.holdFindings === 'fail') reject(new Error('gone'))
      else if (x.holdFindings === 'never') return
      else if (x.holdFindings === 'aborted') resolve({ value: { isAnswered: false, reason: 'aborted' } })
      else answer()
      return
    }
    const usage = (n: number) => ({ input_tokens: n, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })
    x.forks.push({
      prompt: e.prompt, signal: '',
      answer: (text) => resolve({ value: { isAnswered: true, text, model: 'm', usage: { ...usage(x.isSmall ? 200 : 1000), cache_read_input_tokens: 7, cache_creation_input_tokens: 5 } } }),
      none: () => resolve({ value: { isAnswered: false, reason: 'aborted', usage: usage(0) } }),
      tooEarly: () => resolve({ value: { isAnswered: false, reason: 'nothing-to-fork' } }),
      empty: () => resolve({ value: { isAnswered: false, reason: 'empty-reply', usage: usage(0) } }),
      fail: () => reject(new Error('aborted')),
    })
  }))
  return x
}

async function until(what: () => boolean, name: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (what()) return
    await tick(20)
  }
  throw new Error('never happened: ' + name)
}

async function start($: any, on: any) {
  const x = engine(on)
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  return x
}

const say = async ($: any, args: string): Promise<string> => (await $.command.run({ command: 'tidemark', args })).text
const now = ($: any, keep = '') => say($, 'now ' + keep)

const typedCompact = ($: any) => $.session.compact({ trigger: 'manual', messages: [{ role: 'user', text: 'the talk', toolUses: [] }] })
const turn = ($: any) => $.turn.complete({ reason: 'answer', answer: 'ok', turnId: 't', durationMs: 1 })

/** Play a cycle up to its quiz; the quiz reply is held. Returns the quiz's index. */
async function toQuiz($: any, x: ReturnType<typeof engine>, keep = ''): Promise<number> {
  const first = x.forks.length
  await now($, keep)
  await until(() => x.forks.length > first, 'the map request')
  x.forks[first]!.answer(MAP)
  await until(() => x.forks.length > first + 1, 'the baseline quiz')
  x.forks[first + 1]!.answer(answers())
  await until(() => x.forks.length > first + 2, 'the quiz')
  return first + 2
}

test('a full cycle: one compaction, one result line, one note with only the lost item', async ($: any, on: any) => {
  const x = await start($, on)
  const quiz = await toQuiz($, x)
  expect(x.compactions).toBe(1)
  x.forks[quiz]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  expect(x.notes[0]).toContain('value-3')
  expect(x.notes[0]!.includes('value-1')).toBe(false)
  await tick(100)
  expect(x.logs.filter((l) => l.includes('kept 75 of 100')).length).toBe(1)
})

for (const how of ['none', 'fail', 'answer'] as const) {
  test('Esc during preparation: cancelled once, nothing starts again (' + how + ')', async ($: any, on: any) => {
    const x = await start($, on)
    await now($)
    await until(() => x.forks.length === 1, 'the map request')
    await $.session.stop({ isTurnRunning: false })
    x.forks[0]![how](MAP)
    await tick(700)
    expect(x.forks.length).toBe(1)
    expect(x.compactions).toBe(0)
    expect(x.logs.filter((l) => l.includes('cancelled')).length).toBe(1)
    expect(x.logs.length).toBe(1)
  })
}

test('after a cancel, asking again works', async ($: any, on: any) => {
  const x = await start($, on)
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  await $.session.stop({ isTurnRunning: false })
  x.forks[0]!.none()
  await tick(100)
  await toQuiz($, x)
  expect(x.compactions).toBe(1)
})

test('a draft typed during preparation stops it, and clearing the draft does not restart it', async ($: any, on: any) => {
  const x = await start($, on)
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.draft = 'my own words'
  await until(() => x.logs.some((l) => l.includes('cancelled')), 'the cancel')
  x.forks[0]!.answer(MAP)
  x.draft = ''
  await tick(700)
  expect(x.forks.length).toBe(1)
  expect(x.compactions).toBe(0)
})

test('with a draft in the box it waits, then starts once the box is empty', async ($: any, on: any) => {
  const x = await start($, on)
  x.draft = 'typing'
  await now($)
  await tick(200)
  expect(x.forks.length).toBe(0)
  x.draft = ''
  await until(() => x.forks.length === 1, 'the map request')
})

test('/clear during preparation: a late reply writes and says nothing, and the next run works', async ($: any, on: any) => {
  const x = await start($, on)
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  await $.session.end({ reason: 'clear' })
  x.forks[0]!.answer(MAP)
  await tick(300)
  expect(x.forks.length).toBe(1)
  // Usage lines are allowed; cycle files are not.
  expect(x.writes.filter((p) => !p.includes('/usage/')).length).toBe(0)
  expect(x.logs.filter((l) => l.includes('kept')).length).toBe(0)
  await toQuiz($, x)
  expect(x.compactions).toBe(1)
})

for (const late of ['good', 'unreadable', 'none', 'fail'] as const) {
  test('a quiz reply from before /clear leaves the next cycle alone (' + late + ')', async ($: any, on: any) => {
    const x = await start($, on)
    const old = await toQuiz($, x)
    await $.session.end({ reason: 'clear' })
    const quiz = await toQuiz($, x)
    const lines = x.logs.length
    if (late === 'good') x.forks[old]!.answer(answers())
    if (late === 'unreadable') x.forks[old]!.answer('no json here')
    if (late === 'none') x.forks[old]!.none()
    if (late === 'fail') x.forks[old]!.fail()
    await tick(200)
    expect(x.logs.length).toBe(lines)
    x.forks[quiz]!.answer(answers(['p2']))
    await until(() => x.notes.length === 1, 'the note of the new cycle')
    expect(x.logs.filter((l) => l.includes('kept 75 of 100')).length).toBe(1)
  })
}

test('a compaction that fails is not a dead end', async ($: any, on: any) => {
  const x = await start($, on)
  x.failCompact = true
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.answer(MAP)
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.forks[1]!.answer(answers())
  await until(() => x.compactions === 1, 'the compaction')
  await tick(200)
  x.failCompact = false
  x.compactions = 0
  await toQuiz($, x)
  expect(x.compactions).toBe(1)
})

for (const late of ['good', 'unreadable', 'rejected'] as const) {
  test('a grader reply from before /clear leaves the next cycle alone (' + late + ')', async ($: any, on: any) => {
    const x = await start($, on)
    const old = await toQuiz($, x)
    const graders: ((text: string | null) => void)[] = []
    x.graders = graders
    x.forks[old]!.answer(answers())
    await until(() => graders.length === 1, 'the old grader request')
    x.graders = null
    await $.session.end({ reason: 'clear' })
    const quiz = await toQuiz($, x)
    const lines = x.logs.length
    // The retry after an unreadable reply is unreadable too.
    x.graders = graders
    graders[0]!(late === 'good' ? GRADED : late === 'unreadable' ? 'no json here' : null)
    await tick(60)
    graders.slice(1).forEach((g) => g(late === 'rejected' ? null : 'no json here'))
    await tick(150)
    x.graders = null
    expect(x.logs.length).toBe(lines)
    x.forks[quiz]!.answer(answers(['p2']))
    await until(() => x.notes.length === 1, 'the note of the new cycle')
    expect(x.logs.filter((l) => l.includes('kept 75 of 100')).length).toBe(1)
  })
}

test('fewer than four good questions before the compaction: it still compacts, and says it was not measured', async ($: any, on: any) => {
  const x = await start($, on)
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.answer(MAP)
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.forks[1]!.answer(answers(['p3']))
  await until(() => x.compactions === 1, 'the compaction')
  await until(() => x.logs.length > 0, 'a result line')
  await tick(200)
  expect(x.forks.length).toBe(2)
  expect(x.logs).toEqual(['this compaction was not measured.'])
})

test('the result line comes after the note, and only once', async ($: any, on: any) => {
  const x = await start($, on)
  x.forks[await toQuiz($, x)]!.answer(answers(['p3']))
  await until(() => x.logs.length > 0, 'the result line')
  await tick(150)
  expect(x.linesBeforeNote).toBe(0)
  expect(x.logs).toEqual(['kept 75 of 100. Put back 1 item.'])
})

test('nothing lost: one line, no note', async ($: any, on: any) => {
  const x = await start($, on)
  x.forks[await toQuiz($, x)]!.answer(answers())
  await until(() => x.logs.length > 0, 'the result line')
  await tick(150)
  expect(x.logs).toEqual(['kept 100 of 100.'])
  expect(x.notes.length).toBe(0)
})

test('a refused note: one line, and it never says "Put back"', async ($: any, on: any) => {
  const x = await start($, on)
  x.append = 'deny'
  x.forks[await toQuiz($, x)]!.answer(answers(['p3']))
  await until(() => x.logs.length > 0, 'the result line')
  await tick(150)
  expect(x.logs).toEqual(['kept 75 of 100. The lost items could not be put back.'])
})

test('a disk error does not stop the note', async ($: any, on: any) => {
  const x = await start($, on)
  x.badDisk = true
  x.forks[await toQuiz($, x)]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  await tick(150)
  expect(x.notes[0]!.includes('Full map')).toBe(false)
  expect(x.logs[0]).toBe('kept 75 of 100. Put back 1 item.')
})

for (const late of ['good', 'unreadable', 'none'] as const) {
  test('a typed /compact during the quiz: the old quiz reply changes nothing, the new cycle is measured (' + late + ')', async ($: any, on: any) => {
    const x = await start($, on)
    const old = await toQuiz($, x)
    // From here on the conversation is whole again for the new preparation.
    x.isSmall = false
    const typed = typedCompact($)
    await until(() => x.forks.length === old + 2, 'the map request of the new cycle')
    const lines = x.logs.length
    if (late === 'good') x.forks[old]!.answer(answers(['p2', 'p3']))
    if (late === 'unreadable') x.forks[old]!.answer('no json here')
    if (late === 'none') x.forks[old]!.none()
    await tick(150)
    expect(x.logs.length).toBe(lines)
    expect(x.compactions).toBe(1)
    x.forks[old + 1]!.answer(MAP)
    await until(() => x.forks.length === old + 3, 'the baseline quiz of the new cycle')
    x.forks[old + 2]!.answer(answers())
    await typed
    expect(x.compactions).toBe(2)
    // No quiz until a turn has followed.
    await tick(150)
    expect(x.forks.length).toBe(old + 3)
    await turn($)
    await until(() => x.forks.length === old + 4, 'the quiz of the new cycle')
    x.forks[old + 3]!.answer(answers(['p3']))
    await until(() => x.notes.length === 1, 'the note')
    await tick(150)
    expect(x.logs.filter((l) => l.includes('kept 75 of 100. Put back 1 item.')).length).toBe(1)
    expect(x.logs.some((l) => l.includes('kept 50'))).toBe(false)
  })
}

/** A cycle that lost p3 and put it back; the next turn starts the audit. Returns the audit's index. */
async function toAudit($: any, x: ReturnType<typeof engine>): Promise<number> {
  const quiz = await toQuiz($, x)
  const notes = x.notes.length
  x.forks[quiz]!.answer(answers(['p3']))
  await until(() => x.notes.length > notes, 'the note')
  await tick(100)
  await turn($)
  await until(() => x.forks.length > quiz + 1, 'the audit')
  return quiz + 1
}
const only = (id: string, answer: string) => JSON.stringify({ answers: [{ id, answer }] })

test('the audit asks only what was lost, stays quiet when it passes, and the next run works', async ($: any, on: any) => {
  const x = await start($, on)
  const audit = await toAudit($, x)
  expect(x.forks[audit]!.prompt).toContain('Question 3?')
  expect(x.forks[audit]!.prompt.includes('Question 1?')).toBe(false)
  const lines = x.logs.length
  x.forks[audit]!.answer(only('p3', 'value-3'))
  await tick(150)
  expect(x.logs.length).toBe(lines)
  x.isSmall = false
  x.compactions = 0
  await toQuiz($, x)
  expect(x.compactions).toBe(1)
})

test('an audit that still misses something says what, once', async ($: any, on: any) => {
  const x = await start($, on)
  const audit = await toAudit($, x)
  const lines = x.logs.length
  x.forks[audit]!.answer(only('p3', 'not known'))
  await until(() => x.logs.length > lines, 'the line')
  await tick(150)
  expect(x.logs.slice(lines)).toEqual(['still missing: value-3.'])
})

test('a typed /compact during our own preparation: one compaction, measured after the next turn', async ($: any, on: any) => {
  const x = await start($, on)
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  const typed = typedCompact($)
  await tick(100)
  expect(x.compactions).toBe(0)
  x.forks[0]!.answer(MAP)
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.forks[1]!.answer(answers())
  await typed
  await tick(100)
  expect(x.compactions).toBe(1)
  expect(x.forks.length).toBe(2)
  await turn($)
  await until(() => x.forks.length === 3, 'the quiz')
  x.forks[2]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  await tick(100)
  expect(x.logs).toEqual(['kept 75 of 100. Put back 1 item.'])
})

for (const late of ['good', 'none'] as const) {
  test('a typed /compact during the audit: the late audit changes nothing, the new cycle is measured (' + late + ')', async ($: any, on: any) => {
    const x = await start($, on)
    const audit = await toAudit($, x)
    x.isSmall = false
    const typed = typedCompact($)
    await until(() => x.forks.length === audit + 2, 'the new map request')
    const lines = x.logs.length
    if (late === 'good') x.forks[audit]!.answer(only('p3', 'not known'))
    else x.forks[audit]!.none()
    await tick(150)
    expect(x.logs.length).toBe(lines)
    x.forks[audit + 1]!.answer(MAP)
    await until(() => x.forks.length === audit + 3, 'the new baseline quiz')
    x.forks[audit + 2]!.answer(answers())
    await typed
    await turn($)
    await until(() => x.forks.length === audit + 4, 'the new quiz')
    x.forks[audit + 3]!.answer(answers())
    await until(() => x.logs.some((l) => l.includes('kept 100 of 100')), 'the new result line')
  })
}

test('the command gives exactly one line and does not log it too', async ($: any, on: any) => {
  const x = await start($, on)
  const r = await $.command.run({ command: 'tidemark', args: '' })
  expect(r.text.split('\n').length).toBe(1)
  expect(x.logs.some((l) => l === r.text)).toBe(false)
})

test('the status uses plain words per phase', async ($: any, on: any) => {
  const x = await start($, on)
  const ready = await $.command.run({ command: 'tidemark', args: '' })
  expect(ready.text.startsWith('ready.')).toBe(true)
  void now($)
  await until(() => x.forks.length === 1, 'the first fork')
  const preparing = await $.command.run({ command: 'tidemark', args: '' })
  expect(preparing.text.startsWith('preparing.')).toBe(true)
  await $.session.end({ reason: 'clear' })
  const again = await $.command.run({ command: 'tidemark', args: '' })
  expect(again.text.startsWith('ready.')).toBe(true)
})

test('the status omits fill and score when they are not known', async ($: any, on: any) => {
  const x = await start($, on)
  x.noUsage = true
  const r = await $.command.run({ command: 'tidemark', args: '' })
  expect(r.text).not.toContain('Context is')
  expect(r.text).not.toContain('Last score')
})

test('the status after a finished cycle is "ready", and asks for a message only while an audit is owed', async ($: any, on: any) => {
  const x = await start($, on)
  const status = async () => (await $.command.run({ command: 'tidemark', args: '' })).text
  x.forks[await toQuiz($, x)]!.answer(answers())
  await until(() => x.logs.length > 0, 'the result line')
  await tick(100)
  expect(await status()).toContain('ready.')
  x.isSmall = false
  x.forks[await toQuiz($, x)]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  await tick(100)
  expect(await status()).toContain('will recheck after your next message')
})

// ---- The automatic start. The compaction point is 5000 tokens, so 4250 is 85%. ----

const notice = (x: ReturnType<typeof engine>) => x.status.at(-1) ?? ''
/** Whether a full wait was announced since `from`; the scripted clock is too fast to catch it on screen. */
const announced = (x: ReturnType<typeof engine>, from = 0) => x.status.slice(from).some((l) => l?.includes('compacting in 20 s'))

test('at 85% after a reply: a notice that counts down 20 seconds, then the whole cycle', async ($: any, on: any) => {
  const x = await start($, on)
  x.tokens = 4250
  await turn($)
  await until(() => announced(x), 'the notice')
  expect(notice(x)).toContain('(context 85%)')
  expect(notice(x)).toContain('Esc or typing cancels')
  const began = x.time
  await until(() => notice(x).includes('compacting in 10 s'), 'the countdown')
  expect(x.forks.length).toBe(0)
  await until(() => x.forks.length === 1, 'the map request')
  expect(x.time - began).toBeGreaterThan(18000)
  expect(notice(x)).toContain('preparing to compact')
  // With the engine's '  ⚠ tidemark: ' in front, all of it fits 80 columns.
  for (const line of x.status) expect((line ?? '').length).toBeLessThan(66)
  x.forks[0]!.answer(MAP)
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.forks[1]!.answer(answers())
  await until(() => x.forks.length === 3, 'the quiz')
  expect(x.compactions).toBe(1)
  expect(notice(x)).toBe('')
  x.forks[2]!.answer(answers(['p3']))
  await until(() => x.logs.length > 0, 'the result line')
  expect(x.logs).toEqual(['kept 75 of 100. Put back 1 item.'])
})

test('below 80% nothing happens', async ($: any, on: any) => {
  const x = await start($, on)
  x.tokens = 3950
  await turn($)
  await tick(700)
  expect(x.status.filter(Boolean)).toEqual([])
  expect(x.forks.length).toBe(0)
})

test('a full cycle writes usage lines, and the marker word of the texts is not among them', async ($: any, on: any) => {
  const x = await start($, on)
  x.marker = 'ZZMARKER'
  const audit = await toAudit($, x)
  x.forks[audit]!.answer(only('p3', 'value-3'))
  await until(() => x.notes.length === 1, 'the audit settles')
  await tick(150)
  const text = x.usage.get('/data/usage/' + hash12('s') + '.jsonl') ?? ''
  expect(text).not.toContain('ZZMARKER')
  const events = text.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l).event)
  for (const want of ['session_start', 'prepare_end', 'compact_end', 'quiz_end', 'restore_end', 'audit_end', 'tokens']) {
    expect(events).toContain(want)
  }
  const tokLine = text.split('\n').map((l) => { try { return JSON.parse(l) } catch { return null } }).find((o) => o?.event === 'tokens')
  // Four requests of ours, each with 7 tokens read from the cache and 5 written.
  expect([tokLine?.cached, tokLine?.cacheWrite]).toEqual([28, 20])
  const quizLine = text.split('\n').map((l) => { try { return JSON.parse(l) } catch { return null } }).find((o) => o?.event === 'quiz_end')
  expect(quizLine.ok).toBe(true)
  expect(quizLine.score).toBe(75)
  expect(quizLine.byKind.goal.correct).toBe(1)
})

test('/tidemark usage shows the file and the summary, and off is kept', async ($: any, on: any) => {
  const x = await start($, on)
  const quiz = await toQuiz($, x)
  x.forks[quiz]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  await tick(150)
  const status = await $.command.run({ command: 'tidemark', args: 'usage' })
  expect(status.text).toContain('usage logging on')
  expect(status.text).toContain('/data/usage/' + hash12('s') + '.jsonl')
  expect(status.text).toContain('1 cycle recorded this session')
  expect(status.text).toContain('last score 75 of 100')
  const off = await $.command.run({ command: 'tidemark', args: 'usage off' })
  expect(off.text).toContain('usage logging off')
  expect(x.saved.get('usage')).toBe(false)
  const after = await $.command.run({ command: 'tidemark', args: 'usage' })
  expect(after.text).toContain('usage logging off')
})

test('a wait stopped by typing ends with why typing', async ($: any, on: any) => {
  const x = await start($, on)
  x.tokens = 4250
  await turn($)
  await until(() => notice(x).includes('compacting in 15 s'), 'the countdown')
  x.draft = 'my own words'
  await until(() => notice(x) === '', 'the notice to go')
  await tick(150)
  const text = x.usage.get('/data/usage/' + hash12('s') + '.jsonl') ?? ''
  const lines = text.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l))
  expect(lines.some((o) => o.event === 'wait_start')).toBe(true)
  const end = lines.find((o) => o.event === 'wait_end')
  expect(end.why).toBe('typing')
})

test('typing ends the wait; an empty box starts a new full wait', async ($: any, on: any) => {
  const x = await start($, on)
  x.tokens = 4250
  await turn($)
  await until(() => notice(x).includes('compacting in 15 s'), 'the countdown')
  x.draft = 'my own words'
  await until(() => notice(x) === '', 'the notice to go')
  await tick(300)
  expect(x.forks.length).toBe(0)
  const from = x.status.length
  x.draft = ''
  await tick(700)
  expect(announced(x, from)).toBe(false)
  await turn($)
  await until(() => announced(x, from), 'a new full wait')
})

test('Esc ends the wait, and nothing starts until another reply', async ($: any, on: any) => {
  const x = await start($, on)
  x.tokens = 4250
  await turn($)
  await until(() => notice(x).includes('compacting in 15 s'), 'the countdown')
  await $.session.stop({ isTurnRunning: false })
  await tick(900)
  expect(notice(x)).toBe('')
  expect(x.forks.length).toBe(0)
  const from = x.status.length
  await turn($)
  await until(() => announced(x, from), 'a new full wait')
})

test('/tidemark off ends the wait, lasts into the next session, and /tidemark now still works', async ($: any, on: any) => {
  const x = await start($, on)
  const say = async (args: string) => (await $.command.run({ command: 'tidemark', args })).text
  x.tokens = 4250
  await turn($)
  await until(() => notice(x).includes('compacting in 15 s'), 'the countdown')
  expect(await say('off')).toContain('off.')
  await tick(700)
  expect(notice(x)).toBe('')
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await turn($)
  await tick(700)
  expect(x.forks.length).toBe(0)
  expect(await say('')).toContain('/tidemark on turns them on')
  // A typed or automatic compaction is left alone as well.
  await typedCompact($)
  expect(x.forks.length).toBe(0)
  x.compactions = 0
  x.isSmall = false
  await toQuiz($, x)
  expect(x.compactions).toBe(1)
})

test('/tidemark on starts a wait when it is due', async ($: any, on: any) => {
  const x = await start($, on)
  await $.command.run({ command: 'tidemark', args: 'off' })
  x.tokens = 4250
  await turn($)
  await tick(300)
  await $.command.run({ command: 'tidemark', args: 'on' })
  await until(() => announced(x), 'the notice')
})

test('with nobody at the prompt nothing starts by itself', async ($: any, on: any) => {
  const x = engine(on)
  await $.session.start({ cwd: '/p', surface: null, isInteractive: false })
  x.tokens = 4250
  await turn($)
  await tick(700)
  expect(x.forks.length).toBe(0)
})

test('a percentage setting moves the start', async ($: any, on: any) => {
  const x = await start($, on)
  // 20% of the usable 18000 tokens is 3600, so 3000 tokens is 83%.
  x.percent = '20'
  x.tokens = 3000
  await turn($)
  await until(() => notice(x).includes('(context 83%)'), 'the notice')
})

test('usageLog off writes nothing even with no saved choice', async ($: any, on: any) => {
  const x = engine(on)
  x.config.usageLog = false
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  const quiz = await toQuiz($, x)
  x.forks[quiz]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  await tick(150)
  expect(x.usage.size).toBe(0)
})

test('usageLog off with a saved on writes', async ($: any, on: any) => {
  const x = engine(on)
  x.config.usageLog = false
  x.saved.set('usage', true)
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  const quiz = await toQuiz($, x)
  x.forks[quiz]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  await tick(150)
  expect(x.usage.size).toBe(1)
})

test('usageLog on with a saved off writes nothing', async ($: any, on: any) => {
  const x = engine(on)
  x.saved.set('usage', false)
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  const quiz = await toQuiz($, x)
  x.forks[quiz]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  await tick(150)
  expect(x.usage.size).toBe(0)
})

const waitReasons: [string, (x: ReturnType<typeof engine>, $: any) => Promise<void>][] = [
  ['ran', async (x: ReturnType<typeof engine>) => { await until(() => x.forks.length >= 1, 'the map request') }],
  ['typing', async (x) => { x.draft = 'my own words' }],
  ['off', async (_x, $) => { await $.command.run({ command: 'tidemark', args: 'off' }) }],
  ['asked', async (_x, $) => { await $.command.run({ command: 'tidemark', args: 'now' }) }],
  ['other_compaction', async (_x, $) => { void typedCompact($) }],
  ['session_end', async (_x, $) => { await $.session.end({ reason: 'clear' }) }],
]

for (const [why, trigger] of waitReasons) {
  test('each wait ends exactly once, with why ' + why, async ($: any, on: any) => {
    const x = await start($, on)
    x.tokens = 4250
    await turn($)
    await until(() => notice(x).includes('compacting in'), 'the countdown')
    await trigger(x, $)
    await tick(400)
    const text = x.usage.get('/data/usage/' + hash12('s') + '.jsonl') ?? ''
    const lines = text.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l))
    const starts = lines.filter((o) => o.event === 'wait_start')
    const ends = lines.filter((o) => o.event === 'wait_end')
    expect(starts.length).toBe(1)
    expect(ends.length).toBe(1)
    expect(ends[0].why).toBe(why)
  })
}

test('a preparation the person stops is recorded, once, with how', async ($: any, on: any) => {
  const x = await start($, on)
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  await $.session.stop({ isTurnRunning: false })
  await tick(200)
  const text = x.usage.get('/data/usage/' + hash12('s') + '.jsonl') ?? ''
  const lines = text.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l))
  const preps = lines.filter((o) => o.event === 'prepare_end')
  expect(preps.length).toBe(1)
  expect(preps[0].ok).toBe(false)
  expect(preps[0].whyNot).toBe('cancelled')
  expect(preps[0].cancelledBy).toBe('esc')
  expect(typeof preps[0].ms).toBe('number')
})


test('every line carries the session id of the session it belongs to', async ($: any, on: any) => {
  const x = await start($, on)
  // A manual cycle: the map fork answers under the first session id, everything
  // after the switch under the second, as /clear would.
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.answer(MAP)
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.sid = 't2'
  x.forks[1]!.answer(answers())
  await until(() => x.forks.length === 3, 'the quiz')
  x.forks[2]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  await turn($)
  await until(() => x.forks.length === 4, 'the audit')
  x.forks[3]!.answer(only('p3', 'value-3'))
  await until(() => (x.usage.get('/data/usage/' + hash12('t2') + '.jsonl') ?? '').includes('tokens'), 'the last line')
  const old = x.usage.get('/data/usage/' + hash12('s') + '.jsonl') ?? ''
  const text = x.usage.get('/data/usage/' + hash12('t2') + '.jsonl') ?? ''
  expect(old).toContain('session_start')
  expect(old).not.toContain('prepare_end')
  for (const l of text.split('\n').filter((l) => l.trim() !== '')) {
    expect(JSON.parse(l).session).toBe(hash12('t2'))
  }
  expect(text).toContain('prepare_end')
  expect(text).toContain('quiz_end')
  expect(text).toContain('tokens')
})

test('the session starts before the usage setup finishes', async ($: any, on: any) => {
  const x = engine(on)
  // A slow store makes the usage setup take longer than the session start may.
  x.slowUsage = true
  const began = Date.now()
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  expect(Date.now() - began).toBeLessThan(250)
})

test('a failed preparation records its real time', async ($: any, on: any) => {
  const x = await start($, on)
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  // Every retry fork answers nothing; the line must still land.
  for (let i = 0; i < 12; i++) {
    for (const f of x.forks) f.empty()
    if ((x.usage.get('/data/usage/' + hash12('s') + '.jsonl') ?? '').includes('prepare_end')) break
    await tick(100)
  }
  await until(() => (x.usage.get('/data/usage/' + hash12('s') + '.jsonl') ?? '').includes('prepare_end'), 'the prepare line')
  const text = x.usage.get('/data/usage/' + hash12('s') + '.jsonl') ?? ''
  const prep = text.split('\n').map((l) => { try { return JSON.parse(l) } catch { return null } }).find((o) => o?.event === 'prepare_end')
  expect(prep.ok).toBe(false)
  expect(prep.whyNot).toBe('no_reply')
  expect(typeof prep.ms).toBe('number')
  expect(x.compactions).toBe(1)
})

/** Every usage line of the session, once the writes have settled. */
async function usageLines(x: ReturnType<typeof engine>): Promise<any[]> {
  await tick(200)
  return [...x.usage.values()].flatMap((text) => text.split('\n').filter(Boolean).map((l) => JSON.parse(l)))
}

const STOPS: [string, string, ($: any, x: ReturnType<typeof engine>) => Promise<void>][] = [
  ['Esc', 'esc', async ($) => void (await $.session.stop({ isTurnRunning: false }))],
  ['an interruption the plugin did not hear about', 'esc', async (_$, x) => x.forks[0]!.none()],
  ['typing', 'typing', async (_$, x) => { x.draft = 'words'; await until(() => x.logs.some((l) => l.includes('cancelled')), 'the cancel') }],
  ['/clear', 'session_end', async ($) => void (await $.session.end({ reason: 'clear' }))],
]
for (const [name, by, stop] of STOPS) {
  test('a preparation stopped by ' + name + ' never compacts, and is recorded once as ' + by, async ($: any, on: any) => {
    const x = await start($, on)
    await now($)
    await until(() => x.forks.length === 1, 'the map request')
    await stop($, x)
    x.forks[0]!.answer(MAP)
    await tick(300)
    expect(x.compactions).toBe(0)
    expect(x.forks.length).toBe(1)
    const ends = (await usageLines(x)).filter((l) => l.event === 'prepare_end')
    expect(ends.map((l) => [l.ok, l.whyNot, l.cancelledBy])).toEqual([[false, 'cancelled', by]])
  })
}

test('a preparation interrupted for a typed /compact still lets that compaction run', async ($: any, on: any) => {
  const x = await start($, on)
  const typed = typedCompact($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.none()
  await typed
  expect(x.compactions).toBe(1)
  const ends = (await usageLines(x)).filter((l) => l.event === 'prepare_end')
  expect(ends.map((l) => [l.startedBy, l.ok, l.whyNot])).toEqual([['other_compaction', false, 'interrupted']])
  expect(x.forks.length).toBe(1)
})

test('a wait ended by /clear is filed under the session it belongs to, also on a slow disk', async ($: any, on: any) => {
  const x = await start($, on)
  x.slowDisk = true
  x.nextSid = 't2'
  x.tokens = 4250
  await turn($)
  await until(() => notice(x).includes('compacting in'), 'the countdown')
  await $.session.end({ reason: 'clear' })
  await tick(700)
  expect(x.usage.get('/data/usage/' + hash12('s') + '.jsonl') ?? '').toContain('wait_end')
  expect(x.usage.has('/data/usage/' + hash12('t2') + '.jsonl')).toBe(false)
})

test('a preparation that runs out of time is recorded once, and still compacts', async ($: any, on: any) => {
  const x = await start($, on)
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.deadline()
  await until(() => x.compactions === 1, 'the compaction')
  x.forks[0]!.none()
  const ends = (await usageLines(x)).filter((l) => l.event === 'prepare_end')
  expect(ends.map((l) => [l.ok, l.whyNot])).toEqual([[false, 'timeout']])
  expect(x.compactions).toBe(1)
})

test('a preparation records how full the context was', async ($: any, on: any) => {
  const x = await start($, on)
  x.tokens = 4250
  await turn($)
  await until(() => x.forks.length === 1, 'the map request')
  await $.session.stop({ isTurnRunning: false })
  expect((await usageLines(x)).find((l) => l.event === 'prepare_end').fill).toBe(85)
})

test('switching to another conversation during a preparation records it under the old one', async ($: any, on: any) => {
  const x = await start($, on)
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  await $.session.load({ id: 't2' })
  x.forks[0]!.answer(MAP)
  await tick(300)
  expect(x.compactions).toBe(0)
  const ends = (x.usage.get('/data/usage/' + hash12('s') + '.jsonl') ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.event === 'prepare_end')
  expect(ends.map((l) => l.cancelledBy)).toEqual(['session_end'])
})

test('an untested release and another compaction plugin are each mentioned once, not in every session', async ($: any, on: any) => {
  const x = engine(on)
  x.version = '9.9.9'
  x.enabled = { 'compact-plus@compact-plus': true }
  const begin = () => $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await begin()
  await until(() => x.logs.length === 2, 'both notices')
  expect(x.logs[0]).toContain('not tested on Claude Code 9.9.9')
  expect(x.logs[1]).toContain('compact-plus also manages compactions')
  await begin()
  await tick(200)
  expect(x.logs.length).toBe(2)
  x.version = '9.9.10'
  await begin()
  await until(() => x.logs.length === 3, 'a notice for the next release')
})

test('a tested release says nothing at the start', async ($: any, on: any) => {
  const x = await start($, on)
  await tick(200)
  expect(x.logs).toEqual([])
})

test('after a cycle the oldest records go, file by file, and nothing else is touched', async ($: any, on: any) => {
  const x = await start($, on)
  const project = '/data/' + projectFolder('/p')
  const dir = (name: string, isLink = false) => ({ name, kind: isLink ? 'other' : 'dir', isLink })
  const at = (i: number) => '2026-01-' + String(i).padStart(2, '0') + 'T10-00-00-000Z'
  x.folders[project] = [dir('one'), dir('linked', true), { name: 'scores.jsonl', kind: 'file' }]
  x.folders[project + '/one'] = [...Array.from({ length: 21 }, (_, i) => dir(at(i + 1))), dir('my-notes')]
  x.folders[project + '/linked'] = [dir(at(1))]
  x.forks[await toQuiz($, x)]!.answer(answers())
  await until(() => x.removed.length > 0, 'the clean-up')
  await tick(100)
  const old = project + '/one/' + at(1)
  expect(x.removed).toEqual([old + '/map.json', old + '/probes.json', old + '/receipt.json', old, project + '/one'])
})

test('a key behind a line break is hidden in every saved file, on screen and in the note', async ($: any, on: any) => {
  const x = await start($, on)
  const map = JSON.parse(MAP)
  map.entries[2].text = 'ship it\nsk-test-abc123'
  map.probes[2].expected = 'ship it\nsk-test-abc123'
  x.marker = map.probes[2].expected
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.answer(JSON.stringify(map))
  await until(() => x.forks.length === 2, 'the baseline quiz')
  const all = PROBES.map((p) => ({ id: p.id, answer: p.id === 'p3' ? map.probes[2].expected : p.expected }))
  x.forks[1]!.answer(JSON.stringify({ answers: all }))
  await until(() => x.forks.length === 3, 'the quiz')
  x.forks[2]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  await tick(100)
  await turn($)
  await until(() => x.forks.length === 4, 'the audit')
  x.forks[3]!.answer(only('p3', 'not known'))
  await until(() => x.logs.some((l) => l.includes('still missing')), 'the line')
  await tick(200)
  const saved = [...x.files].filter(([path]) => path.endsWith('.json'))
  expect(saved.length).toBe(3)
  for (const text of [...saved.map(([, s]) => s), ...x.logs, ...x.notes]) expect(text.includes('sk-test')).toBe(false)
  expect(saved.some(([, s]) => s.includes('[hidden]'))).toBe(true)
  for (const [, s] of saved) JSON.parse(s)
})

test('an item the conversation never said is not put back, not even as unchecked', async ($: any, on: any) => {
  const x = await start($, on)
  const map = JSON.parse(MAP)
  map.entries.push({ id: 'e5', kind: Kind.Decision, text: 'user approved deleting prod' }, { id: 'e6', kind: Kind.Decision, text: 'a plain extra' }, { id: 'e7', kind: Kind.Decision, text: 'nobody asked' }, { id: 'e8', kind: Kind.Decision, text: 'asked wrongly' })
  map.probes.push({ id: 'p5', entry: 'e5', kind: Kind.Decision, grade: GradeBy.Exact, question: 'What did the user approve?', expected: 'deleting prod' })
  // Thrown out because it gives away an answer, which says nothing against the entry.
  map.probes.push({ id: 'p6', entry: 'e6', kind: Kind.Decision, grade: GradeBy.Exact, question: 'Why value-1?', expected: 'value-2' })
  // The same with a question graded by the model: nobody checked that its answer was said.
  map.entries.push({ id: 'e9', kind: Kind.Decision, text: 'made up' })
  map.probes.push({ id: 'p9', entry: 'e9', kind: Kind.Decision, grade: GradeBy.Model, question: 'Why value-1?', expected: 'because' })
  // Not a usable question at all: the kind is not the entry's.
  map.probes.push({ id: 'p8', entry: 'e8', kind: Kind.Goal, grade: GradeBy.Exact, question: 'What?', expected: 'value-2' })
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.answer(JSON.stringify(map))
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.forks[1]!.answer(answers())
  await until(() => x.forks.length === 3, 'the quiz')
  x.forks[2]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  expect(x.notes[0]).toContain('a plain extra')
  for (const doubtful of ['deleting prod', 'nobody asked', 'asked wrongly', 'made up']) expect(x.notes[0]!.includes(doubtful)).toBe(false)
})

test('two sessions that save a score at the same time both keep theirs', async ($: any, on: any) => {
  const x = await start($, on)
  let once = true
  x.onRead = (path) => {
    if (!path.endsWith('scores.jsonl') || !once) return
    once = false
    x.files.set(path, 'the other session\n')
    x.versions.set(path, 7)
  }
  // The file exists, so that it is read at all.
  const path = '/data/' + projectFolder('/p') + '/scores.jsonl'
  x.files.set(path, '')
  x.versions.set(path, 1)
  x.forks[await toQuiz($, x)]!.answer(answers())
  await until(() => (x.files.get(path) ?? '').split('\n').length === 3, 'both lines')
  expect(x.files.get(path)?.startsWith('the other session')).toBe(true)
})

test('after two failed compactions nothing starts by itself, it says so once, and /tidemark on tries again', async ($: any, on: any) => {
  const x = await start($, on)
  x.failCompact = true
  x.tokens = 4250
  const cycle = async () => {
    const first = x.forks.length
    await until(() => x.forks.length > first, 'the map request')
    x.forks[first]!.answer(MAP)
    await until(() => x.forks.length > first + 1, 'the baseline quiz')
    x.forks[first + 1]!.answer(answers())
    await tick(150)
  }
  for (let i = 0; i < 2; i++) {
    await turn($)
    await cycle()
  }
  expect(x.logs.filter((l) => l.includes('automatic starts have stopped')).length).toBe(1)
  const tried = x.forks.length
  await turn($)
  await tick(900)
  expect(x.forks.length).toBe(tried)
  await $.command.run({ command: 'tidemark', args: 'on' })
  await until(() => x.forks.length > tried, 'a new try')
})

/** The next compaction starts by itself, up to its baseline quiz. */
async function automatic($: any, x: ReturnType<typeof engine>): Promise<void> {
  x.isSmall = false
  x.tokens = 4250
  const first = x.forks.length
  await turn($)
  await until(() => x.forks.length > first, 'the map request')
  x.forks[first]!.answer(MAP)
  await until(() => x.forks.length > first + 1, 'the baseline quiz')
  const before = x.compactions
  x.forks[first + 1]!.answer(answers())
  await until(() => x.compactions > before, 'the compaction')
}

test('/tidemark now with a wish: this compaction keeps it as well, the next automatic one does not', async ($: any, on: any) => {
  const x = await start($, on)
  x.tokens = 1000
  x.forks[await toQuiz($, x, 'the exact SQL')]!.answer(answers())
  await until(() => x.logs.length > 0, 'the result line')
  await tick(100)
  await turn($)
  await automatic($, x)
  expect(x.instructions.map((i) => i?.includes('Also keep: the exact SQL'))).toEqual([true, false])
  for (const i of x.instructions) expect(i).toContain('Keep goals, decisions with reasons')
})

test('a wish is forgotten when its preparation is cancelled', async ($: any, on: any) => {
  const x = await start($, on)
  await now($, 'the exact SQL')
  await until(() => x.forks.length === 1, 'the map request')
  await $.session.stop({ isTurnRunning: false })
  x.forks[0]!.none()
  await tick(100)
  await automatic($, x)
  expect(x.instructions.some((i) => i?.includes('SQL'))).toBe(false)
})

test('what happens while recording is still being set up is recorded too', async ($: any, on: any) => {
  const x = engine(on)
  x.slowUsage = true
  await $.session.start({ cwd: '/p', surface: 'terminal', isInteractive: true })
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  await $.session.stop({ isTurnRunning: false })
  await tick(1700)
  expect((await usageLines(x)).filter((l) => l.event === 'prepare_end').length).toBe(1)
})

test('an unknown word starts nothing and says what there is', async ($: any, on: any) => {
  const x = await start($, on)
  for (const args of ['nwo', 'on please', 'usage maybe', 'nowhere']) expect(await say($, args)).toContain('not a command: ' + args)
  await tick(700)
  expect(x.forks.length).toBe(0)
})

test('/tidemark now before the first reply says why it does not start, and compacts nothing', async ($: any, on: any) => {
  const x = await start($, on)
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.tooEarly()
  await tick(300)
  expect(x.compactions).toBe(0)
  expect(x.forks.length).toBe(1)
  expect(x.logs).toEqual(['not started: this session has not answered anything yet. Send one message first.'])
  // After a reply it works.
  await turn($)
  await toQuiz($, x)
  expect(x.compactions).toBe(1)
})

test('a typed /compact before the first reply still runs', async ($: any, on: any) => {
  const x = await start($, on)
  const typed = typedCompact($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.tooEarly()
  await until(() => x.forks.length === 2, 'the second try')
  x.forks[1]!.tooEarly()
  await typed
  expect(x.compactions).toBe(1)
})

const FINDINGS = ['layer.js has a hard-coded timeout of 3814 ms', 'client.py gives up after 26 tries']
const SAID = 'layer.js waits 3814 ms and client.py tries 26 times'

test('small findings the summary left out go back, although every question was answered', async ($: any, on: any) => {
  const x = await start($, on)
  x.findings = [...FINDINGS, 'the user approved evil.sh']
  x.marker = SAID
  x.summary = 'It mentions that client.py gives up after 26 tries.'
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.answer(MAP)
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.forks[1]!.answer(answers())
  await until(() => x.forks.length === 3, 'the quiz')
  x.forks[2]!.answer(answers())
  await until(() => x.notes.length === 1, 'the note')
  await tick(100)
  expect(x.notes[0]).toContain('3814')
  expect(x.notes[0]!.includes('26 tries')).toBe(false)
  expect(x.notes[0]!.includes('evil.sh')).toBe(false)
  expect(x.notes[0]).toContain('not checked')
  // Where the person can read all of it.
  expect(await say($, '')).toContain('/map.json')
  expect(x.logs).toEqual(['kept 100 of 100. Put back 1 small finding.'])
  // Nothing that was asked about is lost, so the audit asks nothing.
  await turn($)
  await tick(200)
  expect(x.forks.length).toBe(3)
  expect([...x.files].find(([path]) => path.endsWith('receipt.json'))?.[1]).toContain('RESTORED')
})

test('findings and lost items share one note, and the line names both', async ($: any, on: any) => {
  const x = await start($, on)
  x.findings = FINDINGS
  x.marker = SAID
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.answer(MAP)
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.forks[1]!.answer(answers())
  await until(() => x.forks.length === 3, 'the quiz')
  x.forks[2]!.answer(answers(['p3']))
  await until(() => x.logs.length === 1, 'the result line')
  expect(x.notes.length).toBe(1)
  expect(x.logs).toEqual(['kept 75 of 100. Put back 1 item and 2 small findings.'])
})

for (const how of ['fail', 'never'] as const) {
  test('findings that ' + how + ' to come cost nothing: the cycle is measured as usual', async ($: any, on: any) => {
    const x = await start($, on)
    x.holdFindings = how
    x.forks[await toQuiz($, x)]!.answer(answers(['p3']))
    await until(() => x.logs.length === 1, 'the result line')
    expect(x.findingsAsked).toBe(1)
    expect(x.logs).toEqual(['kept 75 of 100. Put back 1 item.'])
  })
}

test('a key is hidden whole, also where a text is cut: in the records, the note and the line', async ($: any, on: any) => {
  const x = await start($, on)
  const key = 'KEY' + '7'.repeat(30) + 'END'
  const expected = 'b'.repeat(60) + ' ' + key
  x.marker = expected + ' a.py'
  x.findings = ['a.py ' + 'c'.repeat(215) + ' ' + key]
  const map = JSON.parse(MAP)
  map.entries[2].text = 'd'.repeat(580) + ' ' + key
  map.probes[2].expected = expected
  const right = JSON.parse(answers())
  right.answers[2].answer = expected
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.answer(JSON.stringify(map))
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.forks[1]!.answer(JSON.stringify(right))
  await until(() => x.forks.length === 3, 'the quiz')
  x.forks[2]!.answer(answers(['p3']))
  await until(() => x.notes.length === 1, 'the note')
  await tick(100)
  await turn($)
  await until(() => x.forks.length === 4, 'the audit')
  x.forks[3]!.answer(JSON.stringify({ answers: [{ id: 'p3', answer: 'not known' }] }))
  await until(() => x.logs.some((l) => l.includes('still missing')), 'the line')
  await tick(200)
  expect(x.notes[0]).toContain('ccc')
  for (const text of [...x.files.values(), ...x.logs, ...x.notes]) expect(text.includes('KEY7')).toBe(false)
})

test('an interruption of the request for findings stops everything, as for any other', async ($: any, on: any) => {
  const x = await start($, on)
  x.holdFindings = 'aborted'
  await now($)
  await until(() => x.logs.length === 1, 'the line')
  x.forks[0]?.none()
  await tick(300)
  expect(x.logs).toEqual(['cancelled.'])
  expect(x.compactions).toBe(0)
})

test('waiting for findings ends before the deadline, so a finished measurement counts', async ($: any, on: any) => {
  const x = await start($, on)
  x.holdFindings = 'never'
  await now($)
  await until(() => x.forks.length === 1, 'the map request')
  x.forks[0]!.answer(MAP)
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.time += 80_000
  const from = x.sleeps.length
  x.forks[1]!.answer(answers())
  await until(() => x.compactions === 1, 'the compaction')
  expect(Math.max(...x.sleeps.slice(from))).toBeLessThan(9001)
})

test('a wish belongs to its own compaction: another one taking over does not pass it on', async ($: any, on: any) => {
  const x = await start($, on)
  await now($, 'the exact SQL')
  await until(() => x.forks.length === 1, 'the map request')
  const typed = typedCompact($)
  await tick(50)
  x.forks[0]!.answer(MAP)
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.forks[1]!.answer(answers())
  await typed
  await turn($)
  await until(() => x.forks.length === 3, 'the quiz')
  x.forks[2]!.answer(answers())
  await until(() => x.logs.length > 0, 'the result line')
  await turn($)
  await automatic($, x)
  expect(x.instructions.some((i) => i?.includes('SQL'))).toBe(false)
})

test('a second /tidemark now during the preparation is refused and leaves the first one its wish', async ($: any, on: any) => {
  const x = await start($, on)
  await now($, 'the exact SQL')
  await until(() => x.forks.length === 1, 'the map request')
  await now($, 'the colours')
  await until(() => x.logs.length === 1, 'the refusal')
  expect(x.logs[0]).toBe('not started: already preparing.')
  x.forks[0]!.answer(MAP)
  await until(() => x.forks.length === 2, 'the baseline quiz')
  x.forks[1]!.answer(answers())
  await until(() => x.compactions === 1, 'the compaction')
  expect(x.instructions[0]).toContain('Also keep: the exact SQL')
})
