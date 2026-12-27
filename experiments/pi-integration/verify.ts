// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
// Standalone assertions. Keep this out of Bun's automatic test discovery.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { AssistantMessageEvent, ToolCall } from '../../repos/pi/packages/ai/dist/index.js'
import { replay } from '../concurrency/experiment'
import { defaults, inputFor, limits, scenarios, type Input } from '../concurrency/scenes'
import { modes } from '../concurrency/scheduler'
import { integrate, reserve, type Result } from './harness'
import { compareScheduler, conflict } from './run'
import type { Edit } from './stream'

const seed = defaults.seed
const timing = () => ({ ttftMs: 10, gapsMs: Array(9).fill(10) })
const view = { task: 1, revision: 1, windowId: 'form', image: 'direct 1 blue red blue' }
const direct: Input = {
  changes: [{ atMs: 0, view, expected: 'blue' }], captures: [0], referenceMs: 0,
  timing, endMs: 150, timeoutMs: 100,
}

function untouched(result: Result) {
  assert.equal(result.outcome, 'unselected')
  assert.equal(result.selected, undefined)
  assert.deepEqual(result.effects, [])
  assert.deepEqual(result.events.filter(e => e.kind === 'select' || e.kind === 'execute' || e.kind === 'receipt'), [])
  assert.deepEqual(result.events.filter(e => e.kind === 'agent').map(e => e.type), ['agent_start', 'agent_end'])
}

async function repeat() {
  const initial = await conflict()
  assert.equal(JSON.stringify(initial.summary, null, 2) + '\n', readFileSync(new URL('./result.json', import.meta.url), 'utf8'))
  for (let i = 1; i < 25; i++) assert.deepEqual(await conflict(), initial)
  console.log('第 2 号基线及 Pi 复核 · 25 次完整追踪一致，摘要与 result.json 一致')
}

async function paired() {
  let pairs = 0, superseded = 0, correct = 0
  for (const scenario of scenarios) for (const mode of modes) for (const limit of limits) {
    const policy = { mode, limit }
    const input = inputFor(scenario, seed, 2)
    const result = await integrate(input, { policy })
    const reference = replay(input, { ...policy, review: true })
    compareScheduler(result, reference.events)
    const grant = reference.events.find(e => e.kind === 'decision' && e.reason === 'commit')
    if (grant?.kind === 'decision') {
      assert.equal(result.outcome, 'confirmed')
      assert.deepEqual(result.effects, [{ callId: 'call-' + grant.id, target: grant.action.target,
        round: grant.action.key.slice('select/'.length), atMs: grant.atMs }])
    } else untouched(result)
    pairs++
  }
  for (let i = 0; i < 200; i++) {
    const input = inputFor('conflict', seed, i)
    const result = await integrate(input)
    compareScheduler(result, replay(input, { ...reserve, review: true }).events)
    assert.equal(result.outcome, 'confirmed')
    assert.equal(result.effects.length, 1)
    // Only the offline check may read the answer.
    const effect = result.effects[0]
    assert.equal(effect.target, input.changes.findLast(change => change.atMs <= effect.atMs)?.expected)
    correct++
    superseded += result.events.filter(e => e.kind === 'decision' && e.reason === 'superseded').length
  }
  assert.equal(superseded, 173)
  console.log(`第 2 号调度对照 · ${pairs} 组一致。四槽 reserve 红改蓝 · ${correct}/200 正确，拦截 ${superseded} 个旧候选`)
}

async function cancellation() {
  const stop = await integrate(inputFor('stop', seed, 2))
  untouched(stop)
  assert.equal(stop.events.filter(e => e.kind === 'cancel' && e.reason === 'stopped' && e.atMs === 200).length, 3)
  assert.equal(stop.events.filter(e => e.kind === 'lateWire' && e.callback === 'finish').length, 3)

  const timeout = await integrate(inputFor('timeout', seed, 0))
  untouched(timeout)
  assert.equal(timeout.events.filter(e => e.kind === 'cancel' && e.reason === 'timeout').length, 9)
  assert.equal(timeout.events.filter(e => e.kind === 'lateWire' && e.callback === 'finish').length, 12)
  const recovered = await integrate(inputFor('timeout', seed, 1))
  assert.deepEqual(recovered.effects, [{ atMs: 900, callId: 'call-6', round: '1', target: 'blue' }])
  assert.equal(recovered.events.filter(e => e.kind === 'cancel' && e.reason === 'timeout').length, 5)

  const tie = await integrate(inputFor('tie', seed, 2))
  assert.equal(tie.effects[0].atMs, 720)
  assert(!tie.events.some(e => e.kind === 'cancel' && e.reason === 'timeout'))
  const halted = await integrate({ ...direct, captures: [0, 1, 100], stopMs: 100 }, { policy: { mode: 'visible', limit: 1 } })
  untouched(halted)
  assert(halted.events.some(e => e.kind === 'abandon' && e.frameId === 2))
  assert(!halted.events.some(e => e.kind === 'capture' && e.atMs === 100))
  const cutoff = await integrate({ ...direct, endMs: 99 })
  untouched(cutoff)
  assert(cutoff.events.some(e => e.kind === 'lateWire' && e.callback === 'finish' && e.atMs === 100))

  for (const [reason, update] of [['revision', { revision: 2 }], ['task', { task: 2 }], ['window', { windowId: 'new' }]] as const) {
    const changed = { atMs: 100, view: { ...view, ...update }, expected: null }
    const expired = await integrate({ ...direct, changes: [...direct.changes, changed] })
    untouched(expired)
    assert(expired.events.some(e => e.kind === 'decision' && e.reason === reason))
  }
  console.log('叫停、放弃待发帧、截止、超时补位、同毫秒顺序和两帧间现场变更通过')
}

