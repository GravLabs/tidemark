// Event wiring: Claude Code events in, machine events through step(), actions
// out. No rules of its own — every decision lives in src/machine.ts.
import type { Register } from 'claude-code'

import { initialState, step } from '../src/machine'
import type { InternalState } from '../src/machine'
import type { Action, Grade, Probe, RestoreMap } from '../src/types'
import { NOT_SAID, mapPrompt, parseMap, validateProbes, hasRequired, quizPrompt, parseAnswers } from '../src/probes'
import { gradeExact, graderPrompt, parseGrades, score, isNotKnown, dropFailedBaseline, isStaleQuiz } from '../src/grade'
import { gapNote, finalLine, auditOutcome, restoreDeniedLine, plain, uncheckedEntries } from '../src/restore'
import { statusLine } from '../src/status'
import { compactionPoint } from '../src/point'
import { recordDir, recordFiles, scoreLine, projectFolder, oldCycles, CYCLE_FILES } from '../src/store'
import { versionNotice, otherPlugins, otherNotice } from '../src/notices'
import type { Receipt } from '../src/store'
import { usageLine, hash12, kindCounts, staleFiles, usageEnabled, PLUGIN_VERSION } from '../src/usage'

const COMPACT_INSTRUCTIONS =
  'Keep goals, decisions with reasons, rejected options, the next step, and open questions.'
const INTERRUPTED = 'interrupted'
const POLL_MS = 200
const STALE_FRACTION = 0.95
const STALE_LIMIT = 2
let budgetMs = 90000
let waitMs = 20000

type Cycle = {
  n: number
  map: RestoreMap | null
  kept: Probe[]
  dropped: { id: string; reason: string }[]
  /** Entries whose answer was never said, or not known before the compaction. */
  doubtful: Set<string>
  baseline: Grade[] | null
  baselineTokens: number | null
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
  stale: number
  restoreFailed: boolean
  late: boolean
  folder: string
  deadlineFired: boolean
  prepareRecorded: boolean
  /** How full the context was when it started, in percent of the compaction point. */
  fill: number | null
  /** How the cycle started: auto, asked or other_compaction. */
  startedBy: 'auto' | 'asked' | 'other_compaction'
  /** Why preparation failed, when it did. */
  whyNot: string | null
  /** Input, cached, cache-write and output tokens of our own requests this cycle. */
  tok: { input: number; cached: number; cacheWrite: number; output: number }
}

let S: InternalState = initialState()
let cycle: Cycle | null = null
let cycleNo = 0
let abort: AbortController | null = null
let dataDir: string | null = null
let lastScore: number | null = null
let pendingQuiz = false
let lastQuiet = ''
// True while the session.compact hook runs: a quiz action is deferred to the
// first turn that follows, because a fork inside the hook sees the old
// conversation.
let inHook = false
// The person's /tidemark now: 'asked' until its preparation starts, 'running' until that ends or is cancelled.
let request: 'none' | 'asked' | 'running' = 'none'
let loggedNoData = false
// The quiet wait that counts; a higher number has replaced or ended it.
let waitNo = 0
// Whether a compaction may start by itself: /tidemark off, kept across sessions.
let autoOn = true
// Usage recording: /tidemark usage off, kept across sessions; the session id
// and project path name the one file this session writes.
let usageOn = true
let usageSid = ''
let usageRoot = ''
// Why the quiet wait ended, set by whoever ends it; 'unknown' when nothing says.
let waitEndReason = 'unknown'
let waitStartedAt = 0
// True while a wait_start has no wait_end yet; leaving the wait clears it.
let waitOpen = false
// Who cancels a preparation, set by whoever ends it.
let prepareCancelBy = 'unknown'

// Status lines: the engine puts our name in front and cuts them at the width
// of the terminal, so the part that matters comes first and fits 80 columns.
const PREPARING = 'preparing to compact · Esc or typing cancels'

/** A new machine that keeps the person's on or off. */
function fresh(): InternalState {
  return step(initialState(), { type: 'auto', on: autoOn }).state as InternalState
}

// ---- small readers ----

async function fillOf($: any): Promise<number | null> {
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    const context = usage.context
    const tokens = context?.tokens ?? null
    const threshold = context?.breakdown?.autoCompactThreshold ?? null
    if (tokens === null || threshold === null || threshold <= 0) return null
    let percent: string | undefined
    try {
      percent = await $.env.get('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE')
    } catch {
      /* without it, the reported point is the best we have */
    }
    return (tokens / compactionPoint(threshold, percent)) * 100
  } catch {
    return null
  }
}

