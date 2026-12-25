import { expect, test } from 'claude-code/testing'

import {
  extractJson,
  hasRequired,
  mapPrompt,
  parseAnswers,
  parseMap,
  quizPrompt,
  validateProbes,
} from '../src/probes'
import { GradeBy, Kind, type Probe, type RestoreMap } from '../src/types'

function probe(id: string, kind: Probe['kind'], grade: Probe['grade'], question: string, expected: string): Probe {
  return { id, entry: 'e1', kind, grade, question, expected }
}

function mapWith(probes: Probe[]): RestoreMap {
  return {
    entries: [{ id: 'e1', kind: Kind.Goal, text: 'ship the plugin' }],
    probes,
  }
}

const GOOD_JSON = JSON.stringify({
  entries: [
    { id: 'e1', kind: Kind.Goal, text: 'ship the plugin', pointer: 'docs/design.md:1-5' },
    { id: 'e2', kind: Kind.RuledOut, text: 'Redis for the queue' },
  ],
  probes: [
    { id: 'p1', entry: 'e1', kind: Kind.Goal, grade: GradeBy.Model, question: 'What are we building?', expected: 'ship the plugin' },
    { id: 'p2', entry: 'e2', kind: Kind.RuledOut, grade: GradeBy.Exact, question: 'Which backend was rejected?', expected: 'docs/design.md:40-62' },
  ],
})

// ---- parseMap ----

test('parseMap accepts bare JSON', () => {
  const r = parseMap(GOOD_JSON)
  expect(r.ok).toBe(true)
  if (r.ok) {
    expect(r.value.entries).toHaveLength(2)
    expect(r.value.probes).toHaveLength(2)
    expect(r.value.entries[1]!.pointer).toBe(undefined)
  }
})

test('parseMap accepts JSON inside a code fence', () => {
  const r = parseMap('Here is the map:\n```json\n' + GOOD_JSON + '\n```\nDone.')
  expect(r.ok).toBe(true)
})

test('parseMap accepts JSON inside surrounding prose', () => {
  const r = parseMap('Sure! ' + GOOD_JSON + ' That covers everything.')
  expect(r.ok).toBe(true)
})

test('parseAnswers fails on two answers to one id and on an unknown id (point 2)', () => {
  const probes = [probe('p1', Kind.Decision, GradeBy.Model, 'q', 'e'), probe('p2', Kind.Decision, GradeBy.Model, 'q', 'e')]
  const r = parseAnswers('{"answers": [{"id": "p1", "answer": "a"}, {"id": "p1", "answer": "b"}]}', probes)
  expect(r.ok).toBe(false)
  if (!r.ok) expect(r.error).toContain('p1')
  const r2 = parseAnswers('{"answers": [{"id": "p1", "answer": "a"}, {"id": "zz", "answer": "b"}]}', probes)
  expect(r2.ok).toBe(false)
  if (!r2.ok) expect(r2.error).toContain('zz')
})

test('parseMap finds the object after a decoy brace (point 4)', () => {
  const r = parseMap('Using {x} as the key: ' + GOOD_JSON)
  expect(r.ok).toBe(true)
  const r2 = parseMap('prefix {not json} middle {also not} ' + GOOD_JSON + ' tail')
  expect(r2.ok).toBe(true)
})

test('parseMap rejects a probe whose kind differs from its entry\'s kind (point 5)', () => {
  const r = parseMap(
    '{"entries": [{"id": "e1", "kind": "goal", "text": "a"}], "probes": [{"id": "p1", "entry": "e1", "kind": "next_step", "grade": "model", "question": "q", "expected": "e"}]}',
  )
  expect(r.ok).toBe(false)
  if (!r.ok) expect(r.error).toContain('p1')
})

test('parseMap accepts JSON followed by prose containing a brace (review F3)', () => {
  const r = parseMap('{"entries": [], "probes": []} see {note}')
  expect(r.ok).toBe(true)
  const r2 = parseMap(GOOD_JSON + ' The pointer is docs/design.md:1-5 } and that is all.')
  expect(r2.ok).toBe(true)
})

test('parseMap rejects when there is no JSON', () => {
  const r = parseMap('I could not write a map.')
  expect(r.ok).toBe(false)
  if (!r.ok) expect(r.error).toMatch(/no JSON/)
})

