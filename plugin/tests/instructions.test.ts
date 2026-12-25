import { expect, test } from 'claude-code/testing'

import { compactInstructions } from '../src/instructions'

const OURS = compactInstructions()

test('without additions it is our own text', () => {
  expect(OURS).toContain('Keep goals, decisions with reasons')
  expect(OURS).toContain('Copy names, numbers, file paths, commands and table rows exactly.')
  expect(compactInstructions('', '  \n ')).toBe(OURS)
})

test('additions come after ours, each once, on one line and not endless', () => {
  expect(compactInstructions('the exact SQL', 'the rate table')).toBe(OURS + ' Also keep: the exact SQL Also keep: the rate table')
  expect(compactInstructions('the SQL', ' the SQL ')).toBe(OURS + ' Also keep: the SQL')
  expect(compactInstructions('a\n\nb\u001b[31m')).toBe(OURS + ' Also keep: a b [31m')
  expect(compactInstructions('x'.repeat(5000)).length).toBeLessThan(OURS.length + 600)
})