async function quietOf($: any): Promise<{ idle: boolean; draftEmpty: boolean }> {
  let idle = true
  try {
    // A dialog that waits for the person is not a quiet moment either.
    idle = ((await $.session.info()).state?.status ?? 'idle') === 'idle'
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
  // Why a running wait would end here: a full box is typing, anything else busy.
  if (S.waiting) waitEndReason = q.draftEmpty ? 'busy' : 'typing'
  if (S.phase === 'PREPARE' && S.origin === 'own') prepareCancelBy = q.draftEmpty ? 'busy' : 'typing'
  await run($, step(S, { type: 'quiet', idle: q.idle, draftEmpty: q.draftEmpty }))
}

function signalOf(mine: Cycle): AbortSignal | undefined {
  return abort?.signal
}

function totalTokens(usage: any): number {
  if (!usage) return 0
  return (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0)
}

function usageOf(usage: any): { input: number; cached: number; cacheWrite: number; output: number } {
  return {
    input: usage?.input_tokens ?? 0,
    cached: usage?.cache_read_input_tokens ?? 0,
    cacheWrite: usage?.cache_creation_input_tokens ?? 0,
    output: usage?.output_tokens ?? 0,
  }
}

/** Add a request's token use to the cycle's running total. */
function addTok(usage: any): void {
  if (cycle === null) return
  const u = usageOf(usage)
  cycle.tok.input += u.input
  cycle.tok.cached += u.cached
  cycle.tok.cacheWrite += u.cacheWrite
  cycle.tok.output += u.output
}

/**
 * One usage line, written without being awaited: usage never delays, changes
 * or breaks a cycle, and every error is swallowed. One file per session,
 * because $.fs has no append.
 */
// Writes are serialized so two lines of one session never lose each other;
// the chain never rejects, so a failed write cannot stop the next.
let usageChain: Promise<void> = Promise.resolve()

function emitUsage($: any, event: string, extra: Record<string, unknown>): void {
  if (!usageOn || dataDir === null || usageSid === '') return
  // /clear starts a new session id, so every line carries the id of the
  // session it belongs to, and the file is named by the hashed id. Asked now,
  // not when the write's turn comes: by then the session may have changed.
  const at = new Date().toISOString()
  const asked: Promise<string> = $.session.id().catch(() => usageSid)
  usageChain = usageChain.then(async () => {
    const sid = await asked
    const path = dataDir + '/usage/' + hash12(sid) + '.jsonl'
    let prior = ''
    try {
      prior = await $.fs.read(path)
    } catch {
      /* the first line of this session */
    }
    const base = {
      at,
      session: hash12(sid),
      project: hash12(usageRoot),
      pluginVersion: PLUGIN_VERSION,
      claudeCodeVersion: (await $.session.version()).version,
      model: await $.session.model(),
    }
    await $.fs.write(path, prior + usageLine(base, event, extra) + '\n')
  }).catch(() => {
    /* usage never breaks a cycle */
  })
}

// ---- the action executor ----

async function run($: any, result: { state: InternalState; actions: Action[] }): Promise<void> {
  S = result.state
  for (const action of result.actions) {
    if (action.type === 'wait') {
      // Not awaited: what ends the wait has to get through meanwhile.
      void quietWait($).catch(() => {
        /* the session ended while this waited */
      })
    } else if (action.type === 'cancelWait') {
      waitNo += 1
      $.ui.status(undefined)
      if (waitOpen) {
        emitUsage($, 'wait_end', {
          seconds: Math.max(0, Math.round(((await $.clock.now()) - waitStartedAt) / 1000)),
          why: waitEndReason,
        })
        waitOpen = false
      }
      waitEndReason = 'unknown'
    } else if (action.type === 'prepare') {
      if (request === 'asked') request = 'running'
      if (S.origin === 'own') $.ui.status(PREPARING)
      await doPrepare($)
    } else if (action.type === 'cancelPrepare') {
      $.ui.status(undefined)
      // The person who asked gets a lasting line; one who did not, a brief one.
      if (request === 'running') $.ui.log('cancelled.')
      else $.ui.toast('cancelled.')
      // A stopped preparation is recorded too: how often, and how.
      recordPrepare($, cycle, false, prepareCancelBy, await $.clock.now())
      prepareCancelBy = 'unknown'
      request = 'none'
      if (abort) abort.abort()
      abort = null
      cycleNo += 1
    } else if (action.type === 'compact') {
      $.ui.status(undefined)
      request = 'none'
      await doCompact($)
    } else if (action.type === 'letRun') {
      // The compaction already under way continues.
      $.ui.status(undefined)
      request = 'none'
    } else if (action.type === 'quiz') {
      if (inHook) pendingQuiz = true
      else await doQuiz($)
    } else if (action.type === 'restore') await doRestore($)
    else if (action.type === 'audit') await doAudit($)
    else if (action.type === 'giveUp') $.ui.log('compacting failed twice, so automatic starts have stopped. /tidemark on tries again.')
    else if (action.type === 'record') {
      await doRecord($)
      // Nothing else sends recorded: the cycle must close even if the write
      // failed, or the machine stays in COOL for good.
      await run($, step(S, { type: 'recorded', trigger: S.trigger }))
    }
  }
}

/** The one line that ends a preparation, whichever way it ends first. */
function recordPrepare($: any, mine: Cycle | null, ok: boolean, cancelledBy: string | null, now: number): void {
  if (mine === null || mine.prepareRecorded) return
  mine.prepareRecorded = true
  emitUsage($, 'prepare_end', {
    startedBy: mine.startedBy,
    fill: mine.fill,
    ok,
    whyNot: cancelledBy === null ? mine.whyNot : 'cancelled',
    ...(cancelledBy === null ? {} : { cancelledBy }),
    ms: mine.preparedMs ?? Math.max(0, now - mine.startedAt),
    entries: mine.map?.entries.length ?? 0,
    questions: mine.kept.length,
    dropped: mine.dropped.length,
  })
}

/** What the session owes when it ends or is cleared: one end line for whatever is open. */
async function closeUsage($: any): Promise<void> {
  await closeWait($, 'session_end')
  if (S.phase === 'PREPARE') recordPrepare($, cycle, false, 'session_end', await $.clock.now())
}

// A wait that dies with the session still owes its end line.
async function closeWait($: any, why: string): Promise<void> {
  if (!waitOpen) return
  waitOpen = false
  emitUsage($, 'wait_end', {
    seconds: Math.max(0, Math.round(((await $.clock.now()) - waitStartedAt) / 1000)),
    why,
  })
  waitEndReason = 'unknown'
}

// ---- the quiet wait before an automatic start ----

async function quietWait($: any): Promise<void> {
  waitNo += 1
  const my = waitNo
  waitStartedAt = await $.clock.now()
  waitEndReason = 'unknown'
  waitOpen = true
  emitUsage($, 'wait_start', { fill: S.fill })
  const end = waitStartedAt + waitMs
  while (waitNo === my) {
    const left = end - (await $.clock.now())
    if (left <= 0) break
    $.ui.status(
      'compacting in ' + Math.ceil(left / 1000) + ' s · Esc or typing cancels (context ' + Math.round(S.fill ?? 0) + '%)',
    )
    await $.clock.sleep(Math.min(POLL_MS, left))
    if (waitNo === my) await feedQuiet($)
  }
  if (waitNo === my) {
    if (waitOpen) {
      emitUsage($, 'wait_end', {
        seconds: Math.max(0, Math.round(((await $.clock.now()) - waitStartedAt) / 1000)),
        why: 'ran',
      })
      waitOpen = false
    }
    waitEndReason = 'unknown'
    await run($, step(S, { type: 'waited' }))
  }
}

// ---- prepare ----

async function forkAsk($: any, prompt: string, signal?: AbortSignal): Promise<{ text: string; tokens: number } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal?.aborted) return null
    const r = await $.model.fork({ prompt }, { signal })
    // A cancel that lands while the fork runs must not send the next fork.
    if (signal?.aborted) return null
    if (!r.isAnswered && r.reason === 'aborted') {
      // Interrupted, but not by us: most likely an Esc that this hook answered
      // too late, for which the engine allows 50 ms. Stop as if we had heard
      // it. Going on would compact against the person's wish.
      if (S.phase === 'PREPARE' && S.origin === 'own') {
        prepareCancelBy = 'esc'
        await run($, step(S, { type: 'stopped' }))
      }
      // Asking again would only be interrupted again, or ignore the person.
      throw new Error(INTERRUPTED)
    }
    if (r.isAnswered) {
      addTok(r.usage)
      return { text: r.text, tokens: totalTokens(r.usage), usage: r.usage }
    }
  }
  return null
}

