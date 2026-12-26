// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { VirtualClock } from './clock'

export const scenarios = ['move', 'clock', 'stop', 'churn'] as const
export type Scenario = typeof scenarios[number]

export const defaults = {
  frameMs: 100, ttftMs: 300, decodeMs: 100, concurrency: 2,
  changeMs: 200, durationMs: 1600, timeoutMs: 1000,
}
export type Settings = typeof defaults

export function settings(overrides: Partial<Settings> = {}): Settings {
  const config = { ...defaults, ...overrides }
  for (const [key, value] of Object.entries(config)) {
    const min = ['ttftMs', 'decodeMs'].includes(key) ? 0 : 1
    if (!Number.isSafeInteger(value) || value < min) throw Error(`${key} 必须是 ≥ ${min} 的安全整数`)
  }
  return config
}

type Side = 'left' | 'right'
export type Action = {
  task: number
  windowId: string
  revision: number
  target: Side
}
export type Frame = Action & { frameId: number; atMs: number; clockMs: number }
export type Observation =
  | ({ kind: 'capture' } & Frame)
  | ({ kind: 'move' } & Action)
  | { kind: 'stop'; task: number }

// 控件可在两帧之间移动。执行前能复核现场，模型只能收到最近采集的快照。
export function scheduleScene(clock: VirtualClock, scenario: Scenario, config: Settings,
  emit: (observation: Observation) => void) {
  let view: Action = { task: 1, windowId: 'demo', revision: 0, target: 'left' }
  let frameId = 0
  function move() {
    const target = view.target === 'left' ? 'right' : 'left'
    view = { ...view, revision: view.revision + 1, target }
    emit({ kind: 'move', ...view })
  }
  function capture() {
    if (scenario === 'churn' && frameId > 0) move()
    emit({ kind: 'capture', ...view, frameId: ++frameId, atMs: clock.now, clockMs: clock.now })
    const next = clock.now + config.frameMs
    if (next < config.durationMs) clock.at(next, 'capture', capture)
  }
  if (scenario === 'move') clock.at(config.changeMs, 'control', move)
  if (scenario === 'stop') clock.at(config.changeMs, 'control', () => {
    view = { ...view, task: view.task + 1 }
    emit({ kind: 'stop', task: view.task })
  })
  clock.at(0, 'capture', capture)
}

export type Timing = { ttftMs: number; decodeMs: number; deliverAfterCancel: boolean }
export type DelayOverride = (frame: Frame) => Partial<Timing>

export function timingFor(scenario: Scenario, frame: Frame, config: Settings, override?: DelayOverride): Timing {
  // 叫停对照故意让服务端继续返回，并让最早发出的请求最后完成。
  const lag = scenario === 'stop' && frame.frameId === 1 ? config.changeMs + config.frameMs : 0
  const timing = {
    ttftMs: config.ttftMs, decodeMs: config.decodeMs + lag,
    deliverAfterCancel: scenario === 'stop', ...override?.(frame),
  }
  for (const ms of [timing.ttftMs, timing.decodeMs]) {
    if (!Number.isSafeInteger(ms) || ms < 0) throw Error('模拟模型延迟必须是非负整数')
  }
  return timing
}

// 模型只看派发时的快照。首 token 回调拿不到可执行的动作。
export function infer(clock: VirtualClock, frame: Frame, timing: Timing,
  token: () => void, complete: (action: Action) => void) {
  const { task, windowId, target, revision } = frame
  const first = clock.now + timing.ttftMs
  let cancelled = false
  clock.at(first, 'token', () => {
    if (!cancelled || timing.deliverAfterCancel) token()
  })
  clock.at(first + timing.decodeMs, 'complete', () => {
    if (!cancelled || timing.deliverAfterCancel) complete({ task, windowId, target, revision })
  })
  return () => { cancelled = true }
}

export class MockExecutor {
  private committed = new Set<string>()

  decide(action: Action, current: Action) {
    if (action.task !== current.task) return 'stale-task'
    if (action.windowId !== current.windowId) return 'stale-window'
    if (action.revision !== current.revision || action.target !== current.target) return 'stale-target'
    const key = JSON.stringify([action.task, action.windowId, action.revision, action.target])
    if (this.committed.has(key)) return 'duplicate'
    this.committed.add(key)
    return 'valid'
  }
}
