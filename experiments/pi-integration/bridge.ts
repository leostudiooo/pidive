// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import type {
  ContinuousCandidate, ContinuousFinishReason, ContinuousOptions,
} from '../../repos/pi/packages/agent/src/index.ts'
import { latestCue } from '../concurrency/model'
import { Scheduler, type Event, type Frozen, type Policy } from '../concurrency/scheduler'
import type { Capture, View } from '../concurrency/scenes'
import type { VirtualClock } from '../replay/clock'
import type { Candidate, Worker } from '../stream/branches'

type Config = Pick<Policy, 'mode' | 'limit'> & { timeoutMs: number; endMs: number }
type Binding = { id: number; frameId: number; revision: number }
export type Selection = Binding & { callId: string; action: Candidate }
export type BridgeEvent = Event
  | (Binding & { kind: 'piFinish'; reason: ContinuousFinishReason; calls: number; eligible: boolean })
  | (Selection & { kind: 'select'; accepted: boolean })

// This protocol allows precisely one complete, unnamespaced select call.
// Never interpret a proposed click in text, a partial, or a batch prefix.
function toAction(original: ContinuousCandidate): Candidate | undefined {
  if (original.stopReason !== 'toolUse' || original.toolCalls.length !== 1) return
  const [call] = original.toolCalls
  if (call.name !== 'select' || call.namespace !== undefined || typeof call.id !== 'string' || !call.id.trim()) return
  const args = call.arguments
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== 2 ||
      !Object.hasOwn(args, 'round') || !Object.hasOwn(args, 'target')) return
  const { round, target } = args
  if (typeof round !== 'string' || !/^\d+$/.test(round) || (target !== 'red' && target !== 'blue')) return
  return { key: 'select/' + round, target }
}

export function reviewedOptions(clock: VirtualClock, config: Config, live: () => View,
  record: (event: BridgeEvent) => void): ContinuousOptions<Capture> {
  return {
    toMessage(snapshot) {
      // Scheduler actually passes a Frozen projection through Worker. Do not
      // serialize the audit snapshot or Scheduler's simulated tool results.
      const { id, frame, history, branches, commits } = snapshot as Frozen
      const content = JSON.stringify({
        id, frame, history: history.filter(entry => entry.kind === 'user'), commits,
        branches: branches.map(({ id, frameId, text, done }) => ({ id, frameId, text, done })),
      })
      return { role: 'user', content, timestamp: frame.atMs }
    },
    createScheduler(worker, select, scope) {
      // Scheduler copies Candidate. The decision event is synchronous within
      // finish(), so retain the Pi object only during that arbitration.
      const pending = new Map<number, {
        original: ContinuousCandidate; frame: Capture; action: Candidate; signal: AbortSignal
      }>()
      const start: Worker = (snapshot, delta, finish, signal) => {
        const input = snapshot as Frozen
        const { id, frame } = input
        const [, round] = frame.image.split(' ')
        let text = ''
        let published = false
        worker(input, chunk => {
          if (signal.aborted || scope.aborted) return
          text += chunk
          const fact = !published && !!latestCue([{ frameId: frame.id, text }], round)
          published ||= fact
          delta(chunk, fact)
        }, (original, reason) => {
          const cancelled = signal.aborted || scope.aborted
          const action = !cancelled && original && original.branchId === id && original.frameId === frame.id &&
            original.revision === frame.revision && original.stopReason === reason ? toAction(original) : undefined
          record({ kind: 'piFinish', id, frameId: frame.id, revision: frame.revision,
            reason, calls: original?.toolCalls.length ?? 0, eligible: !!action })
          if (cancelled) return // Scheduler already owns cancellation and slot release.
          if (!original || !action) return finish()
          pending.set(id, { original, frame, action, signal })
          try {
            finish(action)
          } finally {
            pending.delete(id)
          }
        }, signal)
      }

      let selecting = false
      const scheduler = new Scheduler(clock, { ...config, review: true }, start, live, event => {
        record(event)
        if (event.kind !== 'decision' || event.reason !== 'commit') return
        const { id, action } = event
        const entry = pending.get(id)
        if (!entry || entry.signal.aborted || scope.aborted || entry.action.key !== action.key ||
            entry.action.target !== action.target) throw Error('裁决没有匹配的有效 Pi 候选')
        const { original, frame } = entry
        selecting = true
        const accepted = select(original)
        record({ kind: 'select', id, frameId: frame.id, revision: frame.revision,
          callId: original.toolCalls[0].id, action, accepted })
        // Scheduler has already reserved the key. Never continue with its
        // synthetic success in history if the native selection was refused.
        if (!accepted) throw Error('Pi 拒绝已占键候选，本轮停止')
      })
      // select() aborts scope synchronously. Close before Scheduler can pump
      // again or an abort listener can release a second branch.
      const stop = () => scheduler.close(selecting || clock.now >= config.endMs ? 'end' : 'stopped')
      scope.addEventListener('abort', stop, { once: true })
      return { observe: frame => scheduler.observe(frame), stop }
    },
  }
}
