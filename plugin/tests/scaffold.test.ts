import { expect, test } from 'claude-code/testing'

import type { State } from '../src/types'

test('the test runner loads src/', () => {
  const phase: State['phase'] = 'WATCH'
  expect(phase).toBe('WATCH')
})
