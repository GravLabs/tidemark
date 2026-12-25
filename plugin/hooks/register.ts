// Event wiring: Claude Code events in, machine events through step(), actions
// out. No rules of its own — every decision lives in src/machine.ts.
import type { Register } from 'claude-code'

import { initialState, step } from '../src/machine'
import { ActionType, EndedBy, EventType, GradeBy, Kind, Origin, Phase, StartedBy, Status, TurnEnd, UsageEvent, Verdict, WhyNot, type Action, type Dropped, type Event, type Grade, type Probe, type RestoreMap, type State, type Step } from '../src/types'
import { mapPrompt, parseMap, validateProbes, hasRequired, quizPrompt, parseAnswers } from '../src/probes'
import { lostOf, gradeExact, graderPrompt, parseGrades, score, isNotKnown, dropFailedBaseline, isStaleQuiz } from '../src/grade'
import { gapNote, finalLine, auditOutcome, restoreDeniedLine, plain, uncheckedEntries } from '../src/restore'
import { statusLine } from '../src/status'
import { compactionPoint } from '../src/point'
import { compactInstructions } from '../src/instructions'
import { findingsPrompt, lostFindings, parseFindings, usableFindings } from '../src/findings'
import { recordDir, recordFiles, scoreLine, projectFolder, oldCycles, CYCLE_FILES } from '../src/store'
import { versionNotice, otherPlugins, otherNotice } from '../src/notices'
import type { Receipt } from '../src/store'
import { usageLine, hash12, kindCounts, staleFiles, usageEnabled, usagePath, usageSummary, PLUGIN_VERSION } from '../src/usage'

/** A request that came back cut off, though we did not stop it. */
class Interrupted extends Error {}
/** How long a finished preparation waits for the small findings. */
const FINDINGS_WAIT_MS = 15000
/** How long before the deadline that wait has to end. */
const DEADLINE_MARGIN_MS = 1000
const POLL_MS = 200
const STALE_LIMIT = 2
let budgetMs = 90000
let waitMs = 20000
/** What the person wants kept as well, in every compaction we start. */
let alsoKeep = ''

type Cycle = {
  n: number
  map: RestoreMap | null
  kept: Probe[]
  dropped: Dropped[]
  /** What the person asked this one compaction to keep as well. */
  keep: string
  /** The small findings that are not in the new summary. */
  lostFindings: string[]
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
  audit: { status: Status.Restored | Status.Partial; missing: string[] } | null
  measured: boolean
  stale: number
  restoreFailed: boolean
  late: boolean
  folder: string
  deadlineFired: boolean
  prepareRecorded: boolean
  /** How full the context was when it started, in percent of the compaction point. */
  fill: number | null
  startedBy: StartedBy
  /** Why preparation failed, when it did. */
  whyNot: WhyNot | null
  /** Input, cached, cache-write and output tokens of our own requests this cycle. */
  tok: { input: number; cached: number; cacheWrite: number; output: number }
}

let S: State = initialState()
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
/** The person's /tidemark now: Asked until its preparation starts, Running until that ends or is cancelled. */
enum Request {
  None,
  Asked,
  Running,
}
let request = Request.None
/** What the person wrote behind the last /tidemark now. It counts only for the cycle that request starts. */
let keepOnce = ''
let loggedNoData = false
/** Where the last compaction's files are. */
let lastDir = ''
// The quiet wait that counts; a higher number has replaced or ended it.
let waitNo = 0
// Whether a compaction may start by itself: /tidemark off, kept across sessions.
let autoOn = true
// Usage recording: /tidemark usage off, kept across sessions; the session id
// and project path name the one file this session writes.
let usageOn = true
let usageSid = ''
let usageRoot = ''
let waitStartedAt = 0
// True while a wait_start has no wait_end yet; leaving the wait clears it.
let waitOpen = false

// Status lines: the engine puts our name in front and cuts them at the width
// of the terminal, so the part that matters comes first and fits 80 columns.
const PREPARING = 'preparing to compact · Esc or typing cancels'

/** A new machine that keeps the person's on or off. */
function fresh(): State {
  return step(initialState(), { type: EventType.Auto, on: autoOn }).state
}

// ---- small readers ----

