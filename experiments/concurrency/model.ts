// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import type { VirtualClock } from '../replay/clock'
import type { Candidate, Snapshot, Worker } from '../stream/branches'
import type { Timing, View } from './scenes'

// A completed line is public evidence. A color token alone, a proposed click
// and an instruction from another round are never evidence.
const cue = /^cue (\d+) (blue|red)\n/

function tokensFor({ frame, branches }: Snapshot) {
  const [panel, round, value, , direct] = frame.image.split(' ')
  const observation = panel === 'cue' ? ['cue ', round, ' ' + value, '\n'] : ['view ', round, ' buttons', '\n']
  let target = direct ?? '-'
  let source = -1
  if (panel === 'buttons') {
    for (const branch of branches) {
      const fact = cue.exec(branch.text)
      // An older frame can finish last. Use observation order, not delivery order.
      if (fact && fact[1] === round && branch.frameId > source) {
        source = branch.frameId
        target = fact[2]
      }
    }
  }
  return [...observation, 'select', ' ', round, ' ', target, '\n']
}

function parseAction(text: string): Candidate | undefined {
  const action = /\nselect (\d+) (blue|red)\n$/.exec(text)
  if (action) return { key: 'select/' + action[1], target: action[2] }
}

export function mockWorker(clock: VirtualClock, timing: (frameId: number) => Timing): Worker {
  return (snapshot, delta, finish, signal) => {
    const tokens = tokensFor(snapshot)
    const { ttftMs, gapsMs } = timing(snapshot.frame.id)
    if (gapsMs.length !== tokens.length - 1) throw Error('需要 9 个解码间隔')
    let output = ''
    // Simulate transport that may still deliver queued bytes and a final result
    // after abort. The scheduler must reject these callbacks independently.
    function emit(i: number) {
      output += tokens[i]
      delta(tokens[i], i === 3 && cue.test(output))
      if (i + 1 === tokens.length) {
        clock.at(clock.now, 'complete', () => finish(parseAction(output)))
      } else {
        clock.at(clock.now + gapsMs[i], 'token', () => emit(i + 1))
      }
    }
    if (!signal.aborted) clock.at(clock.now + ttftMs, 'token', () => emit(0))
  }
}

// Synchronous executor. Both buttons can be enabled even if only one matches
// the intent. The scorer's expected color is deliberately absent here.
export function validate(action: Candidate, source: View, live: View) {
  if (source.task !== live.task) return 'task'
  if (source.windowId !== live.windowId) return 'window'
  if (source.revision !== live.revision) return 'revision'
  const [panel, round, left, right] = live.image.split(' ')
  if ((panel !== 'direct' && panel !== 'buttons') || action.key !== 'select/' + round ||
      (action.target !== left && action.target !== right)) return 'invalid'
  return 'valid'
}
