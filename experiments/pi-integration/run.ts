// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import assert from 'node:assert/strict'
import { replay } from '../concurrency/experiment'
import { defaults, inputFor } from '../concurrency/scenes'
import type { TimedEvent } from '../concurrency/scheduler'
import { integrate, reserve, type Entry, type Result } from './harness'

function decisions(events: readonly (TimedEvent | Entry)[]) {
  return events.filter(e => e.kind === 'decision').map(e => ({
    atMs: e.atMs, id: e.id, target: e.action.target, reason: e.reason,
    sourceFrame: e.source?.frameId, latestFrame: e.latest?.frameId,
  }))
}

// Compare every synchronous event up to and including the first grant.
// Pi then closes the run. The standalone simulator continues until endMs.
// Its late callbacks correspond to discarded wire events below Pi.
export function compareScheduler(result: Result, reference: readonly TimedEvent[]) {
  function prefix(events: readonly (TimedEvent | Entry)[]) {
    const scheduler = []
    for (const event of events) {
      switch (event.kind) {
        case 'control': case 'capture': case 'stop': case 'skip': case 'abandon':
        case 'fork': case 'token': case 'finish': case 'cancel': case 'decision':
          scheduler.push(event)
      }
      if (event.kind === 'decision' && event.reason === 'commit') break
    }
    return scheduler
  }
  assert.deepEqual(prefix(result.events), prefix(reference))
}

function branches(events: Entry[]) {
  return events.filter(e => e.kind === 'fork').map(({ snapshot }) => {
    const { id, frame } = snapshot
    const request = events.find(e => e.kind === 'request' && e.id === id)
    const first = events.find(e => e.kind === 'token' && e.id === id)
    const fact = events.find(e => e.kind === 'token' && e.id === id && e.fact)
    const finish = events.find(e => e.kind === 'piFinish' && e.id === id)
    assert(request && finish?.kind === 'piFinish')
    return { id, frame: frame.id, captureMs: frame.atMs, requestMs: request.atMs,
      firstTextMs: first?.atMs, cueMs: fact?.atMs, finishMs: finish.atMs, reason: finish.reason }
  })
}

export async function conflict() {
  const input = inputFor('conflict', defaults.seed, 2)
  const baseline = replay(input, { ...reserve, review: false })
  const red = { atMs: 730, id: 4, target: 'red', reason: 'commit', sourceFrame: 1, latestFrame: 2 }
  const blue = { atMs: 961, id: 5, target: 'blue', reason: 'duplicate', sourceFrame: 2, latestFrame: 2 }
  assert.deepEqual(decisions(baseline.events).slice(0, 2), [red, blue])
  assert.equal(baseline.metrics.wrong, 1)

  const reviewed = replay(input, { ...reserve, review: true })
  const result = await integrate(input)
  compareScheduler(result, reviewed.events)
  const { events, effects, outcome, resources } = result
  assert.deepEqual(events.flatMap(e => e.kind === 'token' && e.fact ? [[e.id, e.atMs]] : []), [[1, 327], [2, 363]])
  assert.deepEqual(decisions(events), [{ ...red, reason: 'superseded' }, { ...blue, reason: 'commit' }])
  const native = events.filter(e => e.kind === 'select' || e.kind === 'execute' || e.kind === 'receipt')
  assert.deepEqual(native, [
    { kind: 'select', id: 5, frameId: 7, revision: 3, callId: 'call-5', atMs: 961,
      action: { key: 'select/1', target: 'blue' }, accepted: true },
    { kind: 'execute', callId: 'call-5', round: '1', target: 'blue', atMs: 961 },
    { kind: 'receipt', toolName: 'select', callId: 'call-5', isError: false, confirmed: true, atMs: 961,
      ack: { callId: 'call-5', round: '1', target: 'blue' } },
  ])
  assert.deepEqual(events.flatMap(e => e.kind === 'agent' && e.atMs < 961 ? [e.type] : []), ['agent_start'])
  assert.deepEqual(effects, [{ callId: 'call-5', round: '1', target: 'blue', atMs: 961 }])
  assert.equal(outcome, 'confirmed')
  const summary = {
    scenario: 'conflict', seed: defaults.seed, trial: 2, ...reserve,
    simulatorWithoutReview: decisions(baseline.events).slice(0, 2),
    piWithReview: decisions(events), branches: branches(events), native, effects, outcome,
    fromButtonsMs: native[2].atMs - input.referenceMs!,
    lateFinishes: events.filter(e => e.kind === 'lateWire' && e.callback === 'finish'),
    resources,
  }
  return { summary, events }
}

if (import.meta.main) {
  const result = await conflict()
  console.log(JSON.stringify(process.argv.includes('--trace') ? result : result.summary, null, 2))
}