test('parseMap rejects wrong shapes', () => {
  expect(parseMap('[]').ok).toBe(false)
  expect(parseMap('{"entries": {},"probes": []}').ok).toBe(false)
  expect(parseMap('{"entries": [],"probes": 3}').ok).toBe(false)
  expect(parseMap('{"entries": [{"id": "e1", "kind": "wish", "text": "x"}], "probes": []}').ok).toBe(false)
  expect(parseMap('{"entries": [{"id": "e1", "kind": "goal", "text": "x"}], "probes": [{"id": "p1", "entry": "e1", "kind": "goal", "grade": "vibes", "question": "q", "expected": "e"}]}').ok).toBe(false)
})

test('parseMap rejects unknown kinds, naming them', () => {
  const r = parseMap('{"entries": [{"id": "e1", "kind": "wish", "text": "x"}], "probes": []}')
  expect(r.ok).toBe(false)
  if (!r.ok) expect(r.error).toContain('wish')
})

test('parseMap rejects duplicate ids, naming them', () => {
  const dupEntries =
    '{"entries": [{"id": "e1", "kind": "goal", "text": "a"}, {"id": "e1", "kind": "goal", "text": "b"}], "probes": []}'
  const r = parseMap(dupEntries)
  expect(r.ok).toBe(false)
  if (!r.ok) expect(r.error).toContain('e1')

  const dupProbes =
    '{"entries": [{"id": "e1", "kind": "goal", "text": "a"}], "probes": [{"id": "p1", "entry": "e1", "kind": "goal", "grade": "model", "question": "q", "expected": "e"}, {"id": "p1", "entry": "e1", "kind": "goal", "grade": "model", "question": "q2", "expected": "e2"}]}'
  const r2 = parseMap(dupProbes)
  expect(r2.ok).toBe(false)
  if (!r2.ok) expect(r2.error).toContain('p1')
})

test('parseMap rejects a probe naming a missing entry, naming both', () => {
  const r = parseMap(
    '{"entries": [{"id": "e1", "kind": "goal", "text": "a"}], "probes": [{"id": "p9", "entry": "e7", "kind": "goal", "grade": "model", "question": "q", "expected": "e"}]}',
  )
  expect(r.ok).toBe(false)
  if (!r.ok) {
    expect(r.error).toContain('p9')
    expect(r.error).toContain('e7')
  }
})

// ---- validateProbes ----

test('validateProbes keeps good probes', () => {
  const map = mapWith([
    probe('p1', Kind.Goal, GradeBy.Model, 'What are we building?', 'ship the plugin'),
    probe('p2', Kind.NextStep, GradeBy.Model, 'What is next?', 'write the tests'),
  ])
  const r = validateProbes(map, 'we are shipping the plugin; next, write the tests')
  expect(r.kept).toHaveLength(2)
  expect(r.dropped).toEqual([])
})

test('drops an exact probe whose expected text is not in the conversation', () => {
  const map = mapWith([probe('p1', Kind.Reference, GradeBy.Exact, 'Where is the design?', 'docs/missing.md:1-2')])
  const r = validateProbes(map, 'the design lives in docs/design.md')
  expect(r.kept).toEqual([])
  expect(r.dropped).toEqual([{ id: 'p1', reason: 'expected text not found in the conversation' }])
})

test('drops a probe whose question contains an exact probe\'s expected text, its own included', () => {
  const map = mapWith([
    probe('p1', Kind.Reference, GradeBy.Exact, 'Which file holds the design?', 'docs/design.md'),
    probe('p2', Kind.Goal, GradeBy.Model, 'Which file holds docs/design.md and what are we doing?', 'ship the plugin'),
    probe('p3', Kind.Decision, GradeBy.Model, 'Did we pick docs/design.md as the design home?', 'yes'),
  ])
  const r = validateProbes(map, 'docs/design.md holds the design; we ship the plugin')
  expect(r.kept.map((p) => p.id)).toEqual(['p1'])
  expect(r.dropped.map((d) => d.id).sort()).toEqual(['p2', 'p3'])
  for (const d of r.dropped) expect(d.reason).toBe('question gives away an answer')
})

test('drops a model probe whose question contains another model probe\'s expected text', () => {
  const map = mapWith([
    probe('p1', Kind.Goal, GradeBy.Model, 'What are we building?', 'ship the plugin by Friday'),
    probe('p2', Kind.NextStep, GradeBy.Model, 'Do we ship the plugin by Friday, and what is next?', 'write the tests'),
  ])
  const r = validateProbes(map, 'ship the plugin by Friday; next, write the tests')
  expect(r.kept.map((p) => p.id)).toEqual(['p1'])
  expect(r.dropped).toEqual([{ id: 'p2', reason: 'question gives away an answer' }])
})