async function forkAnswers($: any, probes: Probe[], signal?: AbortSignal): Promise<{ answers: Record<string, string>; tokens: number } | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await forkAsk($, quizPrompt(probes), signal)
    if (r === null) continue
    const a = parseAnswers(r.text, probes)
    if (a.ok) return { answers: a.value, tokens: r.tokens }
  }
  return null
}

async function gradeAll($: any, probes: Probe[], answers: Record<string, string>, signal?: AbortSignal): Promise<Grade[] | null> {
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
    let parsed: Grade[] | null = null
    for (let attempt = 0; attempt < 2 && parsed === null; attempt++) {
      const r = await $.model.complete({ model: await $.session.model(), prompt: graderPrompt(items) }, { signal })
      addTok(r.usage)
      const g = parseGrades(r.isAnswered ? r.text : '', items.map((i) => i.id))
      if (g.ok) parsed = g.value
    }
    if (parsed === null) return null
    grades = [...fixed, ...parsed]
  }
  return grades
}

async function watchDraft($: any, my: number): Promise<void> {
  // As long as the preparation runs: typing has to cancel it to the end.
  while (cycleNo === my && S.phase === 'PREPARE') {
    await feedQuiet($)
    await $.clock.sleep(POLL_MS)
  }
}

async function doPrepare($: any): Promise<void> {
  cycleNo += 1
  const my = cycleNo
  const mine: Cycle = {
    n: my, map: null, kept: [], dropped: [], doubtful: new Set(), baseline: null, baselineTokens: null, before: null, after: null,
    startedAt: await $.clock.now(), preparedMs: null, compactedMs: null, quizMs: null,
    answers: {}, grades: null, audit: null, measured: false, stale: 0,
    restoreFailed: false, late: false, folder: '', deadlineFired: false, prepareRecorded: false, fill: S.fill,
    startedBy: request === 'asked' || request === 'running' ? 'asked' : S.origin === 'foreign' ? 'other_compaction' : 'auto',
    whyNot: null,
    tok: { input: 0, cached: 0, cacheWrite: 0, output: 0 },
  }
  cycle = mine
  mine.folder = new Date(mine.startedAt).toISOString().replace(/[:.]/g, '-')
  // A new cycle ends the old one's requests: nothing would use the replies.
  abort?.abort()
  abort = new AbortController()
  const signal = abort.signal
  // One deadline per preparation: after it the forks are aborted and the
  // cycle ends unmeasured, for our own and foreign compactions alike.
  void (async () => {
    await $.clock.sleep(budgetMs)
    if (cycle === mine && S.phase === 'PREPARE') {
      mine.deadlineFired = true
      mine.whyNot = 'timeout'
      abort?.abort()
      await finishPrepared($, my, false)
    }
  })().catch(() => {
    /* the session ended while this waited */
  })
  void watchDraft($, my).catch(() => {
    /* the same */
  })

  try {
    // The one retry serves both a reply that does not parse and a set that
    // fails hasRequired; the problem text names what was wrong.
    let map: RestoreMap | null = null
    let validated: { kept: Probe[]; dropped: { id: string; reason: string }[] } | null = null
    let problem: string | undefined
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await forkAsk($, mapPrompt(problem), signal)
      const parsed = reply === null ? { ok: false as const, error: 'no reply' } : parseMap(reply.text)
      if (!parsed.ok) {
        mine.whyNot = reply === null ? 'no_reply' : 'unreadable_map'
        problem = 'The first reply did not parse: ' + parsed.error + '. Send the whole map again as JSON only.'
        continue
      }
      const conversation = JSON.stringify(await $.session.messages({ as: 'api' }))
      const v = validateProbes(parsed.value, conversation)
      if (!hasRequired(v.kept)) {
        const kinds = new Set(v.kept.map((p) => p.kind))
        const missing = !kinds.has('goal') ? 'no goal probe' : !kinds.has('next_step') ? 'no next_step probe' : null
        const reason = missing ?? 'only ' + v.kept.length + ' probes, fewer than 4'
        mine.whyNot = 'missing_questions'
        problem = 'The first reply left out ' + reason + '. Send the whole map again as JSON only.'
        continue
      }
      map = parsed.value
      validated = v
      break
    }
    if (map === null || validated === null || cycle !== mine) return finishPrepared($, my, false)
    cycle.map = map
    cycle.kept = validated.kept
    cycle.dropped = validated.dropped

    const baseline = await forkAnswers($, validated.kept, signal)
    if (baseline === null || cycle !== mine) {
      if (baseline === null) mine.whyNot = 'no_reply'
      return finishPrepared($, my, false)
    }
    cycle.answers = baseline.answers
    cycle.baselineTokens = baseline.tokens
    const grades = await gradeAll($, validated.kept, baseline.answers, signal)
    if (grades === null || cycle !== mine) {
      if (grades === null) mine.whyNot = 'no_reply'
      return finishPrepared($, my, false)
    }
    cycle.baseline = grades
    const kept = dropFailedBaseline(validated.kept, grades)
    cycle.kept = kept
    const good = new Set(kept.map((p) => p.id))
    const neverSaid = new Set(validated.dropped.filter((d) => d.reason === NOT_SAID).map((d) => d.id))
    const asked = new Set(validated.kept.map((p) => p.id))
    cycle.doubtful = new Set(
      map.probes.filter((p) => neverSaid.has(p.id) || (asked.has(p.id) && !good.has(p.id))).map((p) => p.entry),
    )
    // The map must carry a goal and a next_step; the baseline only has to
    // leave at least four probes of any kind, so one partly right answer
    // about the goal no longer voids the whole measurement.
    cycle.measured = hasRequired(validated.kept) && kept.length >= 4
    if (!cycle.measured) mine.whyNot = 'too_few_after_baseline'
    cycle.preparedMs = (await $.clock.now()) - cycle.startedAt
    return finishPrepared($, my, cycle.measured)
  } catch (err) {
    // An aborted fork rejects; the deadline killer already sent prepared
    // false when it aborted, any other abort must still end the cycle.
    if (!signal.aborted || !mine.deadlineFired) {
      if (signal.aborted) mine.whyNot = 'cancelled'
      else mine.whyNot = err instanceof Error && err.message === INTERRUPTED ? 'interrupted' : 'error'
      return finishPrepared($, my, false)
    }
  }
}

