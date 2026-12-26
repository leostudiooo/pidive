// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { describe, expect, test } from 'bun:test'
import { VirtualClock } from './clock'
import { summarize } from './metrics'
import { replay, strategies, type ReplayEvent } from './replay'
import { MockExecutor, scenarios, settings } from './simulation'

describe('时序与计分', () => {
  test('虚拟时间在同一毫秒按阶段、注册顺序推进，不能倒退', () => {
    const clock = new VirtualClock()
    const seen: string[] = []
    for (const phase of ['complete', 'capture', 'control', 'token', 'timeout'] as const) {
      clock.at(30, phase, () => seen.push(phase))
    }
    clock.at(30, 'token', () => seen.push('second'))
    clock.runUntil(29)
    expect(seen).toEqual([])
    clock.runUntil(30)
    expect(seen).toEqual(['control', 'capture', 'token', 'second', 'complete', 'timeout'])
    expect(() => clock.at(29, 'capture', () => {})).toThrow()
    expect(() => clock.runUntil(29)).toThrow()
  })

  test('各策略回放同一帧序列，重复运行事件和指标完全一致', () => {
    for (const scenario of scenarios) {
      const frames = replay(scenario, 'serial').events.filter(e => e.kind === 'capture')
      expect(frames).toHaveLength(16)
      for (const strategy of strategies) {
        const result = replay(scenario, strategy)
        expect(result).toEqual(replay(scenario, strategy))
        expect(result.events.filter(e => e.kind === 'capture')).toEqual(frames)
        expect(result.metrics.misoperations).toBe(0)
      }
    }
  })

  test('右移到正确完整动作包含排队和解码，回复间隔单独统计', () => {
    const rows = strategies.map(strategy => {
      const { events, metrics } = replay('move', strategy)
      const commit = events.find(e => e.kind === 'commit')
      expect(commit).toMatchObject({ frameId: 3, action: { target: 'right' }, atMs: metrics.firstCorrectAtMs })
      expect(metrics.referenceMs).toBe(200)
      expect(metrics.commits).toBe(1)
      return [metrics.latencyMs, metrics.replyGapsMs, metrics.peakWaiting, metrics.endWaiting, metrics.peakActive]
    })
    expect(rows).toEqual([
      [1000, [400, 400, 400], 12, 12, 1],
      [400, [400, 400], 10, 10, 1],
      [600, [100, 300, 100, 300, 100, 300], 8, 8, 2],
    ])
  })

  test('只有首 token 时不能执行，窗口结束也不补算成功', () => {
    const { events, metrics } = replay('move', 'interrupt', { durationMs: 550 })
    expect(events.find(e => e.kind === 'token')).toMatchObject({ atMs: 500, ttftMs: 300, frameId: 3 })
    expect(metrics).toMatchObject({
      tokens: 1, replies: 0, commits: 0, latencyMs: null, firstCorrectAtMs: null, outcome: 'deadline',
    })
    expect(replay('move', 'serial', { durationMs: 150 }).metrics.outcome).toBe('unobserved')
  })

  test('目标连变时取消至窗口末，无首 token、无回复、无正确动作', () => {
    const { events, metrics } = replay('churn', 'interrupt')
    expect(metrics).toMatchObject({
      requests: 16, superseded: 15, tokens: 0, replies: 0, commits: 0, latencyMs: null,
      outcome: 'deadline', medianGapMs: null, p95GapMs: null,
    })
    expect(events.filter(e => e.kind === 'cancel').at(-1)).toMatchObject({ reason: 'end', atMs: 1600 })
    expect(replay('churn', 'serial').metrics).toMatchObject({ replies: 4, stale: 4, latencyMs: null })
  })

  test('两帧间的移动使旧动作立即失效，重发等待新帧', () => {
    const { events, metrics } = replay('move', 'interrupt', { frameMs: 150, changeMs: 350 })
    expect(events.find(e => e.kind === 'drop')).toMatchObject({ reason: 'stale-target', atMs: 400 })
    expect(events.find(e => e.kind === 'dispatch' && e.frameId === 4)).toMatchObject({ atMs: 450 })
    expect(metrics).toMatchObject({ referenceMs: 350, firstCorrectAtMs: 850, latencyMs: 500 })
  })

  test('先前成功的左侧点击不能算右移成功，真实 0 ms 和无结果分开', () => {
    const early = replay('move', 'serial', { changeMs: 450, durationMs: 500 })
    expect(early.metrics).toMatchObject({ commits: 1, latencyMs: null, outcome: 'deadline' })
    const instant = replay('move', 'interrupt', { ttftMs: 0, decodeMs: 0 })
    expect(instant.metrics).toMatchObject({ latencyMs: 0, outcome: 'success', commits: 2 })
  })
})