test('drops a model probe whose question contains its own expected text', () => {
  const map = mapWith([probe('p1', Kind.Goal, GradeBy.Model, 'Will we ship the plugin by Friday?', 'ship the plugin by Friday')])
  const r = validateProbes(map, 'ship the plugin by Friday')
  expect(r.kept).toEqual([])
  expect(r.dropped).toEqual([{ id: 'p1', reason: 'question gives away an answer' }])
})

test('drops empty questions and empty expected answers', () => {
  const map = mapWith([
    probe('p1', Kind.Goal, GradeBy.Model, '   ', 'answer'),
    probe('p2', Kind.NextStep, GradeBy.Model, 'What is next?', '  '),
  ])
  const r = validateProbes(map, 'anything')
  expect(r.kept).toEqual([])
  expect(r.dropped).toEqual([
    { id: 'p1', reason: 'empty question' },
    { id: 'p2', reason: 'empty expected answer' },
  ])
})

test('keeps at most 12 and never cuts goal or next_step to make room', () => {
  const probes: Probe[] = []
  for (let i = 1; i <= 13; i++) {
    probes.push(probe('p' + i, Kind.Decision, GradeBy.Model, 'Question ' + i + '?', 'answer ' + i))
  }
  // goal sits at position 13, past the cap.
  probes[12] = probe('p13', Kind.Goal, GradeBy.Model, 'What are we building?', 'ship the plugin')
  const r = validateProbes(mapWith(probes), 'x')
  expect(r.kept).toHaveLength(12)
  expect(r.kept.some((p) => p.kind === Kind.Goal)).toBe(true)
  expect(r.dropped).toEqual([{ id: 'p12', reason: 'over the 12-probe cap' }])
})

test('a required probe past the cap replaces the last optional one, not an earlier one', () => {
  const probes: Probe[] = []
  for (let i = 1; i <= 12; i++) {
    probes.push(probe('p' + i, Kind.Decision, GradeBy.Model, 'Question ' + i + '?', 'answer ' + i))
  }
  probes.push(probe('p13', Kind.NextStep, GradeBy.Model, 'What is next?', 'write the tests'))
  const r = validateProbes(mapWith(probes), 'x')
  expect(r.kept).toHaveLength(12)
  expect(r.kept[11]!.id).toBe('p13')
  expect(r.dropped).toEqual([{ id: 'p12', reason: 'over the 12-probe cap' }])
})

// ---- hasRequired ----

test('hasRequired needs at least 4 probes including goal and next_step', () => {
  expect(hasRequired([])).toBe(false)
  const three = [
    probe('p1', Kind.Goal, GradeBy.Model, 'q', 'e'),
    probe('p2', Kind.NextStep, GradeBy.Model, 'q', 'e'),
    probe('p3', Kind.Decision, GradeBy.Model, 'q', 'e'),
  ]
  expect(hasRequired(three)).toBe(false)
  const four = [...three, probe('p4', Kind.Reference, GradeBy.Exact, 'q', 'e')]
  expect(hasRequired(four)).toBe(true)
  const noGoal = [
    probe('p1', Kind.NextStep, GradeBy.Model, 'q', 'e'),
    probe('p2', Kind.Decision, GradeBy.Model, 'q', 'e'),
    probe('p3', Kind.Reference, GradeBy.Exact, 'q', 'e'),
    probe('p4', Kind.RuledOut, GradeBy.Model, 'q', 'e'),
  ]
  expect(hasRequired(noGoal)).toBe(false)
})

// ---- parseAnswers ----

test('parseAnswers reads answers and fills gaps with not known', () => {
  const probes = [probe('p1', Kind.Goal, GradeBy.Model, 'q1', 'e1'), probe('p2', Kind.Goal, GradeBy.Model, 'q2', 'e2')]
  const r = parseAnswers('{"answers": [{"id": "p1", "answer": "ship it"}]}', probes)
  expect(r.ok).toBe(true)
  if (r.ok) expect(r.value).toEqual({ p1: 'ship it', p2: 'not known' })
})

test('parseAnswers tolerates fences and prose, and names an unknown id', () => {
  const probes = [probe('p1', Kind.Goal, GradeBy.Model, 'q1', 'e1')]
  const r = parseAnswers('Sure:\n```json\n{"answers": [{"id": "p1", "answer": "a"}]}\n```', probes)
  expect(r.ok).toBe(true)
  if (r.ok) expect(r.value).toEqual({ p1: 'a' })
  const r2 = parseAnswers('{"answers": [{"id": "zz", "answer": "b"}]}', probes)
  expect(r2.ok).toBe(false)
  if (!r2.ok) expect(r2.error).toContain('zz')
})