async function finishPrepared($: any, my: number, ok: boolean): Promise<void> {
  if (cycleNo !== my) return
  recordPrepare($, cycle, ok, null, await $.clock.now())
  await run($, step(S, { type: 'prepared', ok }))
}

// ---- compact, quiz, restore, audit ----

async function doCompact($: any): Promise<void> {
  const mine = cycle
  const started = await $.clock.now()
  try {
    const result = await $.session.compact({ instructions: COMPACT_INSTRUCTIONS })
    if (cycle !== mine) return
    if (mine) {
      mine.compactedMs = (await $.clock.now()) - started
      if (!('skip' in result)) {
        mine.before = result.tokensBefore ?? null
        mine.after = result.tokensAfter ?? null
      }
      emitUsage($, 'compact_end', {
        startedBy: mine.startedBy,
        ok: !('skip' in result),
        tokensBefore: mine.before,
        tokensAfter: mine.after,
        ms: mine.compactedMs,
      })
    }
    await run($, step(S, { type: 'compacted', ok: !('skip' in result) }))
  } catch {
    if (cycle !== mine) return
    if (mine) {
      emitUsage($, 'compact_end', {
        startedBy: mine.startedBy,
        ok: false,
        tokensBefore: null,
        tokensAfter: null,
        ms: (await $.clock.now()) - started,
      })
    }
    await run($, step(S, { type: 'compacted', ok: false }))
  }
}

async function doQuiz($: any): Promise<void> {
  const mine = cycle
  if (mine === null) return
  const probes = mine.kept
  const started = await $.clock.now()
  const quizEnd = (ok: boolean, grades: Grade[] | null): void => {
    const sc = score(grades ?? [])
    emitUsage($, 'quiz_end', {
      ok,
      score: sc.score,
      correct: sc.correct,
      partial: sc.partial,
      wrong: sc.wrong,
      missed: sc.missed,
      byKind: kindCounts(grades ?? [], probes),
      late: mine.late,
      ms: mine.quizMs,
    })
  }
  try {
    const reply = await forkAsk($, quizPrompt(probes), signalOf(mine))
    if (cycle !== mine) return
    if (reply === null) {
      quizEnd(false, null)
      return run($, step(S, { type: 'quizGraded', ok: false, lost: 0 }))
    }
    // Compare forks with forks: the quiz is stale when it used at least the
    // baseline quiz's input tokens, because tools and system text inflate the
    // post-compaction size.
    if (isStaleQuiz(reply.tokens, mine.baselineTokens)) {
      mine.stale += 1
      if (mine.stale >= STALE_LIMIT) return run($, step(S, { type: 'quizGraded', ok: false, lost: 0 }))
      pendingQuiz = true
      return
    }
    const answers = parseAnswers(reply.text, probes)
    if (!answers.ok) {
      quizEnd(false, null)
      return run($, step(S, { type: 'quizGraded', ok: false, lost: 0 }))
    }
    const grades = await gradeAll($, probes, answers.value, signalOf(mine))
    if (cycle !== mine) return
    if (grades === null) {
      quizEnd(false, null)
      return run($, step(S, { type: 'quizGraded', ok: false, lost: 0 }))
    }
    mine.answers = answers.value
    mine.grades = grades
    mine.quizMs = (await $.clock.now()) - started
    const lost = grades.filter((g) => g.verdict !== 'correct').length
    // The person sees the result as soon as the quiz is graded, and the
    // command shows it from then on, not after the audit.
    lastScore = score(grades).score
    // With something lost, the line waits until it has been put back.
    if (lost === 0) $.ui.log(finalLine(score(grades), 0))
    quizEnd(true, grades)
    await run($, step(S, { type: 'quizGraded', ok: true, lost }))
  } catch {
    if (cycle !== mine) return
    quizEnd(false, null)
    await run($, step(S, { type: 'quizGraded', ok: false, lost: 0 }))
  }
}

