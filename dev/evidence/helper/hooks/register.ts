// Present in every session of the test, so that the sessions differ only in how they are compacted.
import type { Register } from 'claude-code'

let isWorking = false
const lines: string[] = []

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.fs.write('/out/ready', 'yes')
    return r
  })
  on('prompt.submit', async ($, e, next) => {
    if (e.agentId === undefined) isWorking = true
    return next(e)
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) {
      isWorking = false
      const u: any = await $.session.usage({ breakdown: 'summary' }).catch(() => null)
      await $.fs.write('/out/context', JSON.stringify({ tokens: u?.context?.tokens, point: u?.context?.breakdown?.autoCompactThreshold }))
      await $.fs.write('/out/turn', String(await $.clock.now()) + ' ' + e.reason)
    }
    return r
  })
  on('session.compact', async ($, e, next) => {
    const during = isWorking
    const r: any = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute') {
      const line = JSON.stringify({ at: await $.clock.now(), trigger: e.trigger, during, skip: r.skip, before: r.tokensBefore, after: r.tokensAfter })
      lines.push(line)
      await $.fs.write('/out/compacted', line)
      await $.fs.write('/out/compactions', lines.join('\n'))
    }
    return r
  })
}