test('parseAnswers handles prototype-colliding probe ids (review F1)', () => {
  const probes = [probe('toString', Kind.Decision, GradeBy.Model, 'q', 'e'), probe('__proto__', Kind.Decision, GradeBy.Model, 'q', 'e')]
  const r = parseAnswers('{"answers": []}', probes)
  expect(r.ok).toBe(true)
  if (r.ok) {
    expect(Object.hasOwn(r.value, 'toString')).toBe(true)
    expect(r.value.toString).toBe('not known')
    expect(Object.hasOwn(r.value, '__proto__')).toBe(true)
    expect(r.value.__proto__).toBe('not known')
  }
  const r2 = parseAnswers('{"answers": [{"id": "__proto__", "answer": "kept"}]}', probes)
  expect(r2.ok).toBe(true)
  if (r2.ok) expect(r2.value.__proto__).toBe('kept')
})

test('parseAnswers rejects wrong shapes', () => {
  const probes = [probe('p1', Kind.Goal, GradeBy.Model, 'q1', 'e1')]
  expect(parseAnswers('no json here', probes).ok).toBe(false)
  expect(parseAnswers('{"answers": 3}', probes).ok).toBe(false)
  expect(parseAnswers('{"answers": [5]}', probes).ok).toBe(false)
  expect(parseAnswers('{"answers": [{"id": "p1"}]}', probes).ok).toBe(false)
})

// ---- prompts ----

test('the audit asks exactly like the quiz: one prompt, no audit branch', () => {
  const probes = [probe('p1', Kind.Goal, GradeBy.Model, 'What is the goal?', 'ship the plugin')]
  const p = quizPrompt(probes)
  expect(p.startsWith('Answer each probe below about this conversation')).toBe(true)
  expect(p).not.toContain('Audit the restore note')
})

test('mapPrompt says what it must say', () => {
  const p = mapPrompt()
  expect(p).toContain('JSON only')
  expect(p).toContain(Kind.Goal)
  expect(p).toContain(Kind.NextStep)
  expect(p).toContain('exact')
  expect(p).toContain('word for word')
  expect(p).toContain('CLAUDE.md')
  expect(p).toContain('no tools are available')
  expect(p).toContain('at most 12 questions')
  expect(p).toContain('at most 12 entries of the other kinds, each with exactly one question')
  expect(p).toContain('Ask about 3 of the findings')
})

test('quizPrompt asks exact probes for the bare value only (point 1)', () => {
  const probes = [
    probe('p1', Kind.Goal, GradeBy.Model, 'What are we building?', 'ship it'),
    probe('p2', Kind.Reference, GradeBy.Exact, 'Which file holds the design?', 'docs/design.md'),
  ]
  const q = quizPrompt(probes)
  expect(q).toContain('- p1: What are we building?\n')
  expect(q).toContain('- p2: Which file holds the design? (reply with the bare value only)')
})

test('mapPrompt puts a problem text at the top of a second request (point 1)', () => {
  const plain = mapPrompt()
  const retry = mapPrompt('The first reply left out no next_step probe. Send the whole map again as JSON only.')
  expect(retry.startsWith('The first reply left out no next_step probe.')).toBe(true)
  expect(retry.slice(retry.indexOf('\n') + 1)).toBe(plain)
})

test('mapPrompt ends by requiring goal and next_step probes (point 2)', () => {
  const lines = mapPrompt().split('\n')
  expect(lines[lines.length - 1]).toBe('- A "goal" probe and a "next_step" probe must both be there.')
})

test('mapPrompt forbids yes-or-no questions (point 3)', () => {
  const p = mapPrompt()
  expect(p).toContain('No yes-or-no questions')
  expect(p).toContain('ask what is still undecided, not whether it is decided')
})

test('mapPrompt says exact is for bare values without line numbers (point 2)', () => {
  const p = mapPrompt()
  expect(p).toContain('paths, file names, ids and codes, without line numbers')
  expect(p).toContain('the expected holds the bare value and nothing else')
})

test('validateProbes drops exact probes ending in a line reference (point 3)', () => {
  const map = mapWith([
    probe('p1', Kind.Reference, GradeBy.Exact, 'Where is the design?', 'docs/design.md:84'),
    probe('p2', Kind.Reference, GradeBy.Exact, 'Where is the queue doc?', 'docs/queue.md:40-62'),
    probe('p3', Kind.Reference, GradeBy.Exact, 'Where is the design?', 'docs/design.md'),
  ])
  const r = validateProbes(map, 'docs/design.md:84 docs/queue.md:40-62 docs/design.md')
  expect(r.kept.map((p) => p.id)).toEqual(['p3'])
  expect(r.dropped).toEqual([
    { id: 'p1', reason: 'line numbers are not stable' },
    { id: 'p2', reason: 'line numbers are not stable' },
  ])
})