/** A data folder that cannot be written counts as no data folder. */
async function ensureDataDir($: any): Promise<void> {
  if (dataDir === null) return
  try {
    await $.fs.write(dataDir + '/.tidemark-probe', '1')
  } catch {
    dataDir = null
  }
}

async function doRestore($: any): Promise<void> {
  await ensureDataDir($)
  const mine = cycle
  if (mine === null || mine.map === null) return run($, step(S, { type: 'restoreAdded', ok: false }))
  try {
    const lost = (mine.grades ?? []).filter((g) => g.verdict !== 'correct')
    // The map and probes are on disk before the note, because the note
    // points to map.json; the receipt starts UNCHECKED and the audit updates
    // it, so closing the session cannot lose the score.
    // The repair matters more than the record: a disk error must not stop it.
    let dir: string | null = null
    if (dataDir !== null) {
      try {
        dir = await writeCycleFiles($, mine, lost.length > 0 ? 'UNCHECKED' : 'KEPT')
      } catch {
        /* no path in the note, then */
      }
    }
    // Entries the map holds but no kept probe tests cannot be checked; when
    // something was lost they ride the note too, uncounted and unaudited.
    const unchecked = uncheckedEntries(mine.map, mine.kept, mine.doubtful)
    const note = gapNote(mine.map, mine.grades ?? [], dir === null ? '' : dir + '/map.json', unchecked)
    const redacted = await $.session.redact(note)
    if (cycle !== mine) return
    // A "system" notice is never read by the model; the note must ride the
    // next turn, so it goes in as a user row, appended without starting one.
    const result = await $.session.append({
      message: {
        type: 'user',
        name: 'tidemark.restore',
        content: [{ type: 'text', text: redacted }],
        data: { n: mine.n, lost: lost.map((g) => g.probe) },
      },
    })
    if (cycle !== mine) return
    if ('deny' in result) {
      mine.restoreFailed = true
      // The person is told once, and never "Put back" when it did not happen.
      $.ui.log(restoreDeniedLine(score(mine.grades ?? [])))
    } else if (lost.length > 0) {
      // The line waits for the append so it never claims a restore that failed.
      $.ui.log(finalLine(score(mine.grades ?? []), lost.length))
    }
    emitUsage($, 'restore_end', {
      ok: !('deny' in result),
      putBack: 'deny' in result ? 0 : lost.length,
      unchecked: unchecked.length,
    })
    await run($, step(S, { type: 'restoreAdded', ok: !('deny' in result) }))
  } catch {
    if (cycle !== mine) return
    mine.restoreFailed = true
    $.ui.log(restoreDeniedLine(score(mine.grades ?? [])))
    emitUsage($, 'restore_end', { ok: false, putBack: 0, unchecked: 0 })
    await run($, step(S, { type: 'restoreAdded', ok: false }))
  }
}

async function doAudit($: any): Promise<void> {
  const mine = cycle
  if (mine === null) return
  try {
    const lost = (mine.grades ?? [])
      .filter((g) => g.verdict !== 'correct')
      .map((g) => mine.kept.find((p) => p.id === g.probe))
      .filter((p): p is Probe => p !== undefined)
    const answers = await forkAnswers($, lost, signalOf(mine))
    const grades = answers === null ? [] : (await gradeAll($, lost, answers.answers, signalOf(mine))) ?? []
    if (cycle !== mine) return
    mine.audit = auditOutcome(lost, grades)
    emitUsage($, 'audit_end', {
      passed: mine.audit.status === 'RESTORED',
      stillMissing: mine.audit.missing.length,
    })
    if (dataDir !== null) {
      await updateReceipt($, mine, mine.audit.status)
    }
    if (mine.audit.status === 'PARTIAL') {
      const names = mine.audit.missing
        .map((id) => plain(mine.map?.probes.find((p) => p.id === id)?.expected ?? id, 80))
        .join(', ')
      $.ui.log(await $.session.redact('still missing: ' + names + '.'))
    }
    await run($, step(S, { type: 'audited' }))
  } catch {
    if (cycle !== mine) return
    emitUsage($, 'audit_end', { passed: false, stillMissing: null })
    await run($, step(S, { type: 'audited' }))
  }
}

// ---- record ----

async function cycleDir($: any): Promise<string> {
  const project = projectFolder(await $.session.root())
  const session = await $.session.id()
  return recordDir(dataDir ?? '', project, session, cycle?.folder ?? '0')
}

/** The one receipt builder; both writers use it so the two never drift. */
async function buildReceipt($: any, mine: Cycle, status: Receipt['status']): Promise<Receipt> {
  const version = await $.session.version()
  const model = await $.session.model()
  const grades = mine.grades ?? []
  return {
    n: mine.n,
    status,
    score: score(grades),
    grades,
    answers: mine.answers,
    audit: mine.audit,
    versions: { claudeCode: version.version, model },
    usage: { before: mine.before, after: mine.after, quizInput: null },
    timings: { preparedMs: mine.preparedMs, compactedMs: mine.compactedMs, quizMs: mine.quizMs },
    dropped: mine.dropped,
    late: mine.late,
  }
}

/**
 * A value with every text in it redacted. Before it becomes JSON, never after:
 * in JSON a line break is the letters \\n, and a key right behind one is no
 * longer recognized.
 */
async function redacted<T>($: any, value: T): Promise<T> {
  if (typeof value === 'string') return (await $.session.redact(value)) as T
  if (Array.isArray(value)) return (await Promise.all(value.map((v) => redacted($, v)))) as T
  if (typeof value !== 'object' || value === null) return value
  const pairs = await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await redacted($, v)] as const))
  return Object.fromEntries(pairs) as T
}