/** The compaction point in tokens, null when unknown, and whether a percentage is set. */
async function pointOf($: any, usage: any): Promise<{ point: number | null; percentSet: boolean }> {
  const threshold = usage.context?.breakdown?.autoCompactThreshold ?? null
  // Without the setting, the reported point is the best we have.
  const percent: string | undefined = await $.env.get('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE').catch(() => undefined)
  return { point: threshold > 0 ? compactionPoint(threshold, percent) : null, percentSet: Boolean(percent) }
}

async function fillOf($: any): Promise<number | null> {
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    const tokens = usage.context?.tokens ?? null
    const { point } = await pointOf($, usage)
    return tokens === null || point === null ? null : (tokens / point) * 100
  } catch {
    return null
  }
}

/** The session's id now: /clear starts a new one. */
function sessionId($: any): Promise<string> {
  return $.session.id().catch(() => usageSid)
}

/** Tell the machine what happened. `by` is what to record if that ends a wait or a preparation. */
function tell($: any, event: Event, by = EndedBy.Unknown): Promise<void> {
  return run($, step(S, event), by)
}

/** Save a choice of the person for every session. Returns what to add when that failed. */
async function saveChoice($: any, key: string, on: boolean): Promise<string> {
  try {
    await $.store.set(key, on)
    return ''
  } catch {
    return ' Only for this session: the setting could not be saved.'
  }
}

