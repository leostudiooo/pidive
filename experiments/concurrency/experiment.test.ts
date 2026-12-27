// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { expect, test } from 'bun:test'
import { replay, score, summarize } from './experiment'
import { defaults, inputFor, limits, scenarios, type Input } from './scenes'
import { modes, type Policy } from './scheduler'
import { run } from './run'

const policy: Policy = { mode: 'trigger', limit: 4 }
const tie = inputFor('tie', defaults.seed, 0)

test('同刻先采集再到线索，最后一个 token、完成、超时顺序固定', () => {
  const { events, metrics } = replay(tie, { ...policy, limit: 8 })
  const at = events.filter(e => e.atMs === 240)
  const forks = at.filter(e => e.kind === 'fork')
  expect(at[0].kind).toBe('capture')
  expect(forks.map(f => [f.snapshot.frame.id, f.fact, f.fresh])).toEqual([[4, false, true], [4, true, false]])
  expect(forks[0].snapshot.branches[0].text).toMatch(/^cue 1 (blue|red)$/)
  expect(forks[1].snapshot.branches[0].text).toBe(forks[0].snapshot.branches[0].text + '\n')
  const replies = events.filter(e => e.kind === 'finish' && e.atMs === 720)
  expect(replies).toMatchObject([{ id: 4, candidate: undefined }, { id: 5, candidate: { key: 'select/1' } }])
  expect(metrics).toMatchObject({ latencyMs: 640, timeouts: 0, commits: 1 })
  expect(replay(tie, policy).metrics.latencyMs).toBe(880)
  expect(replay(tie, { ...policy, mode: 'reserve' }).metrics.latencyMs).toBe(640)
  expect(replay(tie, { limit: 1, mode: 'reserve' }).metrics)
    .toEqual(replay(tie, { limit: 1, mode: 'completed' }).metrics)
})

test('控制优先于采集、完成和超时，窗口截止允许完成，不补发或延长时间', () => {
  const input: Input = { ...inputFor('timeout', 0, 0), timing: tie.timing,
    timeoutMs: 480, captures: [0, 480], endMs: 960 }
  const stopped = replay({ ...input, stopMs: 480 }, policy)
  expect(stopped.metrics).toMatchObject({ outcome: 'stopped', requests: 1, commits: 0, timeouts: 0, lateFinishes: 1 })
  expect(stopped.events.filter(e => e.atMs === 480).map(e => e.kind)).toEqual(['stop', 'cancel', 'late', 'late'])
  const before = replay({ ...input, captures: [0, 400], endMs: 479 }, { ...policy, limit: 1 })
  expect(before.metrics).toMatchObject({ latencyMs: null, cutoffs: 1, noOutput: 1, abandoned: 1 })
  const exact = replay({ ...input, captures: [0, 400], endMs: 480 }, { ...policy, limit: 1 })
  expect(exact.metrics).toMatchObject({ latencyMs: 480, requests: 1, commits: 1, timeouts: 0, abandoned: 1 })
  const timed = replay({ ...input, timeoutMs: 479 }, policy)
  expect(timed.metrics).toMatchObject({ outcome: 'timeout', commits: 0, timeouts: 2, lateFinishes: 2 })
})

test('改变未来画面不影响已启动的分支，改变计分答案不影响派发、输出或裁决', () => {
  const seen = replay(tie, policy)
  const flipped = tie.changes.map(c => ({ ...c, expected: c.expected === 'blue' ? 'red' : 'blue' }))
  const other = replay({ ...tie, changes: flipped }, policy)
  expect(other.events).toEqual(seen.events)
  expect(other.metrics).toMatchObject({ wrong: 1, outcome: 'failure', latencyMs: null })
  const extra = { atMs: 600, view: { ...tie.changes[1].view, image: 'cue 2 blue', revision: 3 }, expected: null }
  const changed = replay({ ...tie, changes: [...tie.changes, extra] }, policy)
  expect(changed.events.filter(e => e.atMs < 600)).toEqual(seen.events.filter(e => e.atMs < 600))
  expect(changed.events.filter(e => e.kind === 'finish' && e.id <= 6))
    .toEqual(seen.events.filter(e => e.kind === 'finish' && e.id <= 6))
  expect(changed.events.flatMap(e => e.kind === 'decision' ? [[e.id, e.reason]] : []))
    .toEqual([[5, 'revision'], [6, 'revision']])
  expect(changed.metrics).toMatchObject({ commits: 0, rejected: 2 })
})

