// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { VirtualClock } from '../replay/clock'
import { latestCue, mockWorker, type Instruction } from './model'
import { Scheduler, type Policy, type Event, type TimedEvent } from './scheduler'
import type { Capture, Input, View } from './scenes'

export function replay(input: Input, policy: Policy) {
  const clock = new VirtualClock()
  const events: TimedEvent[] = []
  const record = (event: Event) => events.push({ ...event, atMs: clock.now })
  let live: View
  let stopped = false
  const { timeoutMs, endMs } = input
  const scheduler = new Scheduler(clock, { ...policy, timeoutMs, endMs },
    mockWorker(clock, input.timing), () => live, record)
  for (const { atMs, view } of input.changes) {
    clock.at(atMs, 'control', () => {
      if (stopped) return
      live = view
      record({ kind: 'control', view })
    })
  }
  if (input.stopMs !== undefined) clock.at(input.stopMs, 'control', () => {
    stopped = true
    live = { ...live, task: live.task + 1 }
    record({ kind: 'stop', task: live.task })
    scheduler.close('stopped')
  })
  input.captures.forEach((atMs, i) => clock.at(atMs, 'capture', () => {
    if (stopped) return
    const frame = { ...live, id: i + 1, atMs }
    record({ kind: 'capture', frame })
    scheduler.observe(frame)
  }))
  clock.runUntil(endMs)
  scheduler.close('end')
  return { events, metrics: score(input, events) }
}

// Re-evaluate actual commits against the script after replay. No expected
// color, future capture or reference time is in the Worker or executor API.
export function score(input: Input, events: readonly TimedEvent[]) {
  let superseded = 0, lateCorrection = 0
  const pending = new Map<string, Instruction>()
  const outputs = new Map<number, string>()
  let tokens = 0
  let peak = 0, skipped = 0, abandoned = 0, requests = 0, timeouts = 0, cutoffs = 0
  let candidates = 0, commits = 0, wrong = 0, duplicates = 0, rejected = 0
  let lateFinishes = 0, stopped = false, afterStop = 0, completed = 0
  let latencyMs: number | null = null
  const sources = new Map<number, Capture>()
  const finished = new Set<number>()
  const keys = new Set<string>()
  for (const e of events) {
    switch (e.kind) {
      case 'fork':
        requests++
        sources.set(e.snapshot.id, e.snapshot.frame)
        peak = Math.max(peak, e.active)
        break
      case 'skip': skipped++; break
      case 'abandon': abandoned++; break
      case 'stop': stopped = true; break
      case 'token':
        tokens++
        outputs.set(e.id, (outputs.get(e.id) ?? '') + e.text)
        // Only a later public event can explain a missed correction.
        for (const [round, source] of pending) {
          const cue = latestCue([{ frameId: sources.get(e.id)!.id, text: outputs.get(e.id)! }], round)
          if (cue && cue.frameId > source.frameId && cue.target !== source.target) {
            lateCorrection++
            pending.delete(round)
          }
        }
        break
      case 'cancel':
        if (e.reason === 'timeout') timeouts++
        if (e.reason === 'end') cutoffs++
        break
      case 'late':
        if (e.callback === 'finish') lateFinishes++
        break
      case 'finish':
        completed++
        if (e.candidate) {
          candidates++
          finished.add(e.id)
        }
        break
      case 'decision': {
        if (e.reason === 'superseded') superseded++
        if (e.reason === 'duplicate') { duplicates++; break }
        if (e.reason !== 'commit') { rejected++; break }
        commits++
        if (stopped) afterStop++
        const source = sources.get(e.id)
        const current = input.changes.findLast(c => c.atMs <= e.atMs)!
        const { view, expected } = current
        const key = 'select/' + view.image.split(' ')[1]
        if (!finished.has(e.id) || stopped || !source || source.task !== view.task ||
            source.windowId !== view.windowId || source.revision !== view.revision ||
            keys.has(key) || e.action.key !== key || e.action.target !== expected) {
          wrong++
          if (e.source && e.action.target !== expected && e.latest?.target !== expected) pending.set(e.source.round, e.source)
        } else if (input.referenceMs !== null && e.atMs >= input.referenceMs) {
          latencyMs ??= e.atMs - input.referenceMs
        }
        keys.add(key)
        break
      }
    }
  }
  const outcome: 'stopped' | 'success' | 'timeout' | 'failure' = stopped ? 'stopped' : latencyMs !== null && !wrong ? 'success' :
    !completed && timeouts ? 'timeout' : 'failure'
  return { outcome, latencyMs, noOutput: Number(!candidates), noToken: Number(!tokens), noCommit: Number(!commits),
    superseded, lateCorrection, wrong, skipped, peak, timeouts,
    requests, completed, candidates, commits, afterStop, duplicates, rejected, abandoned, cutoffs, lateFinishes }
}

export type Trial = ReturnType<typeof score>

export function summarize(trials: readonly Trial[]) {
  const count = (outcome: Trial['outcome']) => trials.filter(t => t.outcome === outcome).length
  const times = trials.flatMap(t => t.outcome === 'success' && t.latencyMs !== null ? [t.latencyMs] : [])
    .sort((a, b) => a - b)
  const n = trials.length, success = times.length, stopped = count('stopped')
  const sum = (field: Exclude<keyof Trial, 'outcome' | 'latencyMs'>) =>
    trials.reduce((total, trial) => total + trial[field], 0)
  return {
    n, success, successPct: n === stopped ? null : 100 * success / (n - stopped),
    medianMs: success ? (times[Math.floor((success - 1) / 2)] + times[Math.floor(success / 2)]) / 2 : null,
    p95Ms: success ? times[Math.ceil(success * 0.95) - 1] : null,
    timeoutTrials: count('timeout'), failure: count('failure'), stopped,
    noOutput: sum('noOutput'), noToken: sum('noToken'), noCommit: sum('noCommit'),
    wrong: sum('wrong'), skipped: sum('skipped'),
    peak: trials.reduce((max, t) => Math.max(max, t.peak), 0),
    requestTimeouts: sum('timeouts'), requests: sum('requests'), candidates: sum('candidates'),
    commits: sum('commits'), afterStop: sum('afterStop'), duplicates: sum('duplicates'),
    rejected: sum('rejected'), abandoned: sum('abandoned'), cutoffs: sum('cutoffs'), lateFinishes: sum('lateFinishes'),
  }
}
