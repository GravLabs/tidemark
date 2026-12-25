// Present in every session of the test, so that the sessions differ only in how they are compacted.
import type { Register } from 'claude-code'

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await $.fs.write('/out/ready', 'yes')
    return r
  })
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId === undefined) await $.fs.write('/out/turn', String(await $.clock.now()) + ' ' + e.reason)
    return r
  })
  on('session.compact', async ($, e, next) => {
    const r: any = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute') await $.fs.write('/out/compacted', JSON.stringify({ at: await $.clock.now(), skip: r.skip, before: r.tokensBefore, after: r.tokensAfter }))
    return r
  })
}
