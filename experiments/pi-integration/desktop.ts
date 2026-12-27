// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { inputFor, defaults } from '../concurrency/scenes'
import { integrate } from './harness'

// A real window and click, with deterministic synthetic observations.
const pid = Number(process.argv[2])
assert(Number.isSafeInteger(pid) && pid > 1)
const title = 'Pidive fixture'
function call(tool: string, args = {}) {
  return JSON.parse(execFileSync('cua-driver', ['call', tool, JSON.stringify({ session: 'pidive', ...args })],
    { encoding: 'utf8', timeout: 10000, maxBuffer: 4 * 1024 * 1024 }))
}
function getWindow() {
  const windows = call('list_windows', { pid }).windows.filter((w: { pid: number }) => w.pid === pid)
  assert.equal(windows.length, 1)
  return windows[0]
}
const win = getWindow()
assert.equal(win.title, title)
const target = { pid, window_id: win.window_id }
const tasks = ['cue', 'conflict', 'move', 'duplicate', 'tie', 'stop', 'timeout'] as const
const task = tasks.find(t => t === process.argv[3])
assert(task)
const trial = task === 'timeout' ? 0 : 2
const input = inputFor(task === 'duplicate' ? 'timeout' : task, defaults.seed, trial)
if (task === 'duplicate') {
  input.captures = [0, 0]
  input.timing = () => ({ ttftMs: 10, gapsMs: Array(9).fill(10) })
  input.timeoutMs = 800
}
const expected = task === 'stop' || task === 'timeout' ? null : input.changes.at(-1)!.expected
let ready = title
function click(label: string) {
  const state = call('get_window_state', { ...target, include_screenshot: false })
  assert.equal(getWindow().title, ready)
  const rows = state.tree_markdown.split('\n') as string[]
  const row = rows.find(r => r.includes('button "' + label + '"') || r.includes('button "' + label + ' ' + label + '"'))
  const index = row?.match(/\[(\d+)\]/)?.[1]
  assert(index, state.tree_markdown.slice(0, 700))
  const element_token = state.snapshot_id + ':' + index
  const action = call('run_steps', { ...target, steps: [{ tool: 'click', args: { element_token } }],
    observe: { include_screenshot: false } })
  assert(action.ok && action.executed === 1)
}
if (task === 'move') {
  click('swap')
  ready += ' | moved'
  await delay(100)
  assert.equal(getWindow().title, ready)
}
let actionMs: number | null = null
const result = await integrate(input, {
  applySelection(effect) {
    const start = performance.now()
    click(effect.target)
    assert.equal(getWindow().title, title + ' | ' + effect.target)
    actionMs = Math.round(performance.now() - start)
  },
})
if (task === 'duplicate') {
  assert.equal(result.events.filter(e => e.kind === 'fork').length, 2)
  assert.equal(result.events.filter(e => e.kind === 'execute').length, 1)
}
await delay(300)
const observed = getWindow().title
const pass = observed === (expected ? title + ' | ' + expected : title) &&
  result.outcome === (expected ? 'confirmed' : 'unselected') && result.effects.length === Number(!!expected)
console.log(JSON.stringify({ task, trial, expected, observed, outcome: result.outcome,
  virtualMs: result.effects[0]?.atMs ?? null, actionMs, pass }))
assert(pass)
