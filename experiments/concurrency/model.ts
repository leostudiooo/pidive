// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import type { VirtualClock } from '../replay/clock'
import type { Candidate, Snapshot, Worker } from '../stream/branches'
import type { Timing, View } from './scenes'

// A completed line is public evidence. A color token alone, a proposed click
// and an instruction from another round are never evidence.
const cue = /^cue (\d+) (blue|red)\n/

export type Instruction = Readonly<{ round: string; frameId: number; target: string }>

export function latestCue(branches: readonly { frameId: number; text: string }[], round: string) {
  let latest: Instruction | undefined
  for (const { text, frameId } of branches) {
    const match = cue.exec(text)
    if (match?.[1] === round && (!latest || frameId > latest.frameId)) {
      latest = Object.freeze({ round, frameId, target: match[2] })
    }
  }
  return latest
}

export function instruction({ frame, branches }: Snapshot): Instruction | undefined {
  const [panel, round, , , target] = frame.image.split(' ')
  if (panel === 'direct') return Object.freeze({ round, frameId: frame.id, target })
  if (panel === 'buttons') return latestCue(branches, round)
}

function tokensFor(snapshot: Snapshot) {
  const { frame } = snapshot
  const [panel, round, value] = frame.image.split(' ')
  const observation = panel === 'cue' ? ['cue ', round, ' ' + value, '\n'] : ['view ', round, ' buttons', '\n']
  const target = instruction(snapshot)?.target ?? '-'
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