test('冲突反例可定位，旧指令先提交后，正确候选也只能去重', () => {
  const input = inputFor('conflict', defaults.seed, 2)
  const normal = replay(input, policy)
  const reserved = replay(input, { ...policy, mode: 'reserve' })
  expect(normal.metrics).toMatchObject({ latencyMs: 801, wrong: 0, commits: 1 })
  expect(reserved.events.flatMap(e => e.kind === 'token' && e.fact ? [e.atMs] : [])).toEqual([327, 363])
  expect(reserved.events.filter(e => e.kind === 'decision').slice(0, 2)).toMatchObject([
    { atMs: 730, reason: 'commit', action: { target: 'red' } },
    { atMs: 961, reason: 'duplicate', action: { target: 'blue' } },
  ])
  expect(reserved.metrics).toMatchObject({ outcome: 'failure', commits: 1, wrong: 1, latencyMs: null })
})

test('冲突按源帧消解，迟到的旧线索和其他轮次不覆盖新指令', () => {
  const input = inputFor('conflict', defaults.seed, 0)
  const reordered = replay({ ...input, captures: [0, 80, 640],
    timing: id => ({ ttftMs: id === 1 ? 300 : 100, gapsMs: Array(9).fill(30) }) }, { ...policy, mode: 'visible' })
  expect(reordered.events.flatMap(e => e.kind === 'finish' ? [e.id] : [])).toEqual([2, 1, 3])
  expect(reordered.metrics).toMatchObject({ outcome: 'success', wrong: 0 })
  const stale = inputFor('stale', defaults.seed, 0)
  const missed = replay({ ...stale, captures: [0, 80, 640] }, { ...policy, mode: 'visible' })
  expect(missed.metrics).toMatchObject({ rejected: 1, commits: 0, candidates: 1, wrong: 0, outcome: 'failure' })
})

test('同种子同帧使用相同首 token 和每个解码间隔，试次与种子影响相位和服务时间', () => {
  const profile = (seed: number, trial: number) => {
    const input = inputFor('cue', seed, trial)
    return [input.captures[1], input.timing(1).ttftMs, input.timing(1).gapsMs]
  }
  expect(profile(11, 1)).toEqual(profile(11, 1))
  for (const other of [profile(11, 2), profile(12, 1)]) {
    profile(11, 1).forEach((value, i) => expect(value).not.toEqual(other[i]))
  }
  const input = inputFor('cue', 11, 1)
  const original = replay(input, policy)
  for (const mode of modes) for (const limit of limits) {
    const { events } = replay(input, { mode, limit })
    expect(events.filter(e => e.kind === 'capture')).toEqual(original.events.filter(e => e.kind === 'capture'))
    for (const fork of events.filter(e => e.kind === 'fork')) {
      const timing = input.timing(fork.snapshot.frame.id)
      let time = fork.atMs
      const expected = [timing.ttftMs, ...timing.gapsMs].map(ms => time += ms).filter(t => t <= input.endMs)
      const actual = events.flatMap(e => e.kind === 'token' && e.id === fork.snapshot.id ? [e.atMs] : [])
      expect(actual).toEqual(expected)
    }
  }
  expect(replay(inputFor('cue', 11, 1), policy)).toEqual(original)
})

test('逐事件核对 200 组的名额、帧去向、候选唯一裁决和停止边界', () => {
  for (const scenario of scenarios) for (const mode of modes) for (const limit of limits) {
    const { events, metrics } = replay(inputFor(scenario, 23, 0), { mode, limit })
    const active = new Set<number>(), waiting = new Set<number>()
    let stopped = false, previous = -1
    for (const [i, e] of events.entries()) {
      if (e.atMs < previous) throw Error('时间倒退')
      previous = e.atMs
      if (e.kind === 'stop') stopped = true
      if (e.kind === 'capture') waiting.add(e.frame.id)
      if ((e.kind === 'skip' || e.kind === 'abandon') && !waiting.delete(e.frameId)) throw Error('重复丢帧')
      if (e.kind === 'fork') {
        if (stopped || active.has(e.snapshot.id)) throw Error('非法派发')
        if (e.fresh !== waiting.delete(e.snapshot.frame.id) || waiting.size) throw Error('非最新帧')
        active.add(e.snapshot.id)
        if (active.size > limit || active.size !== e.active) throw Error('并发计数')
      }
      if (e.kind === 'token' && !active.has(e.id)) throw Error('非活跃 token')
      if ((e.kind === 'cancel' || e.kind === 'finish') && !active.delete(e.id)) throw Error('重复释放')
      if (e.kind === 'finish' && e.candidate) {
        const next = events[i + 1]
        if (next.kind !== 'decision' || next.id !== e.id || next.atMs !== e.atMs) throw Error('裁决缺失')
      }
    }
    expect([active.size, waiting.size, metrics.afterStop, metrics.commits > 1]).toEqual([0, 0, 0, false])
    expect(metrics.candidates).toBe(metrics.commits + metrics.duplicates + metrics.rejected)
    if (scenario !== 'conflict') expect(metrics.wrong).toBe(0)
  }
})

