// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
// One instance per task. The caller assigns monotonically increasing scene
// revisions to action-relevant changes, not background refreshes.
export type Frame = Readonly<{ id: number; revision: number; image: string }>
type Branch = { id: number; frameId: number; text: string; done: boolean }
export type Snapshot = Readonly<{
  id: number
  frame: Frame
  branches: readonly Readonly<Branch>[]
  commits: readonly string[]
}>
export type Candidate = Readonly<{ key: string; target: string }>
export type Worker = (snapshot: Snapshot, delta: (text: string, newFact?: boolean) => void,
  finish: (candidate?: Candidate) => void, signal: AbortSignal) => void

export class Branches {
  private history: Branch[] = []
  private commits = new Set<string>()
  private latest?: Frame
  private pending = false
  private active = 0
  private priority = false
  private controller = new AbortController()
  skipped = 0

  constructor(private limit: number, private start: Worker,
    private accept: (candidate: Candidate, current: Frame) => boolean, private reserve = false,
    private onFact = reserve) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid concurrency')
  }

  observe(frame: Frame) {
    if (this.controller.signal.aborted) return
    if (this.latest && (frame.id <= this.latest.id || frame.revision < this.latest.revision)) return
    if (this.pending) this.skipped++
    this.latest = Object.freeze({ ...frame })
    this.pending = true
    this.pump()
  }

  stop() {
    this.pending = false
    this.controller.abort()
  }

  private pump() {
    const frame = this.latest
    const signal = this.controller.signal
    if (!frame || !this.pending || this.active >= this.limit || signal.aborted) return
    if (this.reserve && this.limit > 1 && !this.priority && this.active === this.limit - 1) return
    this.priority = false
    this.pending = false
    const id = this.history.length + 1
    const snapshot: Snapshot = Object.freeze({
      id, frame,
      branches: Object.freeze(this.history.map(b => Object.freeze({ ...b }))),
      commits: Object.freeze([...this.commits]),
    })
    const branch: Branch = { id, frameId: frame.id, text: '', done: false }
    this.history.push(branch)
    this.active++
    const finish = (action?: Candidate) => {
      if (branch.done) return
      branch.done = true
      this.active--
      const current = this.latest!
      if (action && !signal.aborted && current.revision === frame.revision &&
          !this.commits.has(action.key) && this.accept(action, current)) {
        this.commits.add(action.key)
      }
      this.pump()
    }
    try {
      this.start(snapshot, (text, newFact) => {
        if (branch.done || signal.aborted) return
        branch.text += text
        // Only an explicitly marked, complete observation can trigger a fork.
        if (this.onFact && newFact && this.latest!.id > frame.id) {
          this.priority = this.pending = true
          this.pump()
        }
      }, finish, signal)
    } catch (e) {
      finish()
      throw e
    }
  }
}
