// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import type { ReplayEvent } from './replay'
import type { Action, Scenario } from './simulation'

// 只从实际事件计分。回复间隔包括被拒绝的完整候选，正确动作只认通过复核的提交。
export function summarize(scenario: Scenario, events: ReplayEvent[]) {
  let current: Action | undefined
  let referenceMs: number | null = null
  let firstCorrectAtMs: number | null = null
  let previousReply: number | undefined
  let stopped = false
  let requests = 0, tokens = 0, replies = 0, commits = 0
  let timeouts = 0, superseded = 0, stale = 0, duplicates = 0
  let peakWaiting = 0, endWaiting = 0, peakActive = 0
  let misoperations = 0, commitsAfterStop = 0
  const committed = new Set<number>()
  const cancelled = new Set<number>()
  const replyGapsMs: number[] = []

  for (const e of events) {
    switch (e.kind) {
      case 'capture':
        current = e
        if (scenario === 'clock') referenceMs ??= e.atMs
        break
      case 'move':
        current = e
        referenceMs ??= e.atMs
        break
      case 'stop':
        stopped = true
        break
      case 'dispatch':
        requests++
        peakActive = Math.max(peakActive, e.active)
        break
      case 'queue':
        peakWaiting = Math.max(peakWaiting, e.waiting)
        break
      case 'end':
        endWaiting = e.waiting
        break
      case 'token':
        tokens++
        break
      case 'complete':
        if (previousReply !== undefined) replyGapsMs.push(e.atMs - previousReply)
        previousReply = e.atMs
        replies++
        break
      case 'cancel':
        cancelled.add(e.requestId)
        if (e.reason === 'timeout') timeouts++
        if (e.reason === 'superseded') superseded++
        break
      case 'drop':
        if (e.reason === 'duplicate') duplicates++
        if (e.reason.startsWith('stale-')) stale++
        break
      case 'commit': {
        commits++
        if (stopped) commitsAfterStop++
        // 独立审计提交，避免把执行器拒绝的候选当作误点，或默认误点恒为零。
        const a = e.action
        if (stopped || cancelled.has(e.requestId) || !current ||
            a.target !== current.target || a.revision !== current.revision ||
            a.task !== current.task || a.windowId !== current.windowId || committed.has(a.revision)) {
          misoperations++
        } else {
          committed.add(a.revision)
          if (referenceMs !== null) firstCorrectAtMs ??= e.atMs
        }
        break
      }
    }
  }
  const latencyMs = firstCorrectAtMs === null || referenceMs === null ? null : firstCorrectAtMs - referenceMs
  const outcome = stopped ? 'stopped' : referenceMs === null ? 'unobserved' : latencyMs === null ? 'deadline' : 'success'
  const gaps = [...replyGapsMs].sort((a, b) => a - b)
  const n = gaps.length
  const medianGapMs = n ? (gaps[Math.floor((n - 1) / 2)] + gaps[Math.floor(n / 2)]) / 2 : null
  const p95GapMs = n ? gaps[Math.ceil(n * 0.95) - 1] : null
  return {
    outcome, referenceMs, firstCorrectAtMs, latencyMs, replyGapsMs, medianGapMs, p95GapMs,
    requests, tokens, replies, commits, timeouts, superseded, stale, duplicates,
    peakWaiting, endWaiting, peakActive, misoperations, commitsAfterStop,
  }
}
