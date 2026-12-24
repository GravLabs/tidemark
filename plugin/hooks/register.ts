// Event wiring: Claude Code events in, machine events through step(), actions
// out. No rules of its own — every decision lives in src/machine.ts.
import type { Register } from 'claude-code'

import { initialState, step } from '../src/machine'
import type { InternalState } from '../src/machine'
import type { Action, Grade, Probe, RestoreMap } from '../src/types'
import { mapPrompt, parseMap, validateProbes, hasRequired, quizPrompt, parseAnswers } from '../src/probes'
import { gradeExact, graderPrompt, parseGrades, score, isNotKnown, dropFailedBaseline, isStaleQuiz } from '../src/grade'
import { gapNote, finalLine, auditOutcome } from '../src/restore'
import { recordDir, recordFiles, scoreLine } from '../src/store'
import type { Receipt } from '../src/store'

const COMPACT_INSTRUCTIONS =
  'Keep goals, decisions with reasons, rejected options, the next step, and open questions.'
const PREPARE_BUDGET_MS = 90000
const POLL_MS = 200

type Cycle = {
  n: number
  map: RestoreMap | null
  kept: Probe[]
  dropped: { id: string; reason: string }[]
  baseline: Grade[] | null
  before: number | null
  after: number | null
  startedAt: number
  preparedMs: number | null
  compactedMs: number | null
  quizMs: number | null
  answers: Record<string, string>
  grades: Grade[] | null
  audit: { status: 'RESTORED' | 'PARTIAL'; missing: string[] } | null
  measured: boolean
}

let S: InternalState = initialState()
let cycle: Cycle | null = null
let cycleNo = 0
let abort: AbortController | null = null
let dataDir: string | null = null
let lastScore: number | null = null
let pendingQuiz = false
let lastQuiet = ''

// ---- small readers ----

async function fillOf($: any): Promise<number | null> {
  try {
    const usage = await $.session.usage()
    return usage.context?.percent ?? null
  } catch {
    return null
  }
}

async function quietOf($: any): Promise<{ idle: boolean; draftEmpty: boolean }> {
  let idle = true
  try {
    idle = (await $.session.info()).state?.status !== 'busy'
  } catch {
    /* stay as before */
  }
  let draftEmpty = true
  try {
    draftEmpty = (await $.prompt.read()).text.trim() === ''
  } catch {
    /* stay as before */
  }
  return { idle, draftEmpty }
}

async function feedQuiet($: any): Promise<void> {
  const q = await quietOf($)
  const key = q.idle + '/' + q.draftEmpty
  if (key === lastQuiet) return
  lastQuiet = key
  await run($, step(S, { type: 'quiet', idle: q.idle, draftEmpty: q.draftEmpty }))
}

// ---- the action executor ----

async function run($: any, result: { state: InternalState; actions: Action[] }): Promise<void> {
  S = result.state
  for (const action of result.actions) {
    if (action.type === 'prepare') await doPrepare($)
    else if (action.type === 'cancelPrepare') {
      if (abort) abort.abort()
      abort = null
      cycleNo += 1
    } else if (action.type === 'compact') await doCompact($)
    else if (action.type === 'letRun') {
      /* the compaction already under way continues; nothing to do */
    } else if (action.type === 'quiz') await doQuiz($)
    else if (action.type === 'restore') await doRestore($)
    else if (action.type === 'audit') await doAudit($)
    else if (action.type === 'record') await doRecord($)
  }
}

// ---- prepare ----

async function forkText($: any, prompt: string): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await $.model.fork({ prompt, signal: abort?.signal })
    if (r.isAnswered) return r.text
  }
  return ''
}

async function forkAnswers($: any, probes: Probe[]): Promise<Record<string, string> | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await $.model.fork({ prompt: quizPrompt(probes), signal: abort?.signal })
    const a = parseAnswers(r.isAnswered ? r.text : '', probes)
    if (a.ok) return a.value
  }
  return null
}

