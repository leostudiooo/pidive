// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { Branches, type Snapshot } from './branches'

export type Mode = 'isolated' | 'completed' | 'visible' | 'trigger' | 'reserve'
export function replay(limit: number, mode: Mode, cue = 'blue', first = 150) {
  let now = 0
  const events: { at: number; run: () => void }[] = []
  const schedule = (at: number, run: () => void) => events.push({ at, run })
  const forks: { at: number; snapshot: Snapshot }[] = []
  const hits: { at: number; target: string }[] = []
  // Only the first frame contains the instruction. Later frames show buttons
  // with no instruction. The mock has no access to the expected answer.
  const stream = new Branches(limit, (s, delta, finish) => {
    forks.push({ at: now, snapshot: s })
    const clue = s.frame.image.startsWith('select:')
    const known = s.branches.find(b => (mode === 'visible' || mode === 'trigger' || mode === 'reserve' || (mode === 'completed' && b.done))
      && b.text.startsWith('select:'))
    const target = known?.text.split(';')[0].slice(7)
    const canClick = !clue && target && s.frame.image.split(',').includes(target)
    schedule(now + first, () => delta(clue ? s.frame.image + ';' : 'buttons;', clue))
    schedule(now + 400, () => {
      delta('done')
      finish(canClick ? { key: 'select-once', target } : undefined)
    })
  }, action => {
    hits.push({ at: now, target: action.target })
    return true
  }, mode === 'reserve', mode === 'reserve' || mode === 'trigger')
  for (let i = 0; i < 10; i++) {
    schedule(i * 100, () => stream.observe({
      id: i, revision: i ? 1 : 0, image: i ? 'red,blue' : 'select:' + cue,
    }))
  }
  // At equal times, deliver the already scheduled frame before model callbacks.
  while (events.length) {
    events.sort((a, b) => a.at - b.at)
    const next = events.shift()!
    now = next.at
    next.run()
  }
  return { forks, hits, skipped: stream.skipped, latency: hits.length ? hits[0].at - 100 : null }
}
if (import.meta.main) {
  const rows = []
  for (const first of [150, 300]) for (const limit of [1, 2, 3, 4]) {
    for (const mode of ['isolated', 'completed', 'visible', 'trigger', 'reserve'] as const) {
      const r = replay(limit, mode, 'blue', first)
      rows.push({ first, limit, mode, forks: r.forks.length, skipped: r.skipped, ms: r.latency ?? '无动作' })
      if (Bun.argv.includes('--trace')) console.log(JSON.stringify({ first, limit, mode, ...r }))
    }
  }
  if (!Bun.argv.includes('--trace')) console.table(rows)
}
