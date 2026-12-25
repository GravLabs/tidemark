import { expect, test } from 'claude-code/testing'

import { usageLine, hash12, kindCounts, staleFiles, usageEnabled, PLUGIN_VERSION, USAGE_VERSION, USAGE_MAX_AGE_MS } from '../src/usage'
import { EndedBy, GradeBy, Kind, UsageEvent, Verdict, type Grade, type Probe } from '../src/types'

const BASE = {
  at: '2026-12-25T00:00:00.000Z',
  session: 'a'.repeat(12),
  project: 'b'.repeat(12),
  pluginVersion: '0.0.1',
  claudeCodeVersion: '2.1.357',
  model: 'm',
}

test('hash12 is twelve hex characters, stable, and differs for different input', () => {
  const a = hash12('session-one')
  expect(a).toMatch(/^[0-9a-f]{12}$/)
  expect(hash12('session-one')).toBe(a)
  expect(hash12('session-two')).not.toBe(a)
})

test('usageLine keeps the base fields and the event\'s allowed extras, in order', () => {
  const line = JSON.parse(usageLine(BASE, UsageEvent.WaitEnd, { seconds: 3, why: EndedBy.Typing }))
  expect(Object.keys(line)).toEqual([
    'v', 'at', 'session', 'project', 'pluginVersion', 'claudeCodeVersion', 'model', 'event', 'seconds', 'why',
  ])
  expect(line.v).toBe(USAGE_VERSION)
  expect(line.event).toBe(UsageEvent.WaitEnd)
  expect(line.seconds).toBe(3)
  expect(line.why).toBe('typing')
})

test('usageLine drops every field the event does not allow', () => {
  const line = JSON.parse(usageLine(BASE, UsageEvent.WaitEnd, { seconds: 1, why: EndedBy.Ran, text: 'secret', question: 'q', path: '/p' }))
  expect('text' in line).toBe(false)
  expect('question' in line).toBe(false)
  expect('path' in line).toBe(false)
  expect(Object.keys(line).length).toBe(10)
})

test('every event carries only its own extras', () => {
  const cases: Record<UsageEvent, string[]> = {
    [UsageEvent.SessionStart]: ['auto', 'compactionPoint', 'percentSet'],
    [UsageEvent.WaitStart]: ['fill'],
    [UsageEvent.WaitEnd]: ['seconds', 'why'],
    [UsageEvent.PrepareEnd]: ['startedBy', 'fill', 'ok', 'whyNot', 'cancelledBy', 'ms', 'entries', 'questions', 'dropped'],
    [UsageEvent.CompactEnd]: ['startedBy', 'ok', 'tokensBefore', 'tokensAfter', 'ms'],
    [UsageEvent.QuizEnd]: ['ok', 'score', 'correct', 'partial', 'wrong', 'missed', 'byKind', 'late', 'ms'],
    [UsageEvent.RestoreEnd]: ['ok', 'putBack', 'unchecked', 'findings'],
    [UsageEvent.AuditEnd]: ['passed', 'stillMissing'],
    [UsageEvent.Tokens]: ['input', 'cached', 'cacheWrite', 'output'],
  }
  for (const event of Object.values(UsageEvent)) {
    const extra = Object.fromEntries(['text', ...cases[event]].map((field) => [field, 1]))
    const line = JSON.parse(usageLine(BASE, event, extra))
    expect(line.event).toBe(event)
    for (const field of cases[event]) expect(line[field]).toBe(1)
    expect('text' in line).toBe(false)
    expect(Object.keys(line).length).toBe(8 + cases[event].length)
  }
})

test('kindCounts counts every kind and verdict, and ignores unknown probes', () => {
  const probes: Probe[] = [
    { id: 'p1', entry: 'e1', kind: Kind.Goal, grade: GradeBy.Exact, question: 'q', expected: 'v' },
    { id: 'p2', entry: 'e2', kind: Kind.NextStep, grade: GradeBy.Exact, question: 'q', expected: 'v' },
  ]
  const grades: Grade[] = [
    { probe: 'p1', verdict: Verdict.Correct },
    { probe: 'p2', verdict: Verdict.Wrong },
    { probe: 'p9', verdict: Verdict.Missed },
  ]
  const counts = kindCounts(grades, probes)
  expect(counts.goal).toEqual({ correct: 1, partial: 0, wrong: 0, missed: 0 })
  expect(counts.next_step).toEqual({ correct: 0, partial: 0, wrong: 1, missed: 0 })
  expect(counts.decision).toEqual({ correct: 0, partial: 0, wrong: 0, missed: 0 })
})

test('staleFiles drops only files older than the age limit', () => {
  const now = 1_000_000
  const mtimes: Record<string, number> = { 'old.jsonl': now - USAGE_MAX_AGE_MS - 1, 'new.jsonl': now - 10 }
  const stale = staleFiles(['old.jsonl', 'new.jsonl', 'unknown.jsonl'], (n) => mtimes[n] ?? null, now)
  expect(stale).toEqual(['old.jsonl'])
})
test('usageEnabled: a saved choice wins, without one the setting decides', () => {
  expect(usageEnabled(true, undefined)).toBe(true)
  expect(usageEnabled(true, null)).toBe(true)
  expect(usageEnabled(false, undefined)).toBe(false)
  expect(usageEnabled(true, false)).toBe(false)
  expect(usageEnabled(false, true)).toBe(true)
  expect(usageEnabled(undefined, undefined)).toBe(true)
})


test('the tokens event carries cacheWrite beside cached', () => {
  const line = JSON.parse(usageLine(BASE, UsageEvent.Tokens, { input: 1, cached: 2, cacheWrite: 3, output: 4 }))
  expect(line.cached).toBe(2)
  expect(line.cacheWrite).toBe(3)
})