async function gradeAll($: any, probes: Probe[], answers: Record<string, string>): Promise<Grade[] | null> {
  const fixed: Grade[] = []
  const items: { id: string; question: string; expected: string; answer: string }[] = []
  for (const p of probes) {
    if (p.grade === 'exact' || isNotKnown(answers[p.id])) {
      fixed.push(isNotKnown(answers[p.id]) ? { probe: p.id, verdict: 'missed' } : gradeExact(p, answers[p.id]))
    } else {
      items.push({ id: p.id, question: p.question, expected: p.expected, answer: answers[p.id] })
    }
  }
  let grades = fixed
  if (items.length > 0) {
    const r = await $.model.complete({ model: await $.session.model(), prompt: graderPrompt(items) })
    const g = parseGrades(r.isAnswered ? r.text : '', items.map((i) => i.id))
    if (!g.ok) return null
    grades = [...fixed, ...g.value]
  }
  return grades
}

async function watchDraft($: any, my: number): Promise<void> {
  const deadline = Date.now() + PREPARE_BUDGET_MS
  while (Date.now() < deadline && cycleNo === my && S.phase === 'PREPARE') {
    await feedQuiet($)
    await $.clock.sleep(POLL_MS)
  }
}

async function doPrepare($: any): Promise<void> {
  cycleNo += 1
  const my = cycleNo
  cycle = {
    n: my, map: null, kept: [], dropped: [], baseline: null, before: null, after: null,
    startedAt: await $.clock.now(), preparedMs: null, compactedMs: null, quizMs: null,
    answers: {}, grades: null, audit: null, measured: false,
  }
  abort = new AbortController()
  void watchDraft($, my)

  // The one retry serves both a reply that does not parse and a set that
  // fails hasRequired; the problem text names what was wrong.
  let map: RestoreMap | null = null
  let validated: { kept: Probe[]; dropped: { id: string; reason: string }[] } | null = null
  let problem: string | undefined
  for (let attempt = 0; attempt < 2; attempt++) {
    const parsed = parseMap(await forkText($, mapPrompt(problem)))
    if (!parsed.ok) {
      problem = 'The first reply did not parse: ' + parsed.error + '. Send the whole map again as JSON only.'
      continue
    }
    const conversation = JSON.stringify(await $.session.messages({ as: 'api' }))
    const v = validateProbes(parsed.value, conversation)
    if (!hasRequired(v.kept)) {
      const kinds = new Set(v.kept.map((p) => p.kind))
      const missing = !kinds.has('goal') ? 'no goal probe' : !kinds.has('next_step') ? 'no next_step probe' : null
      const reason = missing ?? 'only ' + v.kept.length + ' probes, fewer than 4'
      problem = 'The first reply left out ' + reason + '. Send the whole map again as JSON only.'
      continue
    }
    map = parsed.value
    validated = v
    break
  }
  if (map === null || validated === null || cycleNo !== my) return finishPrepared($, my, false)
  cycle.map = map
  cycle.kept = validated.kept
  cycle.dropped = validated.dropped

  const baseline = await forkAnswers($, validated.kept)
  if (baseline === null || cycleNo !== my) return finishPrepared($, my, false)
  cycle.answers = baseline
  const grades = await gradeAll($, validated.kept, baseline)
  if (grades === null || cycleNo !== my) return finishPrepared($, my, false)
  cycle.baseline = grades
  const kept = dropFailedBaseline(validated.kept, grades)
  cycle.kept = kept
  cycle.measured = hasRequired(kept)
  cycle.preparedMs = (await $.clock.now()) - cycle.startedAt
  return finishPrepared($, my, cycle.measured)
}

async function finishPrepared($: any, my: number, ok: boolean): Promise<void> {
  if (cycleNo !== my) return
  await run($, step(S, { type: 'prepared', ok }))
}

