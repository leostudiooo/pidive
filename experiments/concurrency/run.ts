// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { parseArgs } from 'node:util'
import { replay, summarize, type Trial } from './experiment'
import { defaults, inputFor, limits, scenarios } from './scenes'
import { modes } from './scheduler'

function select<T extends string | number>(allowed: readonly T[], value?: string): readonly T[] {
  if (value === undefined) return allowed
  const match = allowed.find(item => String(item) === value)
  if (match === undefined) throw Error(`无效选项 ${value}，可选 ${allowed.join(' / ')}`)
  return [match]
}

function integer(value: string | undefined, fallback: number, min = 0) {
  if (value === undefined) return fallback
  if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > 0xffffffff) {
    throw Error(`需要 ${min} 到 4294967295 之间的整数`)
  }
  return Number(value)
}

function paired(rows: Trial[], baseline: Trial[]) {
  let faster = 0, equal = 0, slower = 0, gained = 0, lost = 0
  rows.forEach((row, i) => {
    const base = baseline[i]
    if (row.outcome === 'success' && base.outcome === 'success') {
      if (row.latencyMs! < base.latencyMs!) faster++
      else if (row.latencyMs! > base.latencyMs!) slower++
      else equal++
    } else if (row.outcome === 'success') gained++
    else if (base.outcome === 'success') lost++
  })
  return { faster, equal, slower, gained, lost }
}

export function run(args: string[]) {
  const { values: flags } = parseArgs({ args, options: {
    review: { type: 'boolean' }, seed: { type: 'string' }, trials: { type: 'string' }, trial: { type: 'string' },
    scenario: { type: 'string' }, mode: { type: 'string' }, limit: { type: 'string' },
    against: { type: 'string' }, json: { type: 'boolean' }, trace: { type: 'boolean' }, help: { type: 'boolean' },
  } })
  if (flags.help) return [
    'bun --no-env-file experiments/concurrency/run.ts [--json] [--seed N] [--trials N | --trial I]',
    '--scenario ' + scenarios.join('|'), '--mode / --against ' + modes.join('|'), '--limit ' + limits.join('|'),
    `默认种子 ${defaults.seed}，每组 ${defaults.trials} 次，tie 固定跑一次。--trial 从 0 开始。`,
    '--review 提交前复核指令，与同策略未复核组配对。',
    '--against MODE 加入逐试次配对比较。--trace 导出单次 JSON，需指定场景、策略和上限。',
  ].join('\n')
  const seed = integer(flags.seed, defaults.seed)
  const count = integer(flags.trials, defaults.trials, 1)
  const trial = integer(flags.trial, 0)
  if (flags.trial !== undefined && flags.trials !== undefined) throw Error('--trial 与 --trials 互斥')
  const selected = select(scenarios, flags.scenario)
  const policies = select(modes, flags.mode)
  const caps = select(limits, flags.limit)
  const against = flags.against === undefined ? undefined : select(modes, flags.against)[0]
  const review = flags.review
  if (review && against) throw Error('--review 与 --against 互斥')
  if (flags.trace) {
    if (selected.length * policies.length * caps.length !== 1 || flags.trials !== undefined || against) {
      throw Error('--trace 需要单个 --scenario、--mode、--limit，可加 --trial 和 --seed')
    }
    const scenario = selected[0], mode = policies[0], limit = caps[0]
    const input = inputFor(scenario, seed, trial)
    const { referenceMs, endMs, timeoutMs } = input
    return JSON.stringify({ seed, trial, scenario, mode, limit, review, referenceMs, endMs, timeoutMs,
      ...replay(input, { mode, limit, review }) }, null, 2)
  }
  const results = selected.flatMap(scenario => caps.flatMap(limit => {
    const n = scenario === 'tie' || flags.trial !== undefined ? 1 : count
    const sample = (mode: typeof modes[number], review = false) => Array.from({ length: n }, (_, i) =>
      replay(inputFor(scenario, seed, trial + i), { mode, limit, review }).metrics)
    const base = against && sample(against)
    return policies.map(mode => {
      const rows = mode === against && base ? base : sample(mode, review)
      return { seed, trial, scenario, limit, mode, ...summarize(rows),
        ...(review && { review, superseded: rows.reduce((n, r) => n + r.superseded, 0),
          lateCorrection: rows.reduce((n, r) => n + r.lateCorrection, 0),
          ...paired(rows, sample(mode)) }),
        ...(base && { against, ...paired(rows, base) }) }
    })
  }))
  if (flags.json) return JSON.stringify(results)
  return [Object.keys(results[0]).join('\t'), ...results.map(row =>
    Object.values(row).map(value => value ?? '-').join('\t'))].join('\n')
}

if (import.meta.main) {
  try {
    console.log(run(Bun.argv.slice(2)))
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
