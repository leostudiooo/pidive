// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import assert from 'node:assert/strict'
import { AssistantMessageEventStream } from '../../repos/pi/packages/ai/dist/utils/event-stream.js'
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from '../../repos/pi/packages/ai/dist/index.js'
import { OPENAI_MODELS } from '../../repos/pi/packages/ai/dist/providers/openai.models.js'
import { obj, str } from '../../repos/pi/packages/schema/dist/index.js'
import { Instructions, run, type WindowIO } from './loop.ts'

const options = { model: OPENAI_MODELS['gpt-4o-mini'] }
const action = (value: string) => fauxAssistantMessage(fauxToolCall('act', { value }, { id: value }), { stopReason: 'toolUse' })
function finish(s: AssistantMessageEventStream, message: ReturnType<typeof action>) {
  s.push({ type: 'done', reason: message.stopReason === 'toolUse' ? 'toolUse' : 'stop', message })
}
function fake(effects: string[]): WindowIO {
  let frame = 0
  return {
    async capture() { return { type: 'image', mimeType: 'image/png', data: String(++frame) } },
    tools: [{ name: 'act', label: 'act', description: 'test', parameters: obj({ value: str() }),
      async execute(_, { value }) {
        effects.push(value)
        return { content: [{ type: 'text', text: 'receipt ' + value }], details: {} }
      } }],
  }
}

for (const mode of ['plain', 'stream'] as const) {
  const stop = new AbortController()
  const effects: string[] = []
  let calls = 0
  await run(mode, 'watch', fake(effects), options, (_, context) => {
    const n = ++calls
    const history = JSON.stringify(context.messages)
    assert(history.includes('watch'))
    const last = context.messages.at(-1)!
    assert(last.role === 'user' && Array.isArray(last.content))
    assert(last.content.some(c => c.type === 'image' && c.data === String(n)))
    if (n > 1) assert(history.includes('receipt first'))
    if (n > 2) assert(history.includes('task completed'))
    if (n === 6) {
      assert(history.includes('receipt resumed'))
      stop.abort()
    }
    const s = new AssistantMessageEventStream()
    finish(s, n === 1 ? action('first') : n === 5 ? action('resumed') :
      fauxAssistantMessage(n === 2 ? 'task completed' : []))
    return s
  }, stop.signal, 5).catch(e => { if (e !== stop.signal.reason && e.name !== 'AbortError') throw e })
  assert.equal(calls, 6)
  assert.deepEqual(effects, ['first', 'resumed'])
  console.log(mode, 'pause / observe / resume OK')
}

for (const parentFirst of [true, false]) {
  const stop = new AbortController()
  const effects: string[] = []
  let calls = 0
  const parent = new AssistantMessageEventStream()
  let parentFinished = false
  const lose = () => { parentFinished = true; finish(parent, action('stale')) }
  await run('stream', 'watch', fake(effects), options, (_, context) => {
    const history = JSON.stringify(context.messages)
    if (++calls === 1) {
      const partial = fauxAssistantMessage([fauxThinking('hidden'), fauxText('public'), fauxToolCall('act', { value: 'partial' })])
      parent.push({ type: 'text_delta', contentIndex: 1, delta: 'public', partial })
      return parent
    }
    const s = new AssistantMessageEventStream()
    if (calls === 2) {
      assert(history.includes('public') && !history.includes('hidden') && !history.includes('partial'))
      assert.deepEqual(effects, [])
      const win = () => finish(s, action('fresh'))
      if (parentFirst) { lose(); setTimeout(win, 20) }
      else win()
    } else {
      assert.equal(parentFinished, parentFirst)
      assert(history.includes('receipt fresh') && !history.includes('stale'))
      // An uncooperative loser still occupies one slot while this request runs.
      const end = () => { stop.abort(); finish(s, fauxAssistantMessage('idle')) }
      if (parentFirst) end()
      else setTimeout(end, 12)
    }
    return s
  }, stop.signal, 5).catch(e => { if (e !== stop.signal.reason && e.name !== 'AbortError') throw e })
  if (!parentFirst) lose()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(calls, 3)
  assert.deepEqual(effects, ['fresh'])
}
console.log('overlap / prefix / both completion orders OK')

const effects: string[] = []
let requests = 0
await assert.rejects(run('stream', 'watch', fake(effects), options, () => {
  const s = new AssistantMessageEventStream()
  if (++requests === 1) {
    s.push({ type: 'done', reason: 'length', message: { ...action('truncated'), stopReason: 'length' } })
  } else {
    s.push({ type: 'error', reason: 'error', error: fauxAssistantMessage([], { stopReason: 'error' }) })
  }
  return s
}, new AbortController().signal, 5), /model error/)
assert.deepEqual(effects, [])
console.log('truncation / model error OK')

for (const mode of ['plain', 'stream'] as const) {
  const instructions = new Instructions()
  const stop = new AbortController()
  const effects: string[] = []
  const obsolete: AssistantMessageEventStream[] = []
  const timeout = setTimeout(() => stop.abort(), 2000)
  let count = 0
  try {
    await run(mode, 'original', fake(effects), options, (_, context, opts) => {
      const s = new AssistantMessageEventStream()
      const history = JSON.stringify(context.messages)
      count++
      if (count === 1) finish(s, action('first'))
      else if (!history.includes('correction')) {
        obsolete.push(s)
        if (mode === 'plain' || obsolete.length === 2) {
          setImmediate(() => {
            instructions.send('  ')
            instructions.send('correction')
            instructions.send('additional condition')
            assert(opts?.signal?.aborted)
          })
        }
      } else {
        assert(history.includes('original') && history.includes('receipt first'))
        assert(history.includes('additional condition') && !history.includes('stale'))
        for (const old of obsolete) finish(old, action('stale'))
        if (history.includes('receipt corrected')) {
          stop.abort()
          finish(s, fauxAssistantMessage('ok'))
        } else finish(s, action('corrected'))
      }
      return s
    }, stop.signal, 10, instructions)
    assert.equal(obsolete.length, mode === 'plain' ? 1 : 2)
    assert.deepEqual(effects, ['first', 'corrected'])
    console.log(mode, 'interrupt / retain receipt / ignore late actions OK')
  } finally {
    clearTimeout(timeout)
  }
}
