import { expect, test } from 'claude-code/testing'

import { compactionPoint } from '../src/point'

// Each case was measured in a real session on 2.1.357: no compaction at the
// first token count, compaction at the second.
const MEASURED: [string, number, string | null, number, number][] = [
  ['window 200000', 167000, null, 160000, 172000],
  ['window 200000 at 50%', 167000, '50', 88000, 92000],
  ['window 200000 at 80%', 167000, '80', 142000, 146000],
  ['window 200000 at 97%: the reported point is lower', 167000, '97', 160000, 169000],
  ['window 1000000 at 90%', 967000, '90', 880000, 884000],
]
for (const [name, reported, percent, below, above] of MEASURED) {
  test('compactionPoint: ' + name, () => {
    const point = compactionPoint(reported, percent)
    expect(point).toBeGreaterThan(below)
    expect(point).toBeLessThan(above)
  })
}

test('compactionPoint ignores a setting that is not a percentage', () => {
  for (const bad of [null, undefined, '', 'abc', '0', '-5', '101']) expect(compactionPoint(367000, bad)).toBe(367000)
})