test('首个正确提交与失败、无候选、全超时、用户停止分别统计，P95 用最近秩', () => {
  const good = replay(tie, policy)
  const success = Array.from({ length: 20 }, (_, latencyMs) => ({ ...good.metrics, latencyMs }))
  const silent = replay(tie, { ...policy, mode: 'isolated' })
  const timeout = replay({ ...tie, timeoutMs: 100 }, policy)
  const stop = replay({ ...tie, stopMs: 80 }, policy)
  expect(summarize([...success, silent.metrics, timeout.metrics, stop.metrics])).toMatchObject({
    n: 23, success: 20, successPct: 2000 / 22, medianMs: 9.5, p95Ms: 18, noOutput: 3,
    noToken: 2, noCommit: 3, failure: 1, timeoutTrials: 1, stopped: 1,
  })
  expect(summarize([stop.metrics])).toMatchObject({ successPct: null, medianMs: null, p95Ms: null })
  const hit = good.events.find(e => e.kind === 'decision' && e.reason === 'commit')!
  expect(score(tie, [...good.events, { kind: 'stop', atMs: tie.endMs, task: 2 }, { ...hit, atMs: tie.endMs }]))
    .toMatchObject({ wrong: 1, afterStop: 1 })
})

test('CLI 支持配对、追踪和参数校验', () => {
  const args = ['--scenario', 'conflict', '--mode', 'reserve', '--limit', '4', '--trial', '2']
  expect(JSON.parse(run([...args, '--json', '--against', 'trigger']))[0])
    .toMatchObject({ lost: 1, gained: 0, wrong: 1 })
  expect(JSON.parse(run([...args, '--trace'])).metrics.wrong).toBe(1)
  for (const invalid of [['--limit', '3'], ['--trials', '0'], ['--mode', 'other'], ['--seed', '-1'],
    ['--trace'], ['--trial', '0', '--trials', '2']]) expect(() => run(invalid)).toThrow()
})

test('完整默认矩阵与紧凑结果逐字节一致', async () => {
  const saved = await Bun.file(new URL('./results.tsv', import.meta.url)).text()
  expect(run([]) + '\n').toBe(saved)
}, 60_000)

test('复核拒绝过时的红色，蓝色仍能取得同一操作键', () => {
  const input = inputFor('conflict', defaults.seed, 2)
  const { events, metrics } = replay(input, { mode: 'reserve', limit: 4, review: true })
  expect(events.filter(e => e.kind === 'decision').slice(0, 2)).toMatchObject([
    { atMs: 730, id: 4, reason: 'superseded', source: { frameId: 1, round: '1', target: 'red' },
      latest: { frameId: 2, target: 'blue' } },
    { atMs: 961, id: 5, reason: 'commit', action: { key: 'select/1', target: 'blue' } },
  ])
  expect(metrics).toMatchObject({ commits: 1, wrong: 0, latencyMs: 801 })
  const changed = { ...input, changes: input.changes.map(c => ({ ...c, expected: 'red' })) }
  expect(replay(changed, { mode: 'reserve', limit: 4, review: true }).events).toEqual(events)
})

test('更正尚未完整公开时不能预知答案，分别统计迟到与跳帧', () => {
  const input = inputFor('conflict', defaults.seed, 2)
  input.captures = [0, 80, 160, 300]
  input.timing = id => ({ ttftMs: id === 2 ? 500 : 10, gapsMs: Array(9).fill(10) })
  const options = { mode: 'visible', limit: 4, review: true } as const
  expect(replay(input, options).metrics).toMatchObject({ wrong: 1, lateCorrection: 1 })
  input.captures = [0, 160, 300]
  expect(replay(input, options).metrics).toMatchObject({ wrong: 1, lateCorrection: 0 })
})

test('复核配对矩阵可复现', async () => {
  expect(() => run(['--review', '--against', 'reserve'])).toThrow()
  const saved = await Bun.file(new URL('./reviewed.tsv', import.meta.url)).text()
  expect(run(['--review']) + '\n').toBe(saved)
}, 60_000)
