// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import assert from 'node:assert/strict'
import { Agent } from '../../repos/pi/packages/agent/src/agent.ts'
import type { AgentEvent, AgentTool } from '../../repos/pi/packages/agent/src/types.ts'
import { obj, str } from '../../repos/pi/packages/schema/dist/index.js'
import type { Capture, Input, View } from '../concurrency/scenes'
import type { Policy } from '../concurrency/scheduler'
import { reviewedOptions, type BridgeEvent, type Selection } from './bridge'
import { PiClock } from './clock'
import { privateMarker, transport, type Edit, type WireEvent } from './stream'

type Options = {
  applySelection?: (effect: Readonly<Effect>) => void
  policy?: Pick<Policy, 'mode' | 'limit'>
  edit?: Edit
  tool?: 'throw' | 'block' | 'missingAck' | 'wrongAck'
}
type Outcome = 'unselected' | 'unconfirmed' | 'failed' | 'confirmed'
type Effect = { callId: string; round: string; target: string }
type Audit = BridgeEvent | WireEvent
  | { kind: 'agent'; type: AgentEvent['type'] }
  | ({ kind: 'execute' } & Effect)
  | { kind: 'receipt'; toolName: string; callId: string; ack?: Effect; isError: boolean; confirmed: boolean }
export type Entry = Audit & { atMs: number }
export const reserve = { mode: 'reserve', limit: 4 } as const
const parameters = obj({ round: str(), target: str() })

export async function integrate(input: Input, options: Options = {}) {
  const clock = new PiClock()
  const events: Entry[] = []
  const effects: (Effect & { atMs: number })[] = []
  const status: { selected?: Selection; outcome: Outcome } = { outcome: 'unselected' }
  function record(event: Audit) {
    events.push({ ...event, atMs: clock.now })
    if (event.kind === 'select' && event.accepted) {
      status.selected = event
      status.outcome = 'unconfirmed'
    }
  }

  const provider = transport(clock, input.timing, record, options.edit)
  const tool: AgentTool<typeof parameters> = {
    name: 'select', label: 'Select', description: 'Record one local color choice', parameters,
    async execute(callId, { round, target }, signal) {
      const effect = { callId, round, target }
      record({ kind: 'execute', ...effect })
      signal?.throwIfAborted()
      if (options.tool === 'throw') throw Error('模拟执行失败')
      options.applySelection?.(effect)
      effects.push({ ...effect, atMs: clock.now })
      const details = options.tool === 'missingAck' ? {} :
        options.tool === 'wrongAck' ? { ...effect, callId: 'unrelated' } : effect
      return { content: [{ type: 'text', text: 'selected ' + target }], details }
    },
  }
  const agent = new Agent({
    streamFn: provider.streamFn,
    initialState: { tools: [tool] },
    beforeToolCall: options.tool === 'block' ? async () => ({ block: true, reason: 'blocked' }) : undefined,
  })
  const unsubscribe = agent.subscribe(event => {
    record({ kind: 'agent', type: event.type })
    if (event.type !== 'message_end' || event.message.role !== 'toolResult') return
    const { toolCallId: callId, toolName, isError, details } = event.message
    const { selected } = status
    const matches = selected?.callId === callId && toolName === tool.name
    const ack = details && typeof details === 'object' && 'callId' in details &&
      typeof details.callId === 'string' && typeof details.target === 'string' && typeof details.round === 'string'
      ? { callId: details.callId, target: details.target, round: details.round } : undefined
    const confirmed = !!(matches && isError === false && ack && ack.callId === callId &&
      ack.target === selected.action.target && 'select/' + ack.round === selected.action.key)
    if (matches && isError) status.outcome = 'failed'
    if (confirmed) status.outcome = 'confirmed'
    record({ kind: 'receipt', toolName, callId, ack, isError, confirmed })
  })

  let live: View
  let stopped = false
  const { timeoutMs, endMs } = input
  const config = { ...(options.policy ?? reserve), timeoutMs, endMs }
  const run = agent.startContinuous<Capture>(reviewedOptions(clock, config, () => live, record))
  const idle = agent.waitForIdle()
  // Observe a rejected run immediately, then surface it after cleanup.
  const done = run.done.then(() => ({ ok: true as const }), error => ({ ok: false as const, error }))
  for (const { view, atMs } of input.changes) {
    clock.at(atMs, 'control', () => {
      if (stopped || !agent.state.isStreaming) return
      live = view
      record({ kind: 'control', view })
    })
  }
  if (input.stopMs !== undefined) clock.at(input.stopMs, 'control', () => {
    if (!agent.state.isStreaming) return
    stopped = true
    live = { ...live, task: live.task + 1 }
    record({ kind: 'stop', task: live.task })
    run.stop()
  })
  input.captures.forEach((atMs, i) => clock.at(atMs, 'capture', () => {
    if (stopped || !agent.state.isStreaming) return
    const frame = { ...live, id: i + 1, atMs }
    record({ kind: 'capture', frame })
    run.observe(frame)
  }))

  try {
    await clock.advance(endMs)
  } finally {
    if (agent.state.isStreaming) run.stop()
    await Promise.all([done, idle])
    unsubscribe()
    // Deliver even the simulated bytes queued beyond the observation window.
    // Their timestamps and count are diagnostic only.
    await clock.advance(Number.MAX_SAFE_INTEGER)
  }
  const result = await done
  if (!result.ok) throw result.error

  const resources = { ...provider.resources(), pendingJobs: clock.pending,
    pendingTools: agent.state.pendingToolCalls.size, streaming: agent.state.isStreaming }
  assert.deepEqual(resources, { open: 0, readers: 0, liveRequests: 0, pendingJobs: 0, pendingTools: 0, streaming: false })
  assert.equal(agent.signal, undefined)
  assert.equal(agent.state.streamingMessage, undefined)
  const forks = events.filter(e => e.kind === 'fork').map(e => e.snapshot.id)
  assert.deepEqual(events.filter(e => e.kind === 'request').map(e => e.id), forks)
  const closed = events.flatMap(e => e.kind === 'finish' || e.kind === 'cancel' ? [e.id] : [])
  assert.deepEqual(closed.sort((a, b) => a - b), forks)
  assert.deepEqual(events.filter(e => e.kind === 'piFinish').map(e => e.id).sort((a, b) => a - b), forks)
  assert.equal(events.filter(e => e.kind === 'agent' && e.type === 'agent_end').length, 1)
  assert(!JSON.stringify([events, agent.state.messages]).includes(privateMarker))
  assert.deepEqual(agent.state.messages.map(m => m.role),
    status.selected ? ['system', 'user', 'assistant', 'toolResult'] : ['system'])
  if (status.selected) {
    const user = agent.state.messages[1]
    assert(user.role === 'user' && typeof user.content === 'string')
    const committed = JSON.parse(user.content)
    assert.equal(committed.id, status.selected.id)
    assert.equal(committed.frame.id, status.selected.frameId)
    assert.equal(committed.frame.revision, status.selected.revision)
    assert.deepEqual(committed.commits, [])
  }
  return { events, effects, ...status, resources }
}

export type Result = Awaited<ReturnType<typeof integrate>>