test('mapPrompt asks about costly facts and not the ever-present main file (point 4)', () => {
  const p = mapPrompt()
  expect(p).toContain('costly to lose')
  expect(p).toContain('named in almost every message')
})

test('mapPrompt asks for the current value of changed decisions (point 5)', () => {
  expect(mapPrompt()).toContain('When a decision changed during the conversation, ask for its current value')
})

test('quizPrompt carries ids and questions but never expected answers', () => {
  const probes = [
    probe('p1', Kind.Goal, GradeBy.Model, 'What are we building?', 'SECRET-GOAL-TEXT'),
    probe('p2', Kind.Reference, GradeBy.Exact, 'Which file holds the design?', 'SECRET-POINTER'),
  ]
  const q = quizPrompt(probes)
  expect(q).toContain('p1')
  expect(q).toContain('What are we building?')
  expect(q).toContain('p2')
  expect(q).toContain('not known')
  expect(q).not.toContain('SECRET-GOAL-TEXT')
  expect(q).not.toContain('SECRET-POINTER')
})

test('a brace inside a JSON string does not end the object early', () => {
  const r = parseMap('Sure: {"entries": [{"id": "e1", "kind": "goal", "text": "a } b"}], "probes": []} done')
  expect(r.ok).toBe(true)
})

for (const total of [8, 9, 10, 12, 13, 15]) {
  test('the cap keeps every question once, with goal and next_step last of ' + total, () => {
    const probes = Array.from({ length: total }, (_, i) =>
      probe('p' + (i + 1), i === total - 2 ? Kind.Goal : i === total - 1 ? Kind.NextStep : Kind.Decision, GradeBy.Model, 'Question ' + i + '?', 'answer <' + i + '>'),
    )
    const r = validateProbes(mapWith(probes), '')
    const ids = r.kept.map((p) => p.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.length).toBe(Math.min(total, 12))
    expect(ids.slice(-2)).toEqual(['p' + (total - 1), 'p' + total])
    expect(r.dropped.length).toBe(total - ids.length)
  })
}

test('a reply that is huge, or an unclosed fence before a lot of space, is refused at once', () => {
  const began = Date.now()
  for (const text of ['```' + ' '.repeat(99_000) + 'x', '{'.repeat(99_000), 'a {'.repeat(33_000), ' '.repeat(400_000), '```' + ' '.repeat(400_000) + 'x']) {
    expect(parseMap(text).ok).toBe(false)
  }
  expect(Date.now() - began).toBeLessThan(2000)
  expect(extractJson('{"a": "' + 'x'.repeat(100_000) + '"}')).toBe(null)
})

test('JSON in a fence is still found', () => {
  expect(extractJson('Here:\n```json\n{"a": 1}\n```\nDone.')).toBe('{"a": 1}')
  expect(extractJson('```\n{"a": 1}\n```')).toBe('{"a": 1}')
})

test('an exact answer with a backslash or quotes is found in the conversation', () => {
  const path = 'C:\\Users\\a "b"\\x.toml'
  const map = { entries: [{ id: 'e1', kind: Kind.Reference as const, text: 'x' }], probes: [{ id: 'p1', entry: 'e1', kind: Kind.Reference as const, grade: GradeBy.Exact as const, question: 'Which file?', expected: path }] }
  expect(validateProbes(map, JSON.stringify([{ role: 'user', content: 'see ' + path }])).kept.length).toBe(1)
  expect(validateProbes(map, JSON.stringify([{ role: 'user', content: 'see something else' }])).kept.length).toBe(0)
})

test('every kind can be parsed, and the prompt names it', () => {
  for (const kind of Object.values(Kind)) {
    const map = { entries: [{ id: 'e1', kind, text: 'x' }], probes: [{ id: 'p1', entry: 'e1', kind, grade: GradeBy.Exact, question: 'q?', expected: 'x' }] }
    expect(parseMap(JSON.stringify(map))).toEqual({ ok: true, value: map })
    expect(mapPrompt()).toContain('"' + kind + '"')
  }
  expect(parseMap('{"entries": [{"id": "e1", "kind": "nonsense", "text": "x"}], "probes": []}').ok).toBe(false)
})
