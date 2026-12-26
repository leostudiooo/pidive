// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { parseArgs } from 'node:util'
import { replay, strategies } from './replay'
import { defaults, scenarios, settings, type Settings } from './simulation'

const numeric = {
  'frame-ms': 'frameMs', 'ttft-ms': 'ttftMs', 'decode-ms': 'decodeMs',
  concurrency: 'concurrency', 'change-ms': 'changeMs', 'duration-ms': 'durationMs',
  'timeout-ms': 'timeoutMs',
} as const

function select<T extends string>(choices: readonly T[], value: unknown): readonly T[] {
  if (value === undefined) return choices
  const match = choices.find(item => item === value)
  if (!match) throw Error(`无效选项 ${value}，可选 ${choices.join(' / ')}`)
  return [match]
}

function main() {
  const options: Record<string, { type: 'boolean' | 'string' }> = {
    scenario: { type: 'string' }, strategy: { type: 'string' },
    json: { type: 'boolean' }, help: { type: 'boolean' },
  }
  for (const name of Object.keys(numeric)) options[name] = { type: 'string' }
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options,
  })
  if (values.help) {
    console.log('bun experiments/replay/run.ts [--json] [--scenario NAME] [--strategy NAME]')
    console.log('场景', scenarios.join(' / '), '\n策略', strategies.join(' / '))
    for (const [flag, key] of Object.entries(numeric)) console.log(`--${flag} ${defaults[key]}`)
    return
  }
  const overrides: Partial<Settings> = {}
  for (const [flag, key] of Object.entries(numeric)) {
    const value = values[flag]
    if (value === undefined) continue
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw Error(`--${flag} 需要整数`)
    overrides[key] = Number(value)
  }
  const config = settings(overrides)
  const selected = select(strategies, values.strategy)
  const results = select(scenarios, values.scenario).flatMap(scenario =>
    selected.map(strategy => replay(scenario, strategy, config)))
  if (values.json) {
    console.log(JSON.stringify(results, null, 2))
    return
  }
  console.log(JSON.stringify(config))
  console.log('| 场景 | 策略 | 正确动作耗时 ms | 回复间隔中位数/P95 ms | 首 token/完整/提交 | 请求超时 | 积压峰值/期末 | 误操作 |')
  console.log('| --- | --- | --- | --- | --- | --- | --- | --- |')
  const labels = { serial: '串行', interrupt: '中断重发', bounded: '有限并发' }
  for (const { scenario, strategy, metrics: m } of results) {
    const latency = m.outcome === 'stopped' ? '已叫停' : m.outcome === 'unobserved' ? '未观测' :
      m.latencyMs ?? '无正确动作'
    const gaps = m.medianGapMs === null ? '—' : `${m.medianGapMs}/${m.p95GapMs}`
    console.log(`| ${scenario} | ${labels[strategy]} | ${latency} | ${gaps} | ${m.tokens}/${m.replies}/${m.commits} | ${m.timeouts} | ${m.peakWaiting}/${m.endWaiting} | ${m.misoperations} |`)
  }
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