async function evidence() {
  const input = inputFor('conflict', seed, 2)
  input.captures = [0, 102, 182]
  input.timing = frame => ({ ...timing(), ttftMs: frame === 1 ? 220 : 10 })
  // Frame 1 finishes its red line after frame 2 has published blue.
  // The trigger reads frame 3 twice. A map keyed only by frame would collide.
  for (const change of input.changes) Object.defineProperty(change, 'expected', {
    get() { throw Error('执行路径读取了计分答案') },
  })
  const reversed = await integrate(input)
  assert.deepEqual(reversed.events.flatMap(e => e.kind === 'token' && e.fact ? [[e.id, e.atMs]] : []), [[2, 142], [1, 250]])
  assert.deepEqual(reversed.events.flatMap(e => e.kind === 'request' && e.frameId === 3 ? [e.id] : []), [3, 4])
  assert.deepEqual(reversed.effects, [{ atMs: 282, callId: 'call-3', round: '1', target: 'blue' }])
  assert(reversed.events.some(e => e.kind === 'decision' && e.latest?.frameId === 2))
  assert(reversed.events.some(e => e.kind === 'lateWire' && e.id === 1 && e.callback === 'finish'))

  const cue = inputFor('cue', seed, 2)
  const pieces = ['cu', 'e 1 r', 'ed', '\nnext', ' cue 1 blue\n']
  const split = await integrate(cue, { edit: (e, s) =>
    s.id === 1 && e.type === 'text_delta' ? [{ ...e, delta: pieces.shift() ?? '' }] : [e] })
  assert.deepEqual(split.events.flatMap(e => e.kind === 'token' && e.fact ? [[e.text, e.atMs]] : []), [['\nnext', 327]])
  assert.equal(split.effects[0].target, 'red')
  for (const prefix of ['', 'cue 1 red', 'cue 2 red\n', 'select 1 red\n', 'cue 1 reddish\n']) {
    // The hidden delta, final message and partial all contain tempting material.
    const noCue = await integrate(cue, { edit: (e, s) => s.id === 1 && e.type === 'text_delta'
      ? [{ ...e, delta: e.delta === 'cue ' ? prefix : '' }] : [e] })
    untouched(noCue)
    assert(!noCue.events.some(e => e.kind === 'token' && e.fact))
  }
  console.log('乱序更正、同帧多分支、跨块和不完整线索、隐藏推理、计分隔离通过')
}

type Done = Extract<AssistantMessageEvent, { type: 'done' }>
function terminal(change: (e: Done, call: ToolCall) => AssistantMessageEvent[]): Edit {
  return event => {
    if (event.type !== 'done') return [event]
    const call = event.message.content.find(block => block.type === 'toolCall')
    assert(call)
    return change(event, call)
  }
}

function calls(...changes: Partial<ToolCall>[]): Edit {
  return terminal((e, call) => [{ ...e, message: { ...e.message, content: changes.map(change => ({ ...call, ...change })) } }])
}