describe('取消、晚到与执行裁决', () => {
  test('背景时钟逐帧变化不触发重发，多路相同动作只提交一次', () => {
    for (const strategy of strategies) {
      const { events, metrics } = replay('clock', strategy)
      expect(events.filter(e => e.kind === 'capture').map(e => e.clockMs))
        .toEqual(Array.from({ length: 16 }, (_, i) => i * 100))
      expect(metrics).toMatchObject({ superseded: 0, stale: 0, latencyMs: 400, commits: 1 })
      expect(metrics.duplicates).toBe(metrics.replies - 1)
      expect(events.find(e => e.kind === 'commit')).toMatchObject({ frameId: 1, ageMs: 400 })
    }
  })

  test('并发分支乱序完成，旧左侧结果不能覆盖右侧', () => {
    const { events, metrics } = replay('move', 'bounded', { changeMs: 100, durationMs: 850 },
      frame => frame.frameId === 1 ? { decodeMs: 500 } : {})
    expect(events.filter(e => e.kind === 'complete').map(e => e.requestId)).toEqual([2, 1])
    expect(events.find(e => e.kind === 'commit')).toMatchObject({ requestId: 2, atMs: 500 })
    expect(events.find(e => e.kind === 'drop')).toMatchObject({ requestId: 1, atMs: 800, reason: 'stale-target' })
    expect(metrics).toMatchObject({ commits: 1, latencyMs: 400, misoperations: 0 })
  })

  test('叫停优先于采集，旧结果故意最后返回，之后零派发、零提交', () => {
    for (const strategy of strategies) {
      const { events, metrics } = replay('stop', strategy)
      expect(events.find(e => e.kind === 'stop')).toMatchObject({ atMs: 200, task: 2 })
      expect(events.filter(e => e.kind === 'dispatch' && e.atMs >= 200)).toEqual([])
      const order = strategy === 'bounded' ? [2, 1] : [1]
      expect(events.flatMap(e => e.kind === 'complete' && e.late ? [e.frameId] : [])).toEqual(order)
      expect(events.flatMap(e => e.kind === 'drop' && e.reason === 'stopped' && e.requestId
        ? [e.frameId] : [])).toEqual(order)
      expect(metrics).toMatchObject({ outcome: 'stopped', commits: 0, commitsAfterStop: 0, latencyMs: null })
    }
  })

  test('叫停与完整动作同毫秒也不能提交', () => {
    const { events, metrics } = replay('stop', 'bounded', {}, () => ({ ttftMs: 50, decodeMs: 150 }))
    expect(events.find(e => e.kind === 'complete')).toMatchObject({ atMs: 200, late: true })
    expect(metrics.commits).toBe(0)
  })

  test('中断后模型仍返回，不能释放新请求的名额', () => {
    const { events, metrics } = replay('move', 'interrupt', {}, () => ({ deliverAfterCancel: true }))
    expect(events.find(e => e.kind === 'drop' && e.requestId === 1))
      .toMatchObject({ atMs: 400, reason: 'superseded' })
    expect(events.filter(e => e.kind === 'dispatch').slice(0, 3).map(e => e.atMs)).toEqual([0, 200, 600])
    expect(metrics).toMatchObject({ commits: 1, latencyMs: 400, peakActive: 1 })
  })

  test('请求超时后相同目标仍不可执行，恰在超时点完成则通过', () => {
    const { events, metrics } = replay('clock', 'serial', { timeoutMs: 350, durationMs: 800 },
      () => ({ deliverAfterCancel: true }))
    expect(events.filter(e => e.kind === 'drop' && e.reason === 'timeout').map(e => e.atMs))
      .toEqual([400, 750])
    expect(metrics).toMatchObject({ timeouts: 2, commits: 0, latencyMs: null, outcome: 'deadline' })
    expect(replay('clock', 'serial', { timeoutMs: 400 }).metrics)
      .toMatchObject({ timeouts: 0, commits: 1, latencyMs: 400 })
  })

  test('任务、窗口、移回原位的旧控件都不能复用动作', () => {
    const executor = new MockExecutor()
    const action = { task: 1, target: 'left', revision: 0, windowId: 'demo' } as const
    expect(executor.decide(action, { ...action, task: 2 })).toBe('stale-task')
    expect(executor.decide(action, { ...action, windowId: 'next' })).toBe('stale-window')
    expect(executor.decide(action, { ...action, revision: 2 })).toBe('stale-target')
    expect(executor.decide(action, action)).toBe('valid')
    expect(executor.decide({ ...action }, action)).toBe('duplicate')
  })

  test('独立审计能发现误点、重复提交和叫停后提交', () => {
    const { events } = replay('clock', 'serial')
    const valid = events.find(e => e.kind === 'commit')!
    const faults: ReplayEvent[] = [
      { ...valid, atMs: 1700, action: { ...valid.action, target: 'right' } },
      { ...valid, atMs: 1800 },
      { kind: 'stop', atMs: 1900, task: 2 },
      { ...valid, atMs: 2000 },
    ]
    expect(summarize('clock', [...events, ...faults])).toMatchObject({ misoperations: 3, commitsAfterStop: 1 })
  })
})

