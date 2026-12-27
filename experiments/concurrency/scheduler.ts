// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import type { VirtualClock } from '../replay/clock'
import type { Candidate, Snapshot, Worker } from '../stream/branches'
import type { Mode } from '../stream/demo'
import { instruction, latestCue, validate, type Instruction } from './model'
import type { Capture, View } from './scenes'

export const modes = ['isolated', 'completed', 'visible', 'trigger', 'reserve'] as const satisfies readonly Mode[]
export type Policy = { mode: Mode; limit: number; review?: boolean }
type Config = Policy & { endMs: number; timeoutMs: number }
type Cancel = 'timeout' | 'stopped' | 'end'
type Delta = Readonly<{ atMs: number; text: string; fact: boolean }>
type Branch = {
  id: number; frameId: number; revision: number; text: string; done: boolean
  state: 'active' | 'done' | Cancel; deltas: Delta[]; candidate?: Candidate
}
type History = Readonly<{ atMs: number; kind: 'user' | 'action' | 'result'; text: string }>
export type Frozen = Omit<Snapshot, 'branches' | 'frame'> & Readonly<{
  frame: Capture
  history: readonly History[]
  branches: readonly Readonly<Omit<Branch, 'deltas'> & { deltas: readonly Delta[] }>[]
}>
type Decision = Exclude<ReturnType<typeof validate>, 'valid'> | 'duplicate' | 'commit' | 'unsupported' | 'superseded'
export type Event =
  | { kind: 'control'; view: View }
  | { kind: 'capture'; frame: Capture }
  | { kind: 'stop'; task: number }
  | { kind: 'skip' | 'abandon'; frameId: number }
  | { kind: 'fork'; snapshot: Frozen; inherited: number[]; active: number; fact: boolean; fresh: boolean }
  | { kind: 'token'; id: number; text: string; fact: boolean }
  | { kind: 'finish'; id: number; candidate?: Candidate }
  | { kind: 'decision'; id: number; action: Candidate; reason: Decision; source?: Instruction; latest?: Instruction }
  | { kind: 'cancel'; id: number; reason: Cancel }
  | { kind: 'late'; id: number; callback: 'token' | 'finish' }
export type TimedEvent = Event & { atMs: number }

// One task, one synchronous arbitration point. Keep the full audit snapshot
// separate from the projection handed to a Worker in each experimental arm.
export class Scheduler {
  private branches: Branch[] = []
  private history: History[] = [Object.freeze({ atMs: 0, kind: 'user', text: '每轮按最后指示选一次颜色' })]
  private commits = new Set<string>()
  private active = new Map<number, (reason: Cancel) => void>()
  private latest?: Capture
  private pending = false
  private priority = false
  private closed = false

  constructor(private clock: VirtualClock, private config: Config, private start: Worker,
    private live: () => View, private record: (event: Event) => void) {
    if (!Number.isSafeInteger(config.limit) || config.limit < 1) throw Error('无效并发上限')
    if (!Number.isSafeInteger(config.timeoutMs) || config.timeoutMs < 1) throw Error('无效超时')
  }

  observe(frame: Capture) {
    if (this.closed || this.clock.now >= this.config.endMs) return
    if (this.latest && (frame.id <= this.latest.id || frame.revision < this.latest.revision)) return
    if (this.pending) this.record({ kind: 'skip', frameId: this.latest!.id })
    this.latest = Object.freeze({ ...frame })
    this.pending = true
    this.pump()
  }

  close(reason: 'stopped' | 'end') {
    if (this.closed) return
    this.closed = true
    if (this.pending) this.record({ kind: 'abandon', frameId: this.latest!.id })
    this.pending = this.priority = false
    for (const cancel of this.active.values()) cancel(reason)
  }

  private freeze(frame: Capture): Frozen {
    return Object.freeze({
      id: this.branches.length + 1, frame,
      branches: Object.freeze(this.branches.map(b =>
        Object.freeze({ ...b, deltas: Object.freeze([...b.deltas]) }))),
      history: Object.freeze([...this.history]),
      commits: Object.freeze([...this.commits]),
    })
  }

  private pump() {
    const frame = this.latest
    const { limit, mode, timeoutMs, endMs } = this.config
    if (this.closed || !frame || (!this.pending && !this.priority) || this.clock.now >= endMs) return
    const reserved = mode === 'reserve' && limit > 1 && !this.priority ? 1 : 0
    if (this.active.size >= limit - reserved) return
    const snapshot = this.freeze(frame)
    const { id } = snapshot
    const inherited = snapshot.branches.filter(b =>
      mode !== 'isolated' && (b.done || (mode !== 'completed' && b.state === 'active')))
    const input: Frozen = Object.freeze({ ...snapshot, branches: Object.freeze(inherited) })
    const branch: Branch = { id, frameId: frame.id, revision: frame.revision, text: '', done: false,
      state: 'active', deltas: [] }
    this.branches.push(branch)
    const controller = new AbortController()
    const cancel = (reason: Cancel) => {
      if (!this.active.delete(id)) return
      branch.state = reason
      this.record({ kind: 'cancel', id, reason })
      controller.abort()
      this.pump()
    }
    this.active.set(id, cancel)
    this.record({ kind: 'fork', snapshot, inherited: inherited.map(b => b.id), active: this.active.size,
      fact: this.priority, fresh: this.pending })
    this.pending = this.priority = false
    this.clock.at(this.clock.now + timeoutMs, 'timeout', () => cancel('timeout'))
    this.start(input, (text, fact = false) => {
      if (this.closed || !this.active.has(id)) return this.record({ kind: 'late', id, callback: 'token' })
      branch.text += text
      branch.deltas.push(Object.freeze({ atMs: this.clock.now, text, fact }))
      this.record({ kind: 'token', id, text, fact })
      if (fact && (mode === 'trigger' || mode === 'reserve') && this.latest!.id > frame.id) {
        this.priority = true
        this.pump()
      }
    }, candidate => {
      if (this.closed || !this.active.delete(id)) return this.record({ kind: 'late', id, callback: 'finish' })
      branch.state = 'done'
      branch.done = true
      if (candidate) branch.candidate = Object.freeze({ key: candidate.key, target: candidate.target })
      this.record({ kind: 'finish', id, candidate: branch.candidate })
      if (branch.candidate) this.decide(id, branch.candidate, input)
      this.pump()
    }, controller.signal)
  }

  private decide(id: number, action: Candidate, input: Frozen) {
    const { frame } = input
    const check = validate(action, frame, this.live())
    // Reconstruct the mock worker's source from its frozen projection only.
    // A timeout cannot retract evidence already published by a branch.
    const source = instruction(input)
    const latest = source && latestCue(this.branches, source.round)
    let reason: Decision = check !== 'valid' ? check : this.commits.has(action.key) ? 'duplicate' : 'commit'
    if (this.config.review && reason === 'commit') {
      if (!source || source.target !== action.target) reason = 'unsupported'
      else if (latest && latest.frameId > source.frameId && latest.target !== source.target) reason = 'superseded'
    }
    if (reason === 'commit') {
      this.commits.add(action.key)
      const atMs = this.clock.now
      this.history.push(Object.freeze({ atMs, kind: 'action', text: JSON.stringify(action) }),
        Object.freeze({ atMs, kind: 'result', text: 'selected ' + action.target }))
    }
    this.record({ kind: 'decision', id, action, reason, source, latest })
  }
}
