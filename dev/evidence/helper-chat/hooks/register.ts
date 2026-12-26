// For the chats: tells the runner what is over, and asks its questions on the side of the conversation, each for itself.
import type { Register } from 'claude-code'

type Question = { id: string; prompt: string }

async function ask($: any): Promise<void> {
  const questions: Question[] = JSON.parse(await $.fs.read('/out/ask.json'))
  const answers: Record<string, unknown> = {}
  for (const q of questions) {
    // One more try when the model says nothing.
    for (let attempt = 0; attempt < 2; attempt++) {
      const r: any = await $.model.fork({ prompt: q.prompt }).catch((e: unknown) => ({ isAnswered: false, reason: String(e) }))
      const u = r.usage ?? {}
      answers[q.id] = { text: r.isAnswered ? r.text : null, reason: r.reason, input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0 }
      if (r.isAnswered && r.text.trim() !== '') break
    }
  }
  await $.fs.write('/out/answers.json', JSON.stringify(answers))
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'ask', description: 'Ask the questions of the test' })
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
    if (e.agentId === undefined && e.trigger !== 'precompute') await $.fs.write('/out/compacted', JSON.stringify({ at: await $.clock.now(), skip: r.skip, before: r.tokensBefore, after: r.tokensAfter, summary: r.messages?.[0]?.text }))
    return r
  })
  on('command.run', { command: 'ask' }, async ($) => {
    void $.clock.sleep(500).then(() => ask($)).catch(async (e: unknown) => $.fs.write('/out/answers.json', JSON.stringify({ error: String(e) })))
    return { text: 'asking' }
  })
}