/** Write map.json and probes.json and a receipt at the given status. */
async function writeCycleFiles($: any, mine: Cycle, status: Receipt['status']): Promise<string> {
  const dir = await cycleDir($)
  const files = recordFiles(
    await redacted($, mine.map ?? { entries: [], probes: [] }),
    await redacted($, mine.kept),
    await redacted($, await buildReceipt($, mine, status)),
  )
  await $.fs.write(dir + '/map.json', files.mapJson)
  await $.fs.write(dir + '/probes.json', files.probesJson)
  await $.fs.write(dir + '/receipt.json', files.receiptJson)
  return dir
}

/**
 * Add a line to a file other sessions of this project may be adding to as
 * well. $.fs has no append, so write only while nobody else has written.
 */
async function addLine($: any, path: string, line: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    let version = 0
    let prior = ''
    try {
      version = (await $.fs.stat(path)).version
      prior = await $.fs.read(path)
    } catch {
      /* the first line */
    }
    if ((await $.fs.write(path, prior + line + '\n', { ifVersion: version })).isSet) return
  }
}

/** Rewrite the receipt with the final status after the audit. */
async function updateReceipt($: any, mine: Cycle, status: Receipt['status']): Promise<void> {
  const dir = await cycleDir($)
  const receipt = await redacted($, await buildReceipt($, mine, status))
  await $.fs.write(dir + '/receipt.json', JSON.stringify(receipt, null, 2))
}

async function doRecord($: any): Promise<void> {
  await ensureDataDir($)
  const mine = cycle
  if (mine === null) return
  try {
    if (dataDir === null) {
      if (!loggedNoData) {
        loggedNoData = true
        $.ui.log('no plugin data folder; nothing was saved.')
      }
      lastScore = null
      return
    }
    const grades = mine.grades ?? []
    const sc = score(grades)
    const lost = grades.filter((g) => g.verdict !== 'correct').length
    emitUsage($, 'tokens', { input: mine.tok.input, cached: mine.tok.cached, cacheWrite: mine.tok.cacheWrite, output: mine.tok.output })
    // The status never claims more than we know: the score comes from the
    // record action's grades, not from the cycle's own opinion.
    let status: Receipt['status']
    if (sc.score === null) status = 'UNMEASURED'
    else if (mine.restoreFailed) status = 'PARTIAL'
    else if (mine.audit) status = mine.audit.status
    else if (lost > 0) status = 'UNCHECKED'
    else status = 'KEPT'
    const dir = await writeCycleFiles($, mine, status)
    const scoresPath = dir.split('/').slice(0, -2).join('/') + '/scores.jsonl'
    const line = scoreLine(await buildReceipt($, mine, status))
    await addLine($, scoresPath, line).catch(() => {
      /* the receipt has the score as well */
    })
    lastScore = sc.score
    if (sc.score === null) $.ui.log(finalLine(null, 0))
    // Not awaited: tidying up never holds a cycle.
    void deleteOld($, dir.split('/').slice(0, -2).join('/')).catch(() => {
      /* next time */
    })
  } catch {
    /* the recorded event still closes the cycle */
  }
}

/**
 * Keep the newest cycles of a project and delete the rest. Only files we
 * write, by name, and then folders that are empty: $.fs.remove refuses others.
 */
async function deleteOld($: any, projectDir: string): Promise<void> {
  const cycles: { session: string; folder: string }[] = []
  for (const s of await $.fs.list(projectDir)) {
    if (s.kind !== 'dir' || s.isLink) continue
    for (const c of await $.fs.list(projectDir + '/' + s.name)) {
      if (c.kind === 'dir' && !c.isLink) cycles.push({ session: s.name, folder: c.name })
    }
  }
  for (const old of oldCycles(cycles)) {
    const session = projectDir + '/' + old.session
    for (const path of [...CYCLE_FILES.map((f) => session + '/' + old.folder + '/' + f), session + '/' + old.folder, session]) {
      try {
        await $.fs.remove(path)
      } catch {
        /* already gone, or a folder that still holds something */
      }
    }
  }
}

// ---- what to tell at the start ----

/** Each notice once: again only when the release or the other plugins change. */
async function notices($: any): Promise<void> {
  const tell = async (key: string, value: string, line: string | null): Promise<void> => {
    if (line === null || (await $.store.get(key)) === value) return
    await $.store.set(key, value)
    $.ui.log(line)
  }
  const { version } = await $.session.version()
  await tell('toldVersion', version, versionNotice(version))
  const others = otherPlugins(await $.settings.read({ key: 'enabledPlugins' }))
  await tell('toldOthers', others.join(), otherNotice(others))
}

// ---- the /tidemark command ----

async function runNow($: any): Promise<void> {
  request = 'asked'
  if (S.waiting) waitEndReason = 'asked'
  // Send the current quiet state first, so a session that is already quiet
  // does not wait for the next turn.
  await feedQuiet($)
  if (request === 'asked') await run($, step(S, { type: 'manual' }))
  // run() returns only when the preparation is over, so whether it started is
  // kept in `request`, not read from the phase: a cancelled run must not
  // start again by itself.
  const deadline = Date.now() + 30000
  while (request === 'asked' && S.phase === 'DUE' && Date.now() < deadline) {
    await $.clock.sleep(300)
    await feedQuiet($)
    const q = await quietOf($)
    if (request === 'asked' && S.phase === 'DUE' && q.idle && q.draftEmpty) await run($, step(S, { type: 'manual' }))
  }
  if (request !== 'asked') return
  request = 'none'
  const q = await quietOf($)
  const reason = !q.idle ? 'the session is busy' : !q.draftEmpty ? 'the prompt box is not empty' : 'a cycle is still finishing'
  $.ui.log('not started: ' + reason + '.')
}