async function batches() {
  const bad: [string, string, Edit][] = [
    ['参数流未闭合', 'incomplete', e => e.type === 'toolcall_end' || (e.type === 'toolcall_delta' && e.delta.endsWith('}')) ? [] : [e]],
    ['缺 done', 'incomplete', terminal(() => [])],
    ['终态不符', 'incomplete', terminal(e => [{ ...e, reason: 'stop' }])],
    ['后半批解析失败', 'incomplete', calls({}, { id: 'second', argumentsError: 'broken' })],
    ['重复 ID', 'incomplete', calls({}, {})],
    ['空 ID', 'incomplete', calls({ id: '' })],
    ['多调用', 'toolUse', calls({}, { id: 'second' })],
    ['缺参数', 'toolUse', calls({ arguments: { target: 'blue' } })],
    ['额外参数', 'toolUse', calls({ arguments: { round: '1', target: 'blue', extra: true } })],
    ['参数类型', 'toolUse', calls({ arguments: { round: 1, target: 'blue' } })],
    ['非法目标', 'toolUse', calls({ arguments: { round: '1', target: 'green' } })],
    ['其他工具', 'toolUse', calls({ name: 'other' })],
    ['命名空间', 'toolUse', calls({ namespace: 'other' })],
    ['纯文本动作', 'stop', terminal(e => [{ ...e, reason: 'stop', message: { ...e.message, stopReason: 'stop',
      content: e.message.content.filter(block => block.type === 'text') } }])],
    ['仅隐藏推理', 'incomplete', terminal(e => [{ ...e, reason: 'stop', message: { ...e.message, stopReason: 'stop',
      content: e.message.content.filter(block => block.type === 'thinking') } }])],
    ['stop 携带调用', 'stop', terminal(e => [{ ...e, reason: 'stop', message: { ...e.message, stopReason: 'stop' } }])],
  ]
  for (const reason of ['length', 'deferred'] as const) bad.push([reason, reason,
    terminal(e => [{ ...e, reason, message: { ...e.message, stopReason: reason } }])])
  for (const reason of ['aborted', 'error'] as const) bad.push([reason, reason,
    terminal(e => [{ type: 'error', reason, error: { ...e.message, stopReason: reason } }])])
  for (const [label, reason, edit] of bad) {
    const result = await integrate(direct, { edit })
    untouched(result)
    assert.deepEqual(result.events.flatMap(e => e.kind === 'piFinish' ? [[e.reason, e.eligible]] : []), [[reason, false]], label)
    assert(!result.events.some(e => e.kind === 'decision'), label)
  }
  for (const [reason, round, target] of [['unsupported', '1', 'red'], ['invalid', '2', 'blue']]) {
    const result = await integrate(direct, { edit: calls({ arguments: { round, target } }) })
    untouched(result)
    assert(result.events.some(e => e.kind === 'decision' && e.reason === reason))
  }
  const failed = terminal(e => [{ type: 'error', reason: 'error', error: { ...e.message, stopReason: 'error' } }])
  const retry = await integrate({ ...direct, captures: [0, 1] }, {
    edit: (event, input) => input.id === 1 ? failed(event, input) : [event],
  })
  assert.deepEqual(retry.effects, [{ atMs: 101, callId: 'call-2', round: '1', target: 'blue' }])
  assert.deepEqual(retry.events.flatMap(e => e.kind === 'decision' ? [e.id] : []), [2])
  console.log(`${bad.length} 种流或批次异常、无来源动作、错误轮号和失败后补选通过`)
}

async function receipts() {
  const duplicate = await integrate({ ...direct, captures: [0, 0] }, { edit: terminal(e => [e, e]) })
  assert.deepEqual(duplicate.effects, [{ atMs: 100, callId: 'call-1', round: '1', target: 'blue' }])
  assert.equal(duplicate.events.filter(e => e.kind === 'select').length, 1)
  assert(duplicate.events.some(e => e.kind === 'lateWire' && e.id === 2 && e.callback === 'finish' && e.atMs === 100))
  for (const tool of ['throw', 'block', 'missingAck', 'wrongAck'] as const) {
    const unconfirmed = tool === 'missingAck' || tool === 'wrongAck'
    const result = await integrate(inputFor('conflict', seed, 2), { tool })
    assert(result.events.some(e => e.kind === 'decision' && e.reason === 'commit' && e.atMs === 961))
    assert.equal(result.selected?.id, 5)
    assert.equal(result.events.filter(e => e.kind === 'execute').length, tool === 'block' ? 0 : 1)
    assert.equal(result.effects.length, unconfirmed ? 1 : 0)
    assert.equal(result.outcome, unconfirmed ? 'unconfirmed' : 'failed')
    assert.deepEqual(result.events.flatMap(e => e.kind === 'receipt' ? [[e.isError, e.confirmed]] : []),
      [[!unconfirmed, false]])
  }
  console.log('同键并发、重复终态、工具异常、原生拦截、缺失或错配回执通过')
}

await repeat()
await paired()
await cancellation()
await evidence()
await batches()
await receipts()
console.log('每轮均已核对 Agent 空闲、分支终态、请求信号、流读取器、工具和时钟队列')
