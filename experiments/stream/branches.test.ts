// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { test, expect } from 'bun:test'
import { Branches, type Worker } from './branches'
import { replay } from './demo'

function setup(limit = 2) {
  const calls: Parameters<Worker>[] = []
  const hits: string[] = []
  const b = new Branches(limit, (...args) => { calls.push(args) },
    a => { hits.push(a.key); return true })
  const frame = (id: number, revision = 1) => b.observe({ id, revision, image: 'test' })
  return { b, calls, hits, frame }
}
const action = { key: 'once', target: 'blue' }
test('snapshot includes all visible prefixes and no future deltas', () => {
  const { calls, frame } = setup(3)
  frame(1)
  calls[0][1]('a')
  frame(2)
  calls[0][1]('b')
  calls[1][1]('c')
  frame(3)
  expect(calls[1][0].branches[0].text).toBe('a')
  expect(calls[2][0].branches.map(b => b.text)).toEqual(['ab','c'])
})
test('latest frame only, stale and repeated completions cannot commit', () => {
  const { calls, hits, frame } = setup()
  frame(1); frame(2,2); frame(3,2); frame(4,2)
  expect(calls.length).toBe(2)
  calls[1][2](action)
  expect(calls[2][0].frame.id).toBe(4)
  expect(calls[2][0].commits).toEqual(['once'])
  calls[0][2]({ ...action, key: 'stale' })
  calls[2][2](action)
  calls[2][2]({ ...action, key: 'again' })
  expect(hits).toEqual(['once'])
})
test('stop blocks pending and late results', () => {
  const { b, calls, hits, frame } = setup(1)
  frame(1); frame(2); b.stop(); calls[0][2](action); frame(3)
  expect(calls[0][3].aborted).toBe(true)
  expect(calls.length).toBe(1)
  expect(hits).toEqual([])
})
for (const color of ['red','blue']) test('cross-frame cue: ' + color, () => {
  expect(replay(4, 'isolated', color).hits).toEqual([])
  expect(replay(4, 'completed', color).latency).toBe(700)
  expect(replay(4, 'visible', color).latency).toBe(500)
  expect(replay(4, 'visible', color, 300).latency).toBe(700)
  expect(replay(4, "trigger", color, 300).latency).toBe(700)
  expect(replay(4, "trigger", color, 150).latency).toBe(450)
  expect(replay(4, 'reserve', color, 300).hits).toEqual([{ at: 700, target: color }])
})