// ---- compact, quiz, restore, audit ----

async function doCompact($: any): Promise<void> {
  const started = await $.clock.now()
  const result = await $.session.compact({ instructions: COMPACT_INSTRUCTIONS })
  if (cycle) {
    cycle.compactedMs = (await $.clock.now()) - started
    if (!('skip' in result)) {
      cycle.before = result.tokensBefore ?? null
      cycle.after = result.tokensAfter ?? null
    }
  }
  await run($, step(S, { type: 'compacted', ok: !('skip' in result) }))
}

async function doQuiz($: any): Promise<void> {
  if (!cycle) return
  const probes = cycle.kept
  const started = await $.clock.now()
  const reply = await $.model.fork({ prompt: quizPrompt(probes), signal: abort?.signal })
  const usage = reply.usage
  const total = usage
    ? (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
    : 0
  if (isStaleQuiz(total, cycle.before ?? total, cycle.after ?? total - 1)) {
    pendingQuiz = true
    return
  }
  const answers = parseAnswers(reply.isAnswered ? reply.text : '', probes)
  if (!answers.ok) return run($, step(S, { type: 'quizGraded', ok: false, lost: 0 }))
  const grades = await gradeAll($, probes, answers.value)
  if (grades === null) return run($, step(S, { type: 'quizGraded', ok: false, lost: 0 }))
  cycle.answers = answers.value
  cycle.grades = grades
  cycle.quizMs = (await $.clock.now()) - started
  const lost = grades.filter((g) => g.verdict !== 'correct').length
  await run($, step(S, { type: 'quizGraded', ok: true, lost }))
}

async function doRestore($: any): Promise<void> {
  if (!cycle || !cycle.map) return run($, step(S, { type: 'restoreAdded', ok: false }))
  const dir = await cycleDir($)
  const note = gapNote(cycle.map, cycle.grades ?? [], dir + '/map.json')
  const redacted = await $.session.redact(note)
  const lost = (cycle.grades ?? []).filter((g) => g.verdict !== 'correct')
  // A "system" notice is never read by the model; the note must ride the next
  // turn, so it goes in as a user row, appended without starting a turn.
  const result = await $.session.append({
    message: {
      type: 'user',
      name: 'tidemark.restore',
      content: [{ type: 'text', text: redacted }],
      data: { n: cycle.n, lost: lost.map((g) => g.probe) },
    },
  })
  await run($, step(S, { type: 'restoreAdded', ok: !('deny' in result) }))
}

async function doAudit($: any): Promise<void> {
  if (!cycle) return
  const lost = (cycle.grades ?? [])
    .filter((g) => g.verdict !== 'correct')
    .map((g) => cycle!.kept.find((p) => p.id === g.probe))
    .filter((p): p is Probe => p !== undefined)
  const answers = await forkAnswers($, lost)
  const grades = answers === null ? [] : (await gradeAll($, lost, answers)) ?? []
  cycle.audit = auditOutcome(lost, grades)
  await run($, step(S, { type: 'audited' }))
}

// ---- record ----

async function cycleDir($: any): Promise<string> {
  const root = await $.session.root()
  const project = root.split('/').filter(Boolean).pop() ?? 'project'
  const session = await $.session.id()
  return recordDir(dataDir ?? '/tmp/tidemark-data', project, session, cycle?.n ?? 0)
}

async function doRecord($: any): Promise<void> {
  if (!cycle) return
  const dir = await cycleDir($)
  const version = await $.session.version()
  const model = await $.session.model()
  const grades = cycle.grades ?? []
  const sc = score(grades)
  const lost = grades.filter((g) => g.verdict !== 'correct').length
  const status = cycle.audit ? cycle.audit.status : cycle.measured ? 'RESTORED' : 'UNMEASURED'
  const receipt: Receipt = {
    n: cycle.n,
    status,
    score: sc,
    grades,
    answers: cycle.answers,
    audit: cycle.audit,
    versions: { claudeCode: version.version, model },
    usage: { before: cycle.before, after: cycle.after, quizInput: null },
    timings: { preparedMs: cycle.preparedMs, compactedMs: cycle.compactedMs, quizMs: cycle.quizMs },
    dropped: cycle.dropped,
  }
  const files = recordFiles(cycle.map ?? { entries: [], probes: [] }, cycle.kept, receipt)
  await $.fs.write(dir + '/map.json', await $.session.redact(files.mapJson))
  await $.fs.write(dir + '/probes.json', await $.session.redact(files.probesJson))
  await $.fs.write(dir + '/receipt.json', await $.session.redact(files.receiptJson))
  const scoresPath = dir.split('/').slice(0, -2).join('/') + '/scores.jsonl'
  let prior = ''
  try {
    prior = await $.fs.read(scoresPath)
  } catch {
    prior = ''
  }
  await $.fs.write(scoresPath, prior + scoreLine(receipt) + '\n')
  lastScore = sc.score
  $.ui.log(finalLine(sc, cycle.measured ? lost : 0))
}

// ---- the /tidemark command ----

async function runNow($: any): Promise<void> {
  await run($, step(S, { type: 'manual' }))
  if (S.phase === 'DUE') {
    // The moment was not quiet yet; wait for one instead of giving up.
    const deadline = Date.now() + 30000
    while (Date.now() < deadline && S.phase === 'DUE') {
      await feedQuiet($)
      await $.clock.sleep(300)
    }
  }
  if (S.phase === 'DUE') {
    $.ui.log('TIDEMARK: waiting for a quiet moment; the prompt box is not empty.')
  }
}

// ---- wiring ----

export const register: Register = (on) => {
  on('session.start', async ($: any, e: any, next: any) => {
    S = initialState()
    cycle = null
    cycleNo = 0
    lastScore = null
    pendingQuiz = false
    lastQuiet = ''
    try {
      dataDir = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA ?? null
    } catch {
      dataDir = null
    }
    await $.command.register({
      name: 'tidemark',
      description: 'Measure what the session still knows after compaction.',
      argumentHint: '[now]',
    })
    return next(e)
  })

  on('command.run', { command: 'tidemark' }, async ($: any, e: any) => {
    const args = String(e.args ?? '').trim()
    if (args === 'now') {
      void $.clock.sleep(500).then(() =>
        runNow($).catch((e: unknown) => $.ui.log('TIDEMARK: ' + String(e))),
      )
      return { text: 'TIDEMARK: preparing…' }
    }
    const score = lastScore === null ? 'no measured compaction yet' : 'last score ' + lastScore
    return { text: 'TIDEMARK: ' + S.phase + ', ' + score }
  })

  on('turn.complete', async ($: any, e: any, next: any) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    await run($, step(S, { type: 'turnEnded', reason: e.reason, fill: await fillOf($) }))
    if (e.reason !== 'answer') await run($, step(S, { type: 'stopped' }))
    await feedQuiet($)
    // The session can still report busy a moment after the turn ends; feed
    // quiet again once it has settled.
    await $.clock.sleep(700)
    await feedQuiet($)
    if (pendingQuiz && S.phase === 'QUIZ') {
      pendingQuiz = false
      await doQuiz($)
    }
    return result
  })

  on('prompt.submit', async ($: any, e: any, next: any) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    await run($, step(S, { type: 'promptSubmitted' }))
    return result
  })

  on('session.compact', async ($: any, e: any, next: any) => {
    // Our own $.session.compact() call arrives with trigger 'plugin'; only
    // compactions we did not start are foreign.
    if (e.agentId === undefined && e.trigger !== 'plugin') {
      await run($, step(S, { type: 'foreignCompaction' }))
    }
    return next(e)
  })

  on('session.end', async ($: any, e: any, next: any) => {
    if (abort) abort.abort()
    return next(e)
  })
}