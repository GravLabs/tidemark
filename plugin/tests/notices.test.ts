import { expect, test } from 'claude-code/testing'

import { otherNotice, otherPlugins, versionNotice } from '../src/notices'

const T = ['2.1.357', '2.1.358']

test('a tested release says nothing; an older or newer one does', () => {
  for (const v of ['2.1.357', '2.1.358']) expect(versionNotice(v, T)).toBe(null)
  for (const v of ['2.1.356', '2.1.359', '2.2.0', '3.0.0', '2.1.1000']) expect(versionNotice(v, T)).toContain('not tested on Claude Code ' + v)
  expect(versionNotice('2.1.359-dev', T)).toContain('2.1.359 yet')
})

test('a version we cannot read says nothing, and never repeats its text', () => {
  for (const v of ['', '0', 'next', '\u001b[31m9']) expect(versionNotice(v, T)).toBe(null)
  expect(versionNotice('9.9.9\u001b[31m', T)?.includes('\u001b')).toBe(false)
})

test('other plugins that manage compactions are found by name, when enabled', () => {
  expect(otherPlugins({ 'compact-plus@compact-plus': true, 'context-budget@x': true, 'tidemark@gravlabs': true })).toEqual(['compact-plus', 'context-budget'])
  expect(otherPlugins({ 'compact-plus@compact-plus': false })).toEqual([])
  // "handoff" alone is a common word, so only the one we know counts.
  expect(otherPlugins({ 'handoff@somewhere': true })).toEqual([])
  expect(otherPlugins({ 'handoff@claude-code-handoff': true })).toEqual(['handoff'])
  for (const odd of [undefined, null, 'x', []]) expect(otherPlugins(odd)).toEqual([])
})

test('the notice names them', () => {
  expect(otherNotice([])).toBe(null)
  expect(otherNotice(['compact-plus'])).toContain('compact-plus also manages compactions')
})
