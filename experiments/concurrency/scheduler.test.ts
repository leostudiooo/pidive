// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { expect, test } from 'bun:test'
import { VirtualClock } from '../replay/clock'
import { Branches, type Worker } from '../stream/branches'
import { mockWorker } from './model'
import { inputFor, type View } from './scenes'
import { Scheduler, modes, type Event, type Frozen, type Policy } from './scheduler'

const action = { key: 'select/1', target: 'blue' }

function setup(limit = 4, mode: Policy['mode'] = 'visible') {
  const clock = new VirtualClock()
  const calls: Parameters<Worker>[] = []
  const events: Event[] = []
  const live: View = { task: 1, windowId: 'demo', revision: 1, image: 'buttons 1 blue red' }
  let current = live
  const scheduler = new Scheduler(clock, { limit, mode, timeoutMs: 50, endMs: 200 },
    (...args) => { calls.push(args) }, () => current, e => events.push(e))
  const frame = (id: number) => scheduler.observe({ ...current, id, atMs: clock.now })
  const update = (change: Partial<View>) => { current = { ...live, ...change } }
  return { clock, calls, events, scheduler, frame, update, snapshot: (i: number) => calls[i][0] as Frozen }
}

test('保存所有活跃增量、空前缀、完整公共历史，分叉后不随回调改变', () => {
  const { clock, calls, frame, snapshot } = setup(5)
  frame(1)
  calls[0][1]('A')
  frame(2)
  clock.runUntil(1)
  calls[0][1]('B')
  calls[1][1]('C')
  frame(3)
  frame(4)
  const before = snapshot(3)
  const candidate = { ...action }
  calls[0][1]('D')
  calls[0][2](candidate)
  candidate.target = 'red'
  frame(5)
  const after = snapshot(4)
  expect(snapshot(1).branches[0].text).toBe('A')
  expect(before.branches.map(b => [b.text, b.done])).toEqual([['AB', false], ['C', false], ['', false]])
  expect(before.branches[0].deltas.map(d => [d.atMs, d.text])).toEqual([[0, 'A'], [1, 'B']])
  expect(before.commits).toEqual([])
  expect(before.history.map(h => h.kind)).toEqual(['user'])
  expect(after.branches[0]).toMatchObject({ text: 'ABD', done: true, candidate: action })
  expect(after.commits).toEqual(['select/1'])
  expect(after.history.map(h => h.kind)).toEqual(['user', 'action', 'result'])
  for (const item of [after, after.frame, after.branches, ...after.branches, after.branches[0].candidate,
    after.branches[0].deltas, ...after.branches[0].deltas, after.history, ...after.history, after.commits]) {
    expect(Object.isFrozen(item)).toBe(true)
  }
})

test('审计快照保留原文，各组只能读到自己可继承的分支', () => {
  for (const mode of modes) {
    const { calls, frame, events, snapshot } = setup(4, mode)
    frame(1)
    calls[0][1]('done')
    calls[0][2]()
    frame(2)
    calls[1][1]('prefix')
    frame(3)
    const expected = mode === 'isolated' ? [] : mode === 'completed' ? ['done'] : ['done', 'prefix']
    expect(snapshot(2).branches.map(b => b.text)).toEqual(expected)
    const forks = events.filter(e => e.kind === 'fork')
    expect(forks[2].snapshot.branches.map(b => b.text)).toEqual(['done', 'prefix'])
  }
})

test('满载时多次触发只保留最新帧，重复完成不会释放别人的名额', () => {
  const { frame, calls, events, snapshot } = setup(1, 'trigger')
  frame(1); frame(2)
  calls[0][1]('fact', true)
  frame(3); frame(4); frame(3)
  calls[0][2]()
  frame(5)
  calls[0][2](action)
  calls[0][1]('late', true)
  expect(calls).toHaveLength(2)
  expect(snapshot(1).frame.id).toBe(4)
  expect(events.flatMap(e => e.kind === 'skip' ? [e.frameId] : [])).toEqual([2, 3])
  calls[1][2](action)
  expect(snapshot(2).frame.id).toBe(5)
  expect(snapshot(2).branches[0].text).toBe('fact')
  expect(events.filter(e => e.kind === 'decision')).toHaveLength(1)
})

test('超时立即取消并补位，残缺文本不会变成完成输出，迟到回调无权再释放', () => {
  for (const mode of ['visible', 'completed'] as const) {
    const { frame, clock, calls, events, snapshot } = setup(1, mode)
    frame(1); frame(2)
    calls[0][1]('select 1 blue')
    clock.runUntil(50)
    expect(calls[0][3].aborted).toBe(true)
    expect(snapshot(1).branches).toEqual([])
    expect(events.filter(e => e.kind === 'fork')[1].snapshot.branches[0])
      .toMatchObject({ state: 'timeout', done: false, text: 'select 1 blue' })
    frame(3)
    calls[0][2](action)
    expect(calls).toHaveLength(2)
    expect(events.some(e => e.kind === 'decision')).toBe(false)
    calls[1][2](action)
    expect(snapshot(2).commits).toEqual([action.key])
  }
})

test('同步复核任务、窗口、控件、操作键和重复动作，不依赖下一次采集', () => {
  const { calls, events, frame, update } = setup(8)
  for (let i = 1; i <= 7; i++) frame(i)
  update({ task: 2 }); calls[0][2](action)
  update({ windowId: 'other' }); calls[1][2](action)
  update({ revision: 3 }); calls[2][2](action)
  update({}); calls[3][2]({ ...action, target: 'unknown' })
  calls[4][2]({ ...action, key: 'select/2' })
  calls[5][2](action)
  calls[6][2]({ ...action, target: 'red' })
  expect(events.flatMap(e => e.kind === 'decision' ? [e.reason] : []))
    .toEqual(['task', 'window', 'revision', 'invalid', 'invalid', 'commit', 'duplicate'])
})

test('停止时即使 abort 监听器同步返回其他请求也不能提交或派发', () => {
  const { scheduler, calls, frame, events } = setup(2)
  frame(1); frame(2); frame(3)
  calls[0][3].addEventListener('abort', () => calls[1][2](action))
  scheduler.close('stopped')
  frame(4)
  expect(calls).toHaveLength(2)
  expect(calls.every(c => c[3].aborted)).toBe(true)
  expect(events.filter(e => e.kind === 'decision')).toEqual([])
  expect(events.filter(e => e.kind === 'abandon')).toEqual([{ kind: 'abandon', frameId: 3 }])
})

test('同一个模拟 Worker 可以直接交给现有 stream/Branches', () => {
  const clock = new VirtualClock()
  const { timing } = inputFor('tie', 1, 0)
  const hits: string[] = []
  const worker: Worker = mockWorker(clock, timing)
  const stream = new Branches(2, worker, a => { hits.push(a.target); return true })
  stream.observe({ id: 1, revision: 1, image: 'cue 1 blue' })
  clock.runUntil(240)
  stream.observe({ id: 2, revision: 2, image: 'buttons 1 blue red' })
  clock.runUntil(720)
  expect(hits).toEqual(['blue'])
})