async function afterTurn($: any, e: any): Promise<void> {
  try {
    if (S.waiting && e.reason !== 'answer') waitEndReason = 'esc'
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
  } catch (err) {
    $.ui.log('something went wrong: ' + String(err))
  }
}

// ---- wiring ----

export const register: Register = (on, options: any) => {
  budgetMs = Number(options?.prepareBudgetMs) > 0 ? Number(options.prepareBudgetMs) : 90000
  waitMs = Number(options?.quietWaitMs) > 0 ? Number(options.quietWaitMs) : 20000
  usageOn = options?.usageLog !== false
  on('session.start', async ($: any, e: any, next: any) => {
    try {
      autoOn = (await $.store.get('auto')) !== false
    } catch {
      autoOn = true
    }
    // With nobody at the prompt there is nobody to tell.
    if (e.isInteractive === false) autoOn = false
    S = fresh()
    cycle = null
    cycleNo = 0
    lastScore = null
    pendingQuiz = false
    lastQuiet = ''
    try {
      const d = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
      dataDir = d ? d : null
    } catch {
      dataDir = null
    }
    await $.command.register({
      name: 'tidemark',
      description: 'Measure what the session still knows after compaction.',
      argumentHint: '[now | on | off | usage [on|off]]',
    })
    const result = await next(e)
    if (e.isInteractive !== false) {
      void notices($).catch(() => {
        /* a notice is never worth an error */
      })
    }
    // Usage setup happens after the session is up and is not awaited: the
    // session must not start later because of it.
    void (async () => {
      // The plugin setting decides when nothing is saved; a saved choice wins.
      let setting = options?.usageLog !== false
      try {
        const listed: any = await $.config.list()
        if (listed && typeof listed.usageLog === 'boolean') setting = listed.usageLog
      } catch {
        /* the plugin setting stands */
      }
      try {
        usageOn = usageEnabled(setting, await $.store.get('usage'))
      } catch {
        usageOn = setting
      }
      usageSid = ''
      usageRoot = ''
      try {
        usageSid = await $.session.id()
      } catch {
        /* no id, no usage file */
      }
      try {
        usageRoot = await $.session.root()
      } catch {
        /* unknown project */
      }
      if (dataDir !== null && usageSid !== '') {
        try {
          const dir = dataDir + '/usage'
          const listed: any[] = await $.fs.list(dir)
          const names = listed.map((e) => (typeof e === 'string' ? e : e?.name)).filter((n): n is string => typeof n === 'string')
          const mtimes = new Map<string, number | null>()
          for (const name of names) {
            try {
              const st: any = await $.fs.stat(dir + '/' + name)
              mtimes.set(name, st?.mtimeMs ?? (st?.mtime ? new Date(st.mtime).getTime() : null))
            } catch {
              mtimes.set(name, null)
            }
          }
          const old = staleFiles(names, (name) => mtimes.get(name) ?? null, Date.now())
          for (const name of old) await $.fs.remove(dir + '/' + name)
        } catch {
          /* no folder yet */
        }
      }
      // The compaction point in tokens, and whether a percentage is set.
      let point: number | null = null
      let percentSet = false
      try {
        const usage = await $.session.usage({ breakdown: 'summary' })
        const threshold = usage.context?.breakdown?.autoCompactThreshold ?? null
        if (threshold !== null && threshold > 0) {
          let percent: string | undefined
          try {
            percent = await $.env.get('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE')
            percentSet = percent !== undefined && percent !== null && percent !== ''
          } catch {
            /* without it, the reported point is the best we have */
          }
          point = compactionPoint(threshold, percent)
        }
      } catch {
        /* unknown point */
      }
      emitUsage($, 'session_start', { auto: autoOn, compactionPoint: point, percentSet })
    })().catch(() => {
      /* usage never breaks a session start */
    })
    return result
  })

  on('command.run', { command: 'tidemark' }, async ($: any, e: any) => {
    const args = String(e.args ?? '').trim()
    if (args === 'now') {
      void $.clock.sleep(500).then(() =>
        runNow($).catch((err: unknown) => $.ui.log('something went wrong: ' + String(err))),
      )
      return { text: 'preparing…' }
    }
    if (args === 'on' || args === 'off') {
      autoOn = args === 'on'
      if (S.waiting) waitEndReason = 'off'
      let kept = true
      try {
        await $.store.set('auto', autoOn)
      } catch {
        kept = false
      }
      // Not awaited: switching on can start a wait.
      void run($, step(S, { type: 'auto', on: autoOn }))
      return {
        text:
          (autoOn
            ? 'on. It compacts by itself at a quiet moment when the context fills up.'
            : 'off. It does nothing by itself; /tidemark now still works.') + (kept ? '' : ' Only for this session: the setting could not be saved.'),
      }
    }
    if (args === 'usage' || args === 'usage on' || args === 'usage off') {
      const sub = args.slice('usage'.length).trim()
      if (sub === 'on' || sub === 'off') {
        usageOn = sub === 'on'
        let kept = true
        try {
          await $.store.set('usage', usageOn)
        } catch {
          kept = false
        }
        return {
          text:
            'usage logging ' + sub + '.' +
            (kept ? '' : ' Only for this session: the setting could not be saved.'),
        }
      }
      // Status: on or off, where the files are, and a three-line summary.
      let sid = usageSid
      try {
        sid = await $.session.id()
      } catch {
        /* keep the id from session start */
      }
      const path = dataDir === null || sid === '' ? null : dataDir + '/usage/' + hash12(sid) + '.jsonl'
      let cycles = 0
      let scoreLineText = 'no measured compaction yet'
      let lastEvent = 'nothing recorded'
      if (path !== null) {
        try {
          for (const line of (await $.fs.read(path)).split('\n')) {
            if (line.trim() === '') continue
            try {
              const o = JSON.parse(line)
              lastEvent = String(o.event ?? 'unknown')
              if (o.event === 'prepare_end') cycles += 1
              if (o.event === 'quiz_end' && typeof o.score === 'number') scoreLineText = 'last score ' + o.score + ' of 100'
            } catch {
              /* skip a broken line */
            }
          }
        } catch {
          /* nothing recorded yet */
        }
      }
      return {
        text:
          'usage logging ' + (usageOn ? 'on' : 'off') + '. Files: ' + (path ?? 'no plugin data folder') + '.\n' +
          cycles + (cycles === 1 ? ' cycle' : ' cycles') + ' recorded this session.\n' +
          scoreLineText + '. Last event: ' + lastEvent + '.',
      }
    }
    const fill = await fillOf($)
    return { text: statusLine(S.phase, fill, lastScore, S.waiting, autoOn) }
  })

  on('turn.complete', async ($: any, e: any, next: any) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    // The person's turn ends at once; the machine work happens after.
    void afterTurn($, e)
    return result
  })

  on('prompt.submit', async ($: any, e: any, next: any) => {
    // Tell the machine before next, so a new prompt cancels preparation at
    // once.
    if (e.agentId === undefined) {
      // The machine now counts the session as busy, so the next quiet reading
      // is news even if it looks like the last one.
      lastQuiet = ''
      if (S.waiting) waitEndReason = 'prompt'
      if (S.phase === 'PREPARE' && S.origin === 'own') prepareCancelBy = 'prompt'
      await run($, step(S, { type: 'promptSubmitted' }))
    }
    return next(e)
  })

  on('session.compact', async ($: any, e: any, next: any) => {
    // A precompute is not a compaction yet, and agents' own compactions are
    // not ours to manage.
    if (e.agentId !== undefined || e.trigger === 'precompute') return next(e)
    // Switched off, we leave it alone, unless a cycle of ours is under way.
    if (!autoOn && (S.phase === 'WATCH' || S.phase === 'DUE' || S.phase === 'COOL')) return next(e)
    inHook = true
    if (S.waiting) waitEndReason = 'other_compaction'
    try {
      await run($, step(S, { type: 'foreignCompaction' }))
      // If the machine is in PREPARE, wait until it says letRun (or leaves
      // PREPARE). The preparation ends itself at the budget; the extra second
      // is for a session where that failed.
      const deadline = Date.now() + budgetMs + 1000
      while (S.phase === 'PREPARE' && Date.now() < deadline) await $.clock.sleep(100)
    } catch {
      /* the compaction runs either way */
    }
    const compactStart = await $.clock.now()
    let result: any
    try {
      result = await next(e)
    } catch {
      if (cycle) {
        emitUsage($, 'compact_end', {
          startedBy: cycle.startedBy,
          ok: false,
          tokensBefore: null,
          tokensAfter: null,
          ms: (await $.clock.now()) - compactStart,
        })
      }
      await run($, step(S, { type: 'compacted', ok: false }))
      inHook = false
      return { skip: 'compaction failed' }
    }
    if (cycle) {
      // A typed or automatic compaction must fill compactedMs too, or the
      // tool.call guard never sees it and late stays false.
      cycle.compactedMs = (await $.clock.now()) - compactStart
      if (!('skip' in result)) {
        cycle.before = result.tokensBefore ?? null
        cycle.after = result.tokensAfter ?? null
      }
      emitUsage($, 'compact_end', {
        startedBy: cycle.startedBy,
        ok: !('skip' in result),
        tokensBefore: cycle.before,
        tokensAfter: cycle.after,
        ms: cycle.compactedMs,
      })
    }
    // No quiz inside the hook: a fork there still sees the old conversation.
    await run($, step(S, { type: 'compacted', ok: !('skip' in result) }))
    inHook = false
    return result
  })

  // A terminal raises session.stop for Esc only while a turn runs, and we work
  // between turns. So listen for the key itself, and take it only while there
  // is something of ours to cancel. Not awaited: a key waits 50 ms at most.
  on('ui.key', { component: 'Prompt', key: 'escape' }, ($: any, e: any, next: any) => {
    if (!S.waiting && (S.phase !== 'PREPARE' || S.origin !== 'own')) return next(e)
    if (S.waiting) waitEndReason = 'esc'
    if (S.phase === 'PREPARE' && S.origin === 'own') prepareCancelBy = 'esc'
    void run($, step(S, { type: 'stopped' }))
    return {}
  })

  on('session.stop', async ($: any, e: any, next: any) => {
    // The person pressed Stop: Esc during a reply, or Stop in an app.
    if (S.waiting) waitEndReason = 'esc'
    if (S.phase === 'PREPARE' && S.origin === 'own') prepareCancelBy = 'esc'
    await run($, step(S, { type: 'stopped' }))
    return next(e)
  })

  on('session.load', async ($: any, e: any, next: any) => {
    // Before the reset, while it is still known what was open.
    await closeUsage($)
    if (abort) abort.abort()
    abort = null
    cycleNo += 1
    waitNo += 1
    $.ui.status(undefined)
    S = fresh()
    cycle = null
    pendingQuiz = false
    request = 'none'
    lastQuiet = ''
    return next(e)
  })

  on('tool.call', async ($: any, e: any, next: any) => {
    if (e.agentId === undefined && cycle && cycle.compactedMs !== null && cycle.grades === null) {
      cycle.late = true
    }
    return next(e)
  })

  on('session.end', async ($: any, e: any, next: any) => {
    // Before the reset, while it is still known what was open.
    await closeUsage($)
    if (abort) abort.abort()
    abort = null
    cycleNo += 1
    waitNo += 1
    $.ui.status(undefined)
    S = fresh()
    cycle = null
    pendingQuiz = false
    request = 'none'
    lastQuiet = ''
    return next(e)
  })
}
