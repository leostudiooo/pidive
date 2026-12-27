// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import type { StreamFn } from '../../repos/pi/packages/agent/src/types.ts'
import { AssistantMessageEventStream } from '../../repos/pi/packages/ai/dist/utils/event-stream.js'
import {
  fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall,
  type AssistantMessageEvent,
} from '../../repos/pi/packages/ai/dist/index.js'
import { mockWorker } from '../concurrency/model'
import type { Timing } from '../concurrency/scenes'
import type { VirtualClock } from '../replay/clock'
import type { Snapshot } from '../stream/branches'

export type Edit = (event: AssistantMessageEvent, input: Snapshot) => AssistantMessageEvent[]
export type WireEvent =
  | { kind: 'request'; id: number; frameId: number }
  | { kind: 'lateWire'; id: number; callback: 'token' | 'finish' }

// Probe for leaks into inherited text, requests or the selected transcript.
export const privateMarker = 'PRIVATE-PROBE'
const thinking = 'cue 1 red\n' + privateMarker

export function transport(clock: VirtualClock, timing: (frame: number) => Timing,
  record: (event: WireEvent) => void, edit?: Edit) {
  const generate = mockWorker(clock, timing)
  const signals = new Set<AbortSignal>()
  let open = 0, readers = 0

  class TrackedStream extends AssistantMessageEventStream {
    override async *[Symbol.asyncIterator]() {
      const reader = super[Symbol.asyncIterator]()
      readers++
      try {
        yield* { [Symbol.asyncIterator]: () => reader }
      } finally {
        readers--
      }
    }
  }

  const streamFn: StreamFn = (_model, context, options) => {
    const signal = options?.signal
    const user = context.messages.at(-1)
    if (!signal || !options.disableContinuation || options.onProviderStreamEvent ||
        user?.role !== 'user' || typeof user.content !== 'string' || user.content.includes(privateMarker)) {
      throw Error('不符合离线分支请求协议')
    }
    const input: Snapshot = JSON.parse(user.content)
    const { id, frame } = input
    signals.add(signal)
    signal.addEventListener('abort', () => signals.delete(signal), { once: true })
    record({ kind: 'request', id, frameId: frame.id })
    const stream = new TrackedStream()
    open++
    void stream.result().then(() => { open-- })
    const emit = (event: AssistantMessageEvent) => {
      for (const item of edit ? edit(event, input) : [event]) stream.push(item)
    }
    const partial = fauxAssistantMessage(fauxThinking(thinking), { stopReason: 'pending', timestamp: clock.now })
    emit({ type: 'start', partial })
    emit({ type: 'thinking_delta', contentIndex: 0, delta: thinking, partial })
    let text = ''
    // Use the existing synthetic decoder and its physical-frame timing.
    // Discard its fact flag. The Pi adapter must reconstruct public cues.
    generate(input, delta => {
      if (signal.aborted) record({ kind: 'lateWire', id, callback: 'token' })
      text += delta
      emit({ type: 'text_delta', contentIndex: 1, delta, partial })
    }, action => {
      if (signal.aborted) record({ kind: 'lateWire', id, callback: 'finish' })
      const calls = []
      if (action) {
        const args = { round: action.key.split('/')[1], target: action.target }
        const toolCall = { ...fauxToolCall('select', args, { id: 'call-' + id }), thoughtSignature: privateMarker }
        const contentIndex = 2
        const json = JSON.stringify(args)
        emit({ type: 'toolcall_start', contentIndex, partial })
        emit({ type: 'toolcall_delta', contentIndex, delta: json.slice(0, -2), partial })
        emit({ type: 'toolcall_delta', contentIndex, delta: json.slice(-2), partial })
        emit({ type: 'toolcall_end', contentIndex, toolCall, partial })
        calls.push(toolCall)
      }
      const reason = action ? 'toolUse' : 'stop'
      const message = fauxAssistantMessage([
        fauxThinking(thinking), { ...fauxText(text), textSignature: privateMarker }, ...calls,
      ], { stopReason: reason, timestamp: clock.now })
      emit({ type: 'done', reason, message })
      // Also resolve result()/EOF for fault scripts which drop the done event.
      stream.end(message)
    }, signal)
    return stream
  }
  return {
    streamFn,
    resources: () => ({ open, readers, liveRequests: signals.size }),
  }
}
