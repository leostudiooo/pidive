// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import type { Frame } from '../stream/branches'

export const scenarios = ['cue', 'conflict', 'stale', 'move', 'churn', 'stop', 'timeout', 'tie'] as const
export type Scenario = typeof scenarios[number]
export const limits = [1, 2, 4, 8, 16] as const
export const defaults = { seed: 20261226, trials: 200, periodMs: 80, endMs: 1440, timeoutMs: 800 }
export type View = Omit<Frame, 'id'> & Readonly<{ task: number; windowId: string }>
export type Capture = View & Frame & Readonly<{ atMs: number }>
export type Change = { atMs: number; view: View; expected: string | null }
export type Timing = { ttftMs: number; gapsMs: readonly number[] }
export type Input = {
  changes: Change[]
  captures: number[]
  referenceMs: number | null
  stopMs?: number
  endMs: number
  timeoutMs: number
  timing: (frameId: number) => Timing
}

// Mulberry32. Independent streams for scene, phase and each physical frame.
function random(seed: number) {
  return (min: number, max: number) => {
    seed = (seed + 0x6d2b79f5) | 0
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x)
    const unit = ((x ^ (x >>> 14)) >>> 0) / 4294967296
    return min + Math.floor(unit * (max - min + 1))
  }
}

export function inputFor(scenario: Scenario, seed: number, trial: number): Input {
  const stream = (key: number) => random(seed ^ Math.imul(trial + 1, 0x9e3779b1) ^ Math.imul(key, 0x85ebca6b))
  const tie = scenario === 'tie'
  const { periodMs, endMs } = defaults
  const phase = tie ? 0 : stream(-1)(0, periodMs - 1)
  const first = stream(0)(0, 1) ? 'blue' : 'red'
  const other = first === 'blue' ? 'red' : 'blue'
  const captures = [0]
  for (let t = periodMs + phase; t < endMs; t += periodMs) captures.push(t)
  const changes: Change[] = []
  const show = (atMs: number, panel: 'cue' | 'buttons' | 'direct', color: string, round = 1) => {
    const info = panel === 'cue' ? color : 'blue red' + (panel === 'direct' ? ' ' + color : '')
    const view = { task: 1, windowId: 'form', revision: changes.length + 1, image: `${panel} ${round} ${info}` }
    // The answer on a buttons-only view is exclusively for the offline scorer.
    changes.push({ atMs, view, expected: panel === 'cue' ? null : color })
  }
  let referenceMs: number | null = 0
  switch (scenario) {
    case 'tie':
    case 'cue':
      show(0, 'cue', first)
      show(80, 'buttons', first)
      referenceMs = 80
      break
    case 'conflict':
      show(0, 'cue', first)
      show(80, 'cue', other)
      show(160, 'buttons', other)
      referenceMs = 160
      break
    case 'stale':
      show(0, 'cue', first)
      show(80, 'direct', first)
      show(240, 'cue', other, 2)
      show(400, 'buttons', other, 2)
      referenceMs = 400
      break
    case 'move':
      show(0, 'direct', first)
      show(200, 'direct', other)
      referenceMs = 200
      break
    case 'churn':
      for (let t = 0; t < endMs; t += periodMs) show(t, 'direct', (t / periodMs) % 2 ? other : first)
      referenceMs = periodMs
      break
    case 'stop':
      show(0, 'direct', first)
      referenceMs = null
      break
    case 'timeout':
      show(0, 'direct', first)
      break
  }
  return {
    changes, captures, referenceMs, endMs,
    stopMs: scenario === 'stop' ? 200 : undefined,
    timeoutMs: tie ? 480 : scenario === 'timeout' ? 380 : defaults.timeoutMs,
    // Same frame, same service time, including fact-driven re-reads. No mutable RNG
    // shared by workers, no shift in the samples if a policy skips a frame.
    timing(frameId) {
      if (tie) return { ttftMs: 120, gapsMs: Array(9).fill(40) }
      const draw = stream(frameId)
      return { ttftMs: draw(100, 300), gapsMs: Array.from({ length: 9 }, () => draw(14, 46)) }
    },
  }
}