describe('配置与事件完整性', () => {
  test('默认回放与保存的逐事件记录一致', async () => {
    const saved = await Bun.file(new URL('./default.json', import.meta.url)).json()
    const runs = scenarios.flatMap(s => strategies.map(strategy => replay(s, strategy)))
    expect(runs).toEqual(saved)
  })

  test('帧间隔、两个模型阶段与并发上限可独立调节', () => {
    for (const concurrency of [1, 2, 4]) {
      const { events, metrics } = replay('clock', 'bounded', {
        concurrency, frameMs: 50, ttftMs: 120, decodeMs: 80, durationMs: 650,
      })
      expect(events.find(e => e.kind === 'token')?.atMs).toBe(120)
      expect(metrics).toMatchObject({ peakActive: concurrency, latencyMs: 200 })
      expect(events.filter(e => e.kind === 'capture')).toHaveLength(13)
    }
    for (const invalid of [{ concurrency: 0 }, { frameMs: 0 }, { decodeMs: -1 }, { ttftMs: 0.5 }]) {
      expect(() => settings(invalid)).toThrow()
    }
  })

  test('每帧都有去向，完整动作有唯一裁决，请求在窗口内闭合', () => {
    for (const scenario of scenarios) for (const strategy of strategies) {
      const { events } = replay(scenario, strategy)
      const active = new Set<number>()
      const pending = new Set<number>()
      const errors: ReplayEvent[] = []
      let previous = 0
      for (const [i, e] of events.entries()) {
        if (e.atMs < previous) errors.push(e)
        previous = e.atMs
        if (e.kind === 'capture') pending.add(e.frameId)
        if (e.kind === 'dispatch' || (e.kind === 'drop' && !e.requestId)) {
          if (!pending.delete(e.frameId)) errors.push(e)
        }
        if (e.kind === 'dispatch') active.add(e.requestId)
        if (e.kind === 'cancel' || (e.kind === 'complete' && !e.late)) {
          if (!active.delete(e.requestId)) errors.push(e)
        }
        if (e.kind === 'complete') {
          const next = events[i + 1]
          if ((next.kind !== 'commit' && next.kind !== 'drop') || next.requestId !== e.requestId ||
              next.atMs !== e.atMs || !next.reason) errors.push(e)
        }
      }
      expect({ errors, pending: pending.size, active: active.size }).toEqual({ errors: [], pending: 0, active: 0 })
    }
  })
})
