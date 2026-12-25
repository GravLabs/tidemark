// One measured compaction, with the plugin's real questions and grading, plus hidden questions it never sees.
// run.py copies this folder, puts the plugin's src/ beside it and replaces @OUT@.
import type { Register } from 'claude-code'
import { mapPrompt, parseMap, validateProbes, hasRequired, quizPrompt, parseAnswers } from '../src/probes'
import { gradeExact, graderPrompt, parseGrades, score, isNotKnown, dropFailedBaseline } from '../src/grade'
import { findingsPrompt, lostFindings, parseFindings, usableFindings } from '../src/findings'
import { compactInstructions } from '../src/instructions'
import { gapNote, uncheckedEntries } from '../src/restore'

const OUT = '@OUT@'
let rec: any = {}

async function save($: any): Promise<void> {
  await $.fs.write(OUT + '/round-' + rec.round + '.json', JSON.stringify(rec, null, 1))
}

let maxFresh = 0

async function fork($: any, tag: string, prompt: string): Promise<string> {
  const start = await $.clock.now()
  const r: any = await $.model.fork({ prompt })
  const u = r.usage ?? {}
  const input = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
  rec.calls.push({ tag, ok: r.isAnswered, reason: r.reason, input, cached: u.cache_read_input_tokens ?? 0, write: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0, ms: (await $.clock.now()) - start, text: r.text })
  await save($)
  // What did not come from the cache is what costs. Far more of it than one full read means that the cache does not work.
  const fresh = rec.calls.reduce((sum: number, c: any) => sum + c.input - c.cached, 0)
  if (maxFresh > 0 && fresh > maxFresh) throw new Error('stopped: ' + fresh + ' tokens were not read from the cache')
  return r.isAnswered ? r.text : ''
}

// Many questions go in several requests, so that each reply stays short: a small model skips lines on a long answer sheet.
let perRequest = 70
async function ask($: any, tag: string, probes: any[]): Promise<any> {
  if (probes.length <= perRequest) return askOnce($, tag, probes)
  const all: any = {}
  for (let i = 0; i < probes.length; i += perRequest) {
    const part = probes.slice(i, i + perRequest)
    const answers = await askOnce($, tag, part)
    if (answers === null) return null
    Object.assign(all, answers)
    // A question without any answer was skipped, which is not the same as "not known": ask it once more.
    const reply = rec.calls.at(-1).text as string
    const skipped = part.filter((p) => !reply.includes(JSON.stringify(p.id)))
    if (skipped.length > 0) {
      rec.skipped = (rec.skipped ?? 0) + skipped.length
      Object.assign(all, (await askOnce($, tag, skipped)) ?? {})
    }
  }
  return all
}

// Two tries, as the plugin does.
async function askOnce($: any, tag: string, probes: any[]): Promise<any> {
  for (let i = 0; i < 2; i++) {
    const a: any = parseAnswers(await fork($, tag, quizPrompt(probes)), probes)
    if (a.ok) return { ...a.value }
    rec.badReplies.push(tag + ': ' + a.error)
  }
  return null
}

async function grade($: any, tag: string, probes: any[], answers: any): Promise<any> {
  const grades: any[] = []
  const items: any[] = []
  for (const p of probes) {
    if (isNotKnown(answers[p.id])) grades.push({ probe: p.id, verdict: 'missed' })
    else if (p.grade === 'exact') grades.push(gradeExact(p, answers[p.id]))
    else items.push({ id: p.id, question: p.question, expected: p.expected, answer: answers[p.id] })
  }
  if (items.length === 0) return grades
  for (let i = 0; i < 2; i++) {
    const r: any = await $.model.complete({ model: await $.session.model(), prompt: graderPrompt(items) })
    const g: any = parseGrades(r.isAnswered ? r.text : '', items.map(x => x.id))
    if (g.ok) return [...grades, ...g.value]
    rec.badReplies.push('grader ' + tag + ': ' + g.error)
  }
  return null
}

async function quiz($: any, tag: string, probes: any[]): Promise<any> {
  const answers = await ask($, tag, probes)
  // The truth is graded by fixed rules anyway; for a long list the model's opinion is not worth its price.
  const grades = answers && probes.length <= 70 ? await grade($, tag, probes, answers) : null
  rec[tag] = { answers, grades, score: grades ? score(grades).score : null }
  await save($)
  return rec[tag]
}

