// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { VirtualClock } from './clock'
import { summarize } from './metrics'
import {
  infer, MockExecutor, scheduleScene, settings, timingFor,
  type Action, type DelayOverride, type Frame, type Observation, type Scenario, type Settings, type Timing,
} from './simulation'

export const strategies = ['serial', 'interrupt', 'bounded'] as const
export type Strategy = typeof strategies[number]
type Cancel = 'superseded' | 'stopped' | 'timeout' | 'end'
type Rejection = Exclude<ReturnType<MockExecutor['decide']>, 'valid'>
type Link = { requestId: number; frameId: number }
type EventData =
  | Observation
  | { kind: 'queue'; frameId: number; waiting: number }
  | ({ kind: 'dispatch'; waitMs: number; active: number; timing: Timing } & Link)
  | ({ kind: 'token'; ttftMs: number; late: boolean } & Link)
  | ({ kind: 'complete'; action: Action; ageMs: number; late: boolean } & Link)
  | ({ kind: 'cancel'; reason: Cancel } & Link)
  | ({ kind: 'commit'; reason: 'valid'; action: Action; ageMs: number } & Link)
  | { kind: 'drop'; frameId: number; requestId?: number; reason: Cancel | Rejection }
  | { kind: 'end'; waiting: number; active: number }
export type ReplayEvent = EventData & { atMs: number }

export function replay(scenario: Scenario, strategy: Strategy, overrides: Partial<Settings> = {},
  delay?: DelayOverride) {
  const config = settings(overrides)
  const clock = new VirtualClock()
  const executor = new MockExecutor()
  const limit = strategy === 'bounded' ? config.concurrency : 1
  const events: ReplayEvent[] = []
  const record = (data: EventData) => events.push({ ...data, atMs: clock.now })
  const waiting: Frame[] = []
  const active = new Map<number, (reason: Cancel) => void>()
  let live: Action
  let seenRevision = 0
  let stopped = false
  let sequence = 0

  function dispatch(frame: Frame) {
    const link = { frameId: frame.frameId, requestId: ++sequence }
    const sent = clock.now
    const timing = timingFor(scenario, frame, config, delay)
    let cancelled: Cancel | undefined
    const cancelModel = infer(clock, frame, timing, () => {
      record({ kind: 'token', ...link, ttftMs: clock.now - sent, late: !!cancelled })
    }, action => {
      const ageMs = clock.now - frame.atMs
      record({ kind: 'complete', ...link, action, ageMs, late: !!cancelled })
      const reason = stopped ? 'stopped' : cancelled ?? executor.decide(action, live)
      if (reason === 'valid') record({ kind: 'commit', ...link, action, ageMs, reason })
      else record({ kind: 'drop', ...link, reason })
      // 取消时已经释放了本地名额，晚到的回调不得占用或释放其他请求的名额。
      if (active.delete(link.requestId)) pump()
    })
    active.set(link.requestId, reason => {
      cancelled = reason
      cancelModel()
      active.delete(link.requestId)
      record({ kind: 'cancel', ...link, reason })
    })
    record({ kind: 'dispatch', ...link, waitMs: sent - frame.atMs, active: active.size, timing })
    clock.at(sent + config.timeoutMs, 'timeout', () => {
      const cancel = active.get(link.requestId)
      if (!cancel) return
      cancel('timeout')
      pump()
    })
  }

  function pump() {
    while (!stopped && clock.now < config.durationMs && active.size < limit && waiting.length) {
      dispatch(waiting.shift()!)
    }
  }

  function abandon(reason: Cancel) {
    for (const cancel of active.values()) cancel(reason)
    for (const frame of waiting) record({ kind: 'drop', frameId: frame.frameId, reason })
    waiting.length = 0
  }

  scheduleScene(clock, scenario, config, input => {
    record(input)
    if (input.kind === 'stop') {
      stopped = true
      abandon('stopped')
      return
    }
    live = input
    if (input.kind !== 'capture') return
    if (stopped) {
      record({ kind: 'drop', frameId: input.frameId, reason: 'stopped' })
      return
    }
    if (strategy === 'interrupt' && input.revision !== seenRevision) abandon('superseded')
    seenRevision = input.revision
    waiting.push(input)
    pump()
    if (waiting.length) record({ kind: 'queue', frameId: input.frameId, waiting: waiting.length })
  })
  clock.runUntil(config.durationMs)
  // 比较相同长度的实时窗口。结尾不额外等待最后一个请求跑完。
  const end = { kind: 'end', waiting: waiting.length, active: active.size } as const
  abandon('end')
  record(end)
  return { scenario, strategy, config, metrics: summarize(scenario, events), events }
}
