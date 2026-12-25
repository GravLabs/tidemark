import { expect, test } from 'claude-code/testing'

import { Phase, type State } from '../src/types'

test('the test runner loads src/', () => {
  const phase: State['phase'] = Phase.Watch
  expect(phase).toBe(Phase.Watch)
})
