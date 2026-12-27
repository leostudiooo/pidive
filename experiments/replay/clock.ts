// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
// 同毫秒先更新可见状态。恰好赶上超时的完整动作可以参与裁决。
const order = { control: 0, capture: 1, token: 2, complete: 3, timeout: 4 }
type Job = { atMs: number; priority: number; run: () => void }

export class VirtualClock {
  private queue: Job[] = []
  private time = 0

  get now() { return this.time }

  at(atMs: number, phase: keyof typeof order, run: () => void) {
    if (!Number.isSafeInteger(atMs) || atMs < this.time) throw Error('无效的虚拟时间')
    const priority = order[phase]
    // 相同时间、相同阶段保持注册顺序。
    const i = this.queue.findIndex(job =>
      job.atMs > atMs || (job.atMs === atMs && job.priority > priority))
    this.queue.splice(i < 0 ? this.queue.length : i, 0, { atMs, priority, run })
  }

  get pending() { return this.queue.length }

  protected stepUntil(endMs: number): boolean {
    if (!Number.isSafeInteger(endMs) || endMs < this.time) throw Error('时钟不能倒退')
    if (!this.queue.length || this.queue[0].atMs > endMs) {
      this.time = endMs
      return false
    }
    const job = this.queue.shift()!
    this.time = job.atMs
    job.run()
    return true
  }

  runUntil(endMs: number) {
    while (this.stepUntil(endMs)) { /* drain synchronously */ }
  }
}
