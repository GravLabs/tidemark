import type { Register } from 'claude-code'

// Event wiring only. It stays empty until step 2; the logic lives in src/.
export const register: Register = on => {
  on('session.start', ($, e, next) => next(e))
}