async function measure($: any, cfg: any): Promise<void> {
  rec.model = await $.session.model()
  const talk = JSON.stringify(await $.session.messages({ as: 'api' }))
  let kept: any[] = []
  let dropped: any[] = []
  let problem: string | undefined
  const findings = cfg.bare ? Promise.resolve([]) : fork($, 'findings', findingsPrompt()).then((text) => usableFindings(parseFindings(text), talk), () => [])
  // bare: only the compaction and the hidden questions, without the plugin's part.
  for (let i = 0; i < 2 && !rec.map && !cfg.bare; i++) {
    const m: any = parseMap(await fork($, 'map', mapPrompt(problem)))
    if (!m.ok) { problem = 'The first reply did not parse: ' + m.error + '. Send the whole map again as JSON only.'; rec.mapProblems.push(m.error); continue }
    const v = validateProbes(m.value, talk)
    rec.dropped.push(...v.dropped)
    if (!hasRequired(v.kept)) { problem = 'The first reply left out a goal probe, a next_step probe, or had fewer than 4 usable probes. Send the whole map again as JSON only.'; rec.mapProblems.push('kept ' + v.kept.map(p => p.kind).join(',')); continue }
    rec.map = m.value
    kept = v.kept
    dropped = v.dropped
  }
  if (rec.map) {
    const b = await quiz($, 'before', kept)
    kept = b.grades ? dropFailedBaseline(kept, b.grades) : []
  }
  if (rec.map) rec.map.findings = await Promise.race([findings, $.clock.sleep(15000).then(() => [])])
  rec.kept = kept.map(p => p.id)
  rec.measured = kept.length >= 4
  await quiz($, 'hiddenBefore', cfg.hidden)
  // '' is Claude Code's own compaction, as a bare /compact; absent is the plugin's.
  const from = await $.clock.now()
  const c: any = await $.session.compact(cfg.instructions === '' ? {} : { instructions: cfg.instructions ?? compactInstructions() })
  if (c.skip) throw new Error('compaction skipped: ' + c.skip)
  rec.compact = { before: c.tokensBefore, after: c.tokensAfter, summary: c.messages[0]?.text, kept: c.messages.length - 1, ms: (await $.clock.now()) - from }
  await save($)
  for (const n of cfg.once ? [1] : [1, 2]) {
    if (rec.measured) await quiz($, 'after' + n, kept)
    await quiz($, 'hiddenAfter' + n, cfg.hidden)
  }
  const grades = rec.after1?.grades
  const left = lostFindings(rec.map?.findings ?? [], c.messages.map((m: any) => m.text ?? '').join('\n'))
  rec.findings = { listed: rec.map?.findings?.length ?? 0, lost: left.length }
  const wrong = (grades ?? []).some((g: any) => g.verdict !== 'correct')
  if (cfg.restore && grades && (wrong || left.length > 0)) {
    // As the plugin does: entries whose question was thrown out for a harmless reason go into the note as well.
    const unchecked = wrong ? uncheckedEntries(rec.map, dropped) : []
    rec.note = gapNote(rec.map, grades, '', unchecked, left)
    await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: rec.note }] } })
  }
}

async function go($: any, round: string): Promise<void> {
  const cfg = JSON.parse(await $.fs.read(OUT + '/ask-' + round + '.json'))
  maxFresh = cfg.maxFresh ?? 0
  perRequest = cfg.perRequest ?? 70
  rec = { round, calls: [], badReplies: [], mapProblems: [], dropped: [] }
  try {
    if (cfg.only) await quiz($, 'hiddenRestored', cfg.hidden)
    else await measure($, cfg)
  } catch (x) {
    rec.error = String(x)
  }
  rec.done = true
  await save($)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'trial', description: 'Run one score trial' })
    await $.fs.write(OUT + '/ready', 'yes')
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) await $.fs.write(OUT + '/turn', String(await $.clock.now()) + ' ' + e.reason)
    return r
  })
  on('command.run', { command: 'trial' }, async ($, e) => {
    const round = e.args.trim()
    void $.clock.sleep(800).then(() => go($, round))
    return { text: 'trial ' + round + ' started' }
  })
}
