import { expect, test } from 'claude-code/testing'

import { oldCycles, projectFolder } from '../src/store'

const at = (i: number) => '2026-12-' + String(i).padStart(2, '0') + 'T10-00-00-000Z'

test('the newest cycles are kept, over all sessions', () => {
  const all = Array.from({ length: 25 }, (_, i) => ({ session: 's' + (i % 3), folder: at(i + 1) }))
  const old = oldCycles(all, 20)
  expect(old.map((c) => c.folder).sort()).toEqual([1, 2, 3, 4, 5].map(at))
  expect(oldCycles(all.slice(0, 20), 20)).toEqual([])
})

test('a folder that is not named by a start time is never deleted', () => {
  const odd = ['..', '.', 'notes', '2026-12-01', at(1) + '/..', '../' + at(1), ''].map((folder) => ({ session: 's', folder }))
  expect(oldCycles(odd, 0)).toEqual([])
})

test('a project folder is safe on every system, and different paths never share one', () => {
  for (const root of ['/home/a/my project', 'C:\\Users\\a\\x', '/', '../../etc', '/x/' + 'long'.repeat(100), '/ünï/çode']) {
    expect(/^[A-Za-z0-9-]{1,73}$/.test(projectFolder(root))).toBe(true)
  }
  expect(projectFolder('/a/b-c')).not.toBe(projectFolder('/a-b/c'))
  expect(projectFolder('/a/b')).toBe(projectFolder('/a/b'))
})