/** Whether something of ours is under way that Esc cancels. */
function cancellable(): boolean {
  return S.waiting || (S.phase === Phase.Prepare && S.origin === Origin.Own)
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
  // A full box is typing, anything else is a busy session.
  await tell($, { type: EventType.Quiet, ...q }, q.draftEmpty ? EndedBy.Busy : EndedBy.Typing)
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

function emitUsage($: any, event: UsageEvent, extra: Record<string, unknown>): void {
  // /clear starts a new session id, so every line carries the id of the
  // session it belongs to, and the file is named by the hashed id. Asked now,
  // not when the write's turn comes: by then the session may have changed.
  const at = new Date().toISOString()
  const asked = sessionId($)
  usageChain = usageChain.then(async () => {
    // Checked here, because the first link of the chain finds out.
    if (!usageOn || dataDir === null || usageSid === '') return
    const sid = await asked
    const path = usagePath(dataDir, sid)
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

async function run($: any, result: Step, by: EndedBy): Promise<void> {
  S = result.state
  for (const action of result.actions) {
    if (action.type === ActionType.Wait) {
      // Not awaited: what ends the wait has to get through meanwhile.
      void quietWait($).catch(() => {
        /* the session ended while this waited */
      })
    } else if (action.type === ActionType.CancelWait) {
      waitNo += 1
      $.ui.status(undefined)
      await closeWait($, by)
    } else if (action.type === ActionType.Prepare) {
      if (request === Request.Asked) request = Request.Running
      if (S.origin === Origin.Own) $.ui.status(PREPARING)
      await doPrepare($)
    } else if (action.type === ActionType.CancelPrepare) {
      $.ui.status(undefined)
      // The person who asked gets a lasting line; one who did not, a brief one.
      if (by === EndedBy.TooEarly) $.ui.log('not started: this session has not answered anything yet. Send one message first.')
      else if (request === Request.Running) $.ui.log('cancelled.')
      else $.ui.toast('cancelled.')
      // A stopped preparation is recorded too: how often, and how.
      recordPrepare($, cycle, false, by, await $.clock.now())
      request = Request.None
      abort?.abort()
      abort = null
      cycleNo += 1
    } else if (action.type === ActionType.Compact) {
      $.ui.status(undefined)
      request = Request.None
      await doCompact($)
    } else if (action.type === ActionType.LetRun) {
      // The compaction already under way continues.
      $.ui.status(undefined)
      request = Request.None
    } else if (action.type === ActionType.Quiz) {
      if (inHook) pendingQuiz = true
      else await doQuiz($)
    } else if (action.type === ActionType.Restore) await doRestore($)
    else if (action.type === ActionType.Audit) await doAudit($)
    else if (action.type === ActionType.GiveUp) $.ui.log('compacting failed twice, so automatic starts have stopped. /tidemark on tries again.')
    else if (action.type === ActionType.Record) {
      await doRecord($)
      // Nothing else sends recorded: the cycle must close even if the write
      // failed, or the machine stays in COOL for good.
      await tell($, { type: EventType.Recorded, trigger: S.trigger })
    }
  }
}

/** The one line that ends a preparation, whichever way it ends first. */
function recordPrepare($: any, mine: Cycle | null, ok: boolean, cancelledBy: EndedBy | null, now: number): void {
  if (mine === null || mine.prepareRecorded) return
  mine.prepareRecorded = true
  emitUsage($, UsageEvent.PrepareEnd, {
    startedBy: mine.startedBy,
    fill: mine.fill,
    ok,
    whyNot: cancelledBy === null ? mine.whyNot : WhyNot.Cancelled,
    ...(cancelledBy === null ? {} : { cancelledBy }),
    ms: mine.preparedMs ?? Math.max(0, now - mine.startedAt),
    entries: mine.map?.entries.length ?? 0,
    questions: mine.kept.length,
    dropped: mine.dropped.length,
  })
}

/** Forget the conversation: end what is open, and let no late reply count. */
async function reset($: any): Promise<void> {
  await closeUsage($)
  abort?.abort()
  abort = null
  cycleNo += 1
  waitNo += 1
  $.ui.status(undefined)
  S = fresh()
  cycle = null
  pendingQuiz = false
  request = Request.None
  lastQuiet = ''
}

/** What the session owes when it ends or is cleared: one end line for whatever is open. */
async function closeUsage($: any): Promise<void> {
  await closeWait($, EndedBy.SessionEnd)
  if (S.phase === Phase.Prepare) recordPrepare($, cycle, false, EndedBy.SessionEnd, await $.clock.now())
}

// A wait that dies with the session still owes its end line.
async function closeWait($: any, why: EndedBy): Promise<void> {
  if (!waitOpen) return
  waitOpen = false
  emitUsage($, UsageEvent.WaitEnd, { seconds: Math.max(0, Math.round(((await $.clock.now()) - waitStartedAt) / 1000)), why })
}

// ---- the quiet wait before an automatic start ----

async function quietWait($: any): Promise<void> {
  waitNo += 1
  const my = waitNo
  waitStartedAt = await $.clock.now()
  waitOpen = true
  emitUsage($, UsageEvent.WaitStart, { fill: S.fill })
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
    await closeWait($, EndedBy.Ran)
    await tell($, { type: EventType.Waited })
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
      if (S.phase === Phase.Prepare && S.origin === Origin.Own) await tell($, { type: EventType.Stopped }, EndedBy.Esc)
      // Asking again would only be interrupted again, or ignore the person.
      throw new Interrupted()
    }
    if (!r.isAnswered && r.reason === 'nothing-to-fork') {
      // After a resume or /clear, until the first reply. Compacting now would be blind.
      if (S.phase === Phase.Prepare && S.origin === Origin.Own) await tell($, { type: EventType.Stopped }, EndedBy.TooEarly)
      return null
    }
    if (r.isAnswered) {
      addTok(r.usage)
      return { text: r.text, tokens: totalTokens(r.usage) }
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

/** The small findings. Never a reason to wait for long or to fail: without them the rest still works. */
async function askFindings($: any, signal: AbortSignal): Promise<string[]> {
  const r = await forkAsk($, findingsPrompt(), signal)
  if (r === null) return []
  return usableFindings(await redacted($, parseFindings(r.text)), JSON.stringify(await $.session.messages({ as: 'api' })))
}

async function gradeAll($: any, probes: Probe[], answers: Record<string, string>, signal?: AbortSignal): Promise<Grade[] | null> {
  const fixed: Grade[] = []
  const items: { id: string; question: string; expected: string; answer: string }[] = []
  for (const p of probes) {
    const answer = answers[p.id] ?? ''
    // "Not known" and exact answers need no model.
    if (p.grade === GradeBy.Exact || isNotKnown(answer)) fixed.push(gradeExact(p, answer))
    else items.push({ id: p.id, question: p.question, expected: p.expected, answer })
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
  while (cycleNo === my && S.phase === Phase.Prepare) {
    await feedQuiet($)
    await $.clock.sleep(POLL_MS)
  }
}

async function doPrepare($: any): Promise<void> {
  cycleNo += 1
  const my = cycleNo
  const mine: Cycle = {
    n: my, map: null, kept: [], dropped: [], keep: request === Request.None ? '' : keepOnce, lostFindings: [], baseline: null, baselineTokens: null, before: null, after: null,
    startedAt: await $.clock.now(), preparedMs: null, compactedMs: null, quizMs: null,
    answers: {}, grades: null, audit: null, measured: false, stale: 0,
    restoreFailed: false, late: false, folder: '', deadlineFired: false, prepareRecorded: false, fill: S.fill,
    startedBy: request !== Request.None ? StartedBy.Asked : S.origin === Origin.Foreign ? StartedBy.OtherCompaction : StartedBy.Auto,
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
    if (cycle === mine && S.phase === Phase.Prepare) {
      mine.deadlineFired = true
      mine.whyNot = WhyNot.Timeout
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
    // Alongside the map, so that it takes no time of its own.
    const findings = askFindings($, signal).catch(() => [])
    let validated: { kept: Probe[]; dropped: Dropped[] } | null = null
    let problem: string | undefined
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await forkAsk($, mapPrompt(problem), signal)
      const parsed = reply === null ? { ok: false as const, error: 'no reply' } : parseMap(reply.text)
      if (!parsed.ok) {
        mine.whyNot = reply === null ? WhyNot.NoReply : WhyNot.UnreadableMap
        problem = 'The first reply did not parse: ' + parsed.error + '. Send the whole map again as JSON only.'
        continue
      }
      const conversation = JSON.stringify(await $.session.messages({ as: 'api' }))
      const v = validateProbes(parsed.value, conversation)
      if (!hasRequired(v.kept)) {
        const kinds = new Set(v.kept.map((p) => p.kind))
        const missing = !kinds.has(Kind.Goal) ? 'no goal probe' : !kinds.has(Kind.NextStep) ? 'no next_step probe' : null
        const reason = missing ?? 'only ' + v.kept.length + ' probes, fewer than 4'
        mine.whyNot = WhyNot.MissingQuestions
        problem = 'The first reply left out ' + reason + '. Send the whole map again as JSON only.'
        continue
      }
      map = parsed.value
      validated = v
      break
    }
    if (map === null || validated === null || cycle !== mine) return finishPrepared($, my, false)
    cycle.map = map
    void findings.then((found) => {
      map.findings = found
    })
    cycle.kept = validated.kept
    cycle.dropped = validated.dropped

    const baseline = await forkAnswers($, validated.kept, signal)
    if (baseline === null || cycle !== mine) {
      if (baseline === null) mine.whyNot = WhyNot.NoReply
      return finishPrepared($, my, false)
    }
    cycle.answers = baseline.answers
    cycle.baselineTokens = baseline.tokens
    const grades = await gradeAll($, validated.kept, baseline.answers, signal)
    if (grades === null || cycle !== mine) {
      if (grades === null) mine.whyNot = WhyNot.NoReply
      return finishPrepared($, my, false)
    }
    cycle.baseline = grades
    const kept = dropFailedBaseline(validated.kept, grades)
    cycle.kept = kept
    // The map must carry a goal and a next_step; the baseline only has to
    // leave at least four probes of any kind, so one partly right answer
    // about the goal no longer voids the whole measurement.
    cycle.measured = hasRequired(validated.kept) && kept.length >= 4
    if (!cycle.measured) mine.whyNot = WhyNot.TooFewAfterBaseline
    // Everything else is ready: a little more patience for the findings, but
    // never up to the deadline, which would throw the measurement away.
    const left = budgetMs - ((await $.clock.now()) - mine.startedAt) - DEADLINE_MARGIN_MS
    await Promise.race([findings, $.clock.sleep(Math.max(0, Math.min(FINDINGS_WAIT_MS, left)))])
    if (cycle !== mine) return
    cycle.preparedMs = (await $.clock.now()) - cycle.startedAt
    return finishPrepared($, my, cycle.measured)
  } catch (err) {
    // An aborted fork rejects; the deadline killer already sent prepared
    // false when it aborted, any other abort must still end the cycle.
    if (!signal.aborted || !mine.deadlineFired) {
      if (signal.aborted) mine.whyNot = WhyNot.Cancelled
      else mine.whyNot = err instanceof Interrupted ? WhyNot.Interrupted : WhyNot.Error
      return finishPrepared($, my, false)
    }
  }
}

async function finishPrepared($: any, my: number, ok: boolean): Promise<void> {
  if (cycleNo !== my) return
  recordPrepare($, cycle, ok, null, await $.clock.now())
  await tell($, { type: EventType.Prepared, ok })
}

// ---- compact, quiz, restore, audit ----

/** The one line that ends a compaction, ours or not, and what the cycle keeps of it. */
async function recordCompaction($: any, mine: Cycle | null, started: number, result: any): Promise<boolean> {
  const ok = result !== null && !('skip' in result)
  if (mine === null) return ok
  const ms = (await $.clock.now()) - started
  if (result !== null) mine.compactedMs = ms
  if (ok) {
    mine.before = result.tokensBefore ?? null
    mine.after = result.tokensAfter ?? null
    const text = (result.messages ?? []).map((m: any) => m.text ?? '').join('\n')
    // Without a text there is nothing to look in.
    if (text !== '') mine.lostFindings = lostFindings(mine.map?.findings ?? [], text)
  }
  emitUsage($, UsageEvent.CompactEnd, { startedBy: mine.startedBy, ok, tokensBefore: ok ? mine.before : null, tokensAfter: ok ? mine.after : null, ms })
  return ok
}

async function doCompact($: any): Promise<void> {
  const mine = cycle
  const started = await $.clock.now()
  const instructions = compactInstructions(alsoKeep, mine?.keep ?? '')
  const result = await $.session.compact({ instructions }).catch(() => null)
  if (cycle !== mine) return
  const ok = await recordCompaction($, mine, started, result)
  await tell($, { type: EventType.Compacted, ok })
}

async function doQuiz($: any): Promise<void> {
  const mine = cycle
  if (mine === null) return
  const probes = mine.kept
  const started = await $.clock.now()
  /** Close the quiz: with grades it counts, without it does not. */
  const end = async (grades: Grade[] | null): Promise<void> => {
    const { score: value, ...counts } = score(grades ?? [])
    emitUsage($, UsageEvent.QuizEnd, { ok: grades !== null, score: value, ...counts, byKind: kindCounts(grades ?? [], probes), late: mine.late, ms: mine.quizMs })
    await tell($, { type: EventType.QuizGraded, ok: grades !== null, lost: lostOf(grades).length + (grades === null ? 0 : mine.lostFindings.length) })
  }
  try {
    const reply = await forkAsk($, quizPrompt(probes), signalOf(mine))
    if (cycle !== mine) return
    if (reply === null) return end(null)
    // Compare forks with forks: the quiz is stale when it used at least the
    // baseline quiz's input tokens, because tools and system text inflate the
    // post-compaction size.
    if (isStaleQuiz(reply.tokens, mine.baselineTokens)) {
      mine.stale += 1
      if (mine.stale >= STALE_LIMIT) return end(null)
      pendingQuiz = true
      return
    }
    const answers = parseAnswers(reply.text, probes)
    if (!answers.ok) return end(null)
    const grades = await gradeAll($, probes, answers.value, signalOf(mine))
    if (cycle !== mine) return
    if (grades === null) return end(null)
    mine.answers = answers.value
    mine.grades = grades
    mine.quizMs = (await $.clock.now()) - started
    // The person sees the result as soon as the quiz is graded, and the
    // command shows it from then on, not after the audit.
    lastScore = score(grades).score
    // With something lost, the line waits until it has been put back.
    if (lostOf(grades).length + mine.lostFindings.length === 0) $.ui.log(finalLine(score(grades), 0))
    await end(grades)
  } catch {
    if (cycle === mine) await end(null)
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
  if (mine === null || mine.map === null) return tell($, { type: EventType.RestoreAdded, ok: false })
  try {
    const lost = lostOf(mine.grades)
    // The map and probes are on disk before the note, because the note
    // points to map.json; the receipt starts UNCHECKED and the audit updates
    // it, so closing the session cannot lose the score.
    // The repair matters more than the record: a disk error must not stop it.
    let dir: string | null = null
    if (dataDir !== null) {
      try {
        dir = await writeCycleFiles($, mine, lost.length > 0 ? Status.Unchecked : Status.Kept)
      } catch {
        /* no path in the note, then */
      }
    }
    // Entries the map holds but no kept probe tests cannot be checked; when
    // something was lost they ride the note too, uncounted and unaudited.
    // Redacted before the note shortens anything: half a key is not recognized.
    const map = await redacted($, mine.map)
    const unchecked = lost.length === 0 ? [] : uncheckedEntries(map, mine.dropped)
    const note = gapNote(map, mine.grades ?? [], dir === null ? '' : dir + '/map.json', unchecked, mine.lostFindings)
    const safe = await $.session.redact(note)
    if (cycle !== mine) return
    // A "system" notice is never read by the model; the note must ride the
    // next turn, so it goes in as a user row, appended without starting one.
    const result = await $.session.append({
      message: {
        type: 'user',
        name: 'tidemark.restore',
        content: [{ type: 'text', text: safe }],
        data: { n: mine.n, lost: lost.map((g) => g.probe) },
      },
    })
    if (cycle !== mine) return
    if ('deny' in result) {
      mine.restoreFailed = true
      // The person is told once, and never "Put back" when it did not happen.
      $.ui.log(restoreDeniedLine(score(mine.grades ?? [])))
    } else {
      // The line waits for the append so it never claims a restore that failed.
      $.ui.log(finalLine(score(mine.grades ?? []), lost.length, mine.lostFindings.length))
    }
    emitUsage($, UsageEvent.RestoreEnd, {
      ok: !('deny' in result),
      putBack: 'deny' in result ? 0 : lost.length,
      unchecked: unchecked.length,
      findings: 'deny' in result ? 0 : mine.lostFindings.length,
    })
    await tell($, { type: EventType.RestoreAdded, ok: !('deny' in result) })
  } catch {
    if (cycle !== mine) return
    mine.restoreFailed = true
    $.ui.log(restoreDeniedLine(score(mine.grades ?? [])))
    emitUsage($, UsageEvent.RestoreEnd, { ok: false, putBack: 0, unchecked: 0 })
    await tell($, { type: EventType.RestoreAdded, ok: false })
  }
}

async function doAudit($: any): Promise<void> {
  const mine = cycle
  if (mine === null) return
  try {
    const lost = lostOf(mine.grades)
      .map((g) => mine.kept.find((p) => p.id === g.probe))
      .filter((p): p is Probe => p !== undefined)
    // Findings are not asked about; with nothing else lost there is nothing to check.
    const answers = lost.length === 0 ? null : await forkAnswers($, lost, signalOf(mine))
    const grades = answers === null ? [] : (await gradeAll($, lost, answers.answers, signalOf(mine))) ?? []
    if (cycle !== mine) return
    mine.audit = auditOutcome(lost, grades)
    emitUsage($, UsageEvent.AuditEnd, {
      passed: mine.audit.status === Status.Restored,
      stillMissing: mine.audit.missing.length,
    })
    if (dataDir !== null) {
      await updateReceipt($, mine, mine.audit.status)
    }
    if (mine.audit.status === Status.Partial) {
      // Redacted before it is shortened, as in the note.
      const texts = await redacted($, mine.audit.missing.map((id) => mine.map?.probes.find((p) => p.id === id)?.expected ?? id))
      $.ui.log(await $.session.redact('still missing: ' + texts.map((t) => plain(t, 80)).join(', ') + '.'))
    }
    await tell($, { type: EventType.Audited })
  } catch {
    if (cycle !== mine) return
    emitUsage($, UsageEvent.AuditEnd, { passed: false, stillMissing: null })
    await tell($, { type: EventType.Audited })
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
  lastDir = dir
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
    emitUsage($, UsageEvent.Tokens, { input: mine.tok.input, cached: mine.tok.cached, cacheWrite: mine.tok.cacheWrite, output: mine.tok.output })
    // The status never claims more than we know: the score comes from the
    // record action's grades, not from the cycle's own opinion.
    let status: Receipt['status']
    if (sc.score === null) status = Status.Unmeasured
    else if (mine.restoreFailed) status = Status.Partial
    else if (mine.audit) status = mine.audit.status
    else if (lostOf(grades).length > 0) status = Status.Unchecked
    else status = Status.Kept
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

/** Whether and where to record, a clean-up of old files, and the first line. The plugin setting decides until the person does. */
async function setUpUsage($: any, setting: boolean): Promise<void> {
  const listed: any = await $.config.list().catch(() => null)
  const saved = await $.store.get('usage').catch(() => undefined)
  usageOn = usageEnabled(typeof listed?.usageLog === 'boolean' ? listed.usageLog : setting, saved)
  usageSid = await $.session.id().catch(() => '')
  usageRoot = await $.session.root().catch(() => '')
  if (dataDir !== null) await deleteOldUsage($, dataDir + '/usage').catch(() => {
    /* no folder yet */
  })
  const usage = await $.session.usage({ breakdown: 'summary' }).catch(() => ({}))
  const { point, percentSet } = await pointOf($, usage)
  emitUsage($, UsageEvent.SessionStart, { auto: autoOn, compactionPoint: point, percentSet })
}

async function deleteOldUsage($: any, dir: string): Promise<void> {
  const files = (await $.fs.list(dir)).filter((f: any) => f.kind === 'file')
  const written = new Map<string, number>(files.map((f: any) => [f.name, f.mtimeMs]))
  for (const name of staleFiles([...written.keys()], (n) => written.get(n) ?? null, Date.now())) await $.fs.remove(dir + '/' + name)
}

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

async function runNow($: any, keep: string): Promise<void> {
  // The first one goes on as asked, with its own wish.
  if (request === Request.Running) return $.ui.log('not started: already preparing.')
  request = Request.Asked
  keepOnce = keep
  // Send the current quiet state first, so a session that is already quiet
  // does not wait for the next turn.
  await feedQuiet($)
  if (request === Request.Asked) await tell($, { type: EventType.Manual }, EndedBy.Asked)
  // run() returns only when the preparation is over, so whether it started is
  // kept in `request`, not read from the phase: a cancelled run must not
  // start again by itself.
  const deadline = Date.now() + 30000
  while (request === Request.Asked && S.phase === Phase.Due && Date.now() < deadline) {
    await $.clock.sleep(300)
    await feedQuiet($)
    const q = await quietOf($)
    if (request === Request.Asked && S.phase === Phase.Due && q.idle && q.draftEmpty) await tell($, { type: EventType.Manual }, EndedBy.Asked)
  }
  if (request !== Request.Asked) return
  request = Request.None
  const q = await quietOf($)
  const reason = !q.idle ? 'the session is busy' : !q.draftEmpty ? 'the prompt box is not empty' : 'a cycle is still finishing'
  $.ui.log('not started: ' + reason + '.')
}

async function afterTurn($: any, e: any): Promise<void> {
  try {
    await tell($, { type: EventType.TurnEnded, reason: e.reason, fill: await fillOf($) }, EndedBy.Esc)
    if (e.reason !== TurnEnd.Answer) await tell($, { type: EventType.Stopped }, EndedBy.Esc)
    await feedQuiet($)
    // The session can still report busy a moment after the turn ends; feed
    // quiet again once it has settled.
    await $.clock.sleep(700)
    await feedQuiet($)
    if (pendingQuiz && S.phase === Phase.Quiz) {
      pendingQuiz = false
      await doQuiz($)
    }
  } catch (err) {
    $.ui.log('something went wrong: ' + String(err))
  }
}

/** What /tidemark does and says. */
async function answer($: any, args: string): Promise<string> {
  const [verb = '', ...rest] = args.split(/\s+/)
  const more = args.slice(verb.length).trim()
  const isSwitch = (word: string): boolean => word === 'on' || word === 'off'
  if (verb === 'now') {
    // Not awaited: the command answers at once, and its own turn has to end first.
    void $.clock.sleep(500).then(() => runNow($, more).catch((err: unknown) => $.ui.log('something went wrong: ' + String(err))))
    return 'preparing…'
  }
  if (isSwitch(verb) && rest.length === 0) {
    autoOn = verb === 'on'
    const note = await saveChoice($, 'auto', autoOn)
    // Not awaited: switching on can start a wait.
    void tell($, { type: EventType.Auto, on: autoOn }, EndedBy.Off)
    return (autoOn
      ? 'on. It compacts by itself at a quiet moment when the context fills up.'
      : 'off. It does nothing by itself; /tidemark now still works.') + note
  }
  if (verb === 'usage' && isSwitch(more)) {
    usageOn = more === 'on'
    return 'usage logging ' + more + '.' + (await saveChoice($, 'usage', usageOn))
  }
  if (verb === 'usage' && more === '') {
    const sid = await sessionId($)
    const path = dataDir === null || sid === '' ? null : usagePath(dataDir, sid)
    const text = path === null ? '' : await $.fs.read(path).catch(() => '')
    return 'usage logging ' + (usageOn ? 'on' : 'off') + '. Files: ' + (path ?? 'no plugin data folder') + '.\n' + usageSummary(text)
  }
  if (verb !== '') return 'not a command: ' + plain(args, 40) + '. Try /tidemark, or /tidemark now, on, off or usage.'
  const line = statusLine(S.phase, await fillOf($), lastScore, S.waiting, autoOn)
  return lastDir === '' ? line : line + '\nThe last map, with the small findings: ' + lastDir + '/map.json'
}

// ---- wiring ----

export const register: Register = (on, options: any) => {
  budgetMs = Number(options?.prepareBudgetMs) > 0 ? Number(options.prepareBudgetMs) : 90000
  waitMs = Number(options?.quietWaitMs) > 0 ? Number(options.quietWaitMs) : 20000
  usageOn = options?.usageLog !== false
  alsoKeep = String(options?.alsoKeep ?? '')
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
    lastDir = ''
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
      argumentHint: '[now [what to keep] | on | off | usage [on|off]]',
    })
    const result = await next(e)
    if (e.isInteractive !== false) {
      void notices($).catch(() => {
        /* a notice is never worth an error */
      })
    }
    // Usage setup happens after the session is up and is not awaited: the
    // session must not start later because of it.
    usageChain = setUpUsage($, options?.usageLog !== false).catch(() => {
      /* usage never breaks a session start */
    })
    return result
  })

  on('command.run', { command: 'tidemark' }, async ($: any, e: any) => ({ text: await answer($, String(e.args ?? '').trim()) }))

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
      await tell($, { type: EventType.PromptSubmitted }, EndedBy.Prompt)
    }
    return next(e)
  })

  on('session.compact', async ($: any, e: any, next: any) => {
    // A precompute is not a compaction yet, and agents' own compactions are
    // not ours to manage.
    if (e.agentId !== undefined || e.trigger === 'precompute') return next(e)
    // Switched off, we leave it alone, unless a cycle of ours is under way.
    if (!autoOn && (S.phase === Phase.Watch || S.phase === Phase.Due || S.phase === Phase.Cool)) return next(e)
    inHook = true
    try {
      await tell($, { type: EventType.ForeignCompaction }, EndedBy.OtherCompaction)
      // If the machine is in PREPARE, wait until it says letRun (or leaves
      // PREPARE). The preparation ends itself at the budget; the extra second
      // is for a session where that failed.
      const deadline = Date.now() + budgetMs + 1000
      while (S.phase === Phase.Prepare && Date.now() < deadline) await $.clock.sleep(100)
    } catch {
      /* the compaction runs either way */
    }
    const started = await $.clock.now()
    let result: any = null
    try {
      result = await next(e)
    } catch {
      /* recorded as failed, below */
    }
    const ok = await recordCompaction($, cycle, started, result)
    // No quiz inside the hook: a fork there still sees the old conversation.
    await tell($, { type: EventType.Compacted, ok })
    inHook = false
    return result ?? { skip: 'compaction failed' }
  })

  // A terminal raises session.stop for Esc only while a turn runs, and we work
  // between turns. So listen for the key itself, and take it only while there
  // is something of ours to cancel. Not awaited: a key waits 50 ms at most.
  on('ui.key', { component: 'Prompt', key: 'escape' }, ($: any, e: any, next: any) => {
    if (!cancellable()) return next(e)
    void tell($, { type: EventType.Stopped }, EndedBy.Esc)
    return {}
  })

  on('session.stop', async ($: any, e: any, next: any) => {
    // The person pressed Stop: Esc during a reply, or Stop in an app.
    await tell($, { type: EventType.Stopped }, EndedBy.Esc)
    return next(e)
  })

  // Another conversation, or none: before the reset, while it is still known what was open.
  on('session.load', async ($: any, e: any, next: any) => {
    await reset($)
    return next(e)
  })

  on('tool.call', async ($: any, e: any, next: any) => {
    if (e.agentId === undefined && cycle && cycle.compactedMs !== null && cycle.grades === null) {
      cycle.late = true
    }
    return next(e)
  })

  on('session.end', async ($: any, e: any, next: any) => {
    await reset($)
    return next(e)
  })
}
