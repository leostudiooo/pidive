// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { streamSimple } from '../../repos/pi/packages/ai/dist/api/openai-completions.js'
import { OPENAI_MODELS } from '../../repos/pi/packages/ai/dist/providers/openai.models.js'
import { createInterface } from 'node:readline'
import { Failure, Instructions, run } from './loop.ts'
import { desktop, windows } from './window.ts'

if (process.argv.length === 2 || (process.argv.length === 3 && ['plain', 'stream'].includes(process.argv[2]))) {
  process.env.PI_PACKAGE_DIR = import.meta.dirname + '/pidive-pi'
  const { interactive } = await import('./interactive.ts')
  await interactive(process.argv[2] === 'plain' ? 'plain' : 'stream')
} else await benchmark()

async function benchmark() {
  const stop = new AbortController()
  for (const name of ['SIGINT', 'SIGTERM'] as const) process.on(name, () => stop.abort())

  async function main() {
    const [mode, id, task] = process.argv.slice(2)
    if (mode === 'list') {
      for (const w of await windows()) console.log(w.window_id, w.pid, JSON.stringify(w.title))
      return
    }
    if ((mode !== 'plain' && mode !== 'stream') || !id || !task?.trim())
      throw new Failure('pidive list | pidive plain|stream WINDOW_ID "TASK"')
    const name = process.env.PIDIVE_MODEL || 'gpt-4o-mini'
    const baseUrl = process.env.PIDIVE_BASE_URL || 'https://api.openai.com/v1'
    const endpoint = new URL(baseUrl)
    if (
      endpoint.protocol !== 'https:' &&
      !(endpoint.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(endpoint.hostname))
    )
      throw new Failure('remote model requires HTTPS')
    const key = process.env[process.env.PIDIVE_KEY_ENV || 'OPENAI_API_KEY']
    if (!key) throw new Failure('missing model configuration')
    const model = {
      ...OPENAI_MODELS['gpt-4o-mini'],
      id: name,
      name,
      baseUrl,
      api: 'openai-completions' as const,
      compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens' as const },
    }
    const matches = (await windows()).filter((w) => String(w.window_id) === id)
    if (matches.length !== 1 || !matches[0].pid) throw new Failure('window missing or ambiguous')
    console.error(mode, 'window', id, '→', endpoint.origin, name, '· Ctrl+C to exit')
    const instructions = new Instructions()
    const input = createInterface({
      input: process.stdin,
      output: process.stderr,
      terminal: !!process.stdin.isTTY,
    })
    input.on('SIGINT', () => stop.abort())
    input.on('line', (line) => {
      if (!line.trim()) return
      instructions.send(line)
      console.error('已收到新指令，重新观察当前窗口')
    })
    console.error('随时输入新指令，回车发送。')
    try {
      await run(
        mode,
        task,
        desktop(matches[0]),
        { model, getApiKey: () => key },
        (_, context, options) => streamSimple(model, context, options),
        stop.signal,
        750,
        instructions,
      )
    } finally {
      input.close()
    }
  }
  try {
    await main()
  } catch (error) {
    if (!stop.signal.aborted) {
      console.error(error instanceof Failure ? error.message : 'pidive request or capture failed')
      process.exitCode = 1
    }
  }
}
