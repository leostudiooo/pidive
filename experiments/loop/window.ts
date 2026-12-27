// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { arr, int, obj, oneOf, opt, str } from '../../repos/pi/packages/schema/dist/index.js'
import { Failure, type WindowIO } from './loop.ts'

async function call(tool: string, args = {}, file?: string) {
  try {
    const { HOME, PATH, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, DISPLAY, WAYLAND_DISPLAY, XAUTHORITY } =
      process.env
    const { stdout } = await promisify(execFile)(
      'cua-driver',
      [
        'call',
        tool,
        JSON.stringify({ session: 'pidive', ...args }),
        ...(file ? ['--screenshot-out-file', file] : []),
      ],
      {
        env: { HOME, PATH, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, DISPLAY, WAYLAND_DISPLAY, XAUTHORITY },
        timeout: 10000,
        maxBuffer: 8 * 1024 * 1024,
      },
    )
    const result = JSON.parse(stdout)
    if (result.error || result.ok === false) throw Error()
    return result
  } catch {
    throw new Failure('cua-driver ' + tool + ' failed')
  }
}

type Target = { pid: number; window_id: number | string }
export async function windows(): Promise<(Target & { title: string; app_name?: string })[]> {
  const { windows } = await call('list_windows')
  if (!Array.isArray(windows)) throw new Failure('invalid window list')
  return windows.map(({ pid, window_id, title, app_name }) => ({ pid, window_id, title, app_name }))
}

export function desktop({ pid, window_id }: Target): WindowIO {
  const target = { pid, window_id }
  const point = { x: int({ minimum: 0 }), y: int({ minimum: 0 }) }
  const tools = [
    ['click', obj(point), 'Click at window pixel x,y'],
    ['type_text', obj({ ...point, text: str() }), 'Focus x,y and type text'],
    ['press_key', obj({ key: str() }), 'Press one key in this window'],
  ] as const
  return {
    tools: tools.map(([name, parameters, description]) => ({
      name,
      label: name,
      parameters,
      description,
      async execute(_, args, signal) {
        signal?.throwIfAborted()
        const result = await call('run_steps', {
          ...target,
          steps: [{ tool: name, args }],
          observe: { include_screenshot: false },
        })
        if (!result.ok || result.executed !== 1) throw new Failure('action not confirmed')
        return { content: [{ type: 'text', text: 'Executed' }], details: {} }
      },
    })),
    async capture() {
      const dir = await mkdtemp(tmpdir() + '/pidive-')
      try {
        const file = dir + '/window.png'
        const state = await call('get_window_state', { ...target, include_screenshot: true }, file)
        if (state.pid !== pid || state.window_id !== window_id || state.screenshot_frame_valid === false)
          throw new Failure('window identity or capture changed')
        const bytes = await readFile(file)
        const mimeType =
          bytes[0] === 137
            ? 'image/png'
            : bytes[0] === 255
              ? 'image/jpeg'
              : bytes.toString('ascii', 8, 12) === 'WEBP'
                ? 'image/webp'
                : null
        if (!mimeType) throw new Failure('unknown screenshot format')
        return { type: 'image', mimeType, data: bytes.toString('base64') }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
  }
}

// Desktop actions use the same native pixel grid as get_desktop_state.
// Never pass window metadata, the accessibility tree or raw driver output to Pi.
export async function captureScreen() {
  const dir = await mkdtemp(tmpdir() + '/pidive-screen-')
  try {
    const file = dir + '/screen.png'
    const state = await call('get_desktop_state', { max_image_dimension: 0 }, file)
    const png = await readFile(file)
    if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) throw new Failure('invalid desktop PNG')
    return {
      image: { type: 'image' as const, mimeType: 'image/png', data: png.toString('base64') },
      width: png.readUInt32BE(16),
      height: png.readUInt32BE(20),
      captureId: state.capture_id as string | undefined,
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const pixel = int({ minimum: 0 })
const point = { x: pixel, y: pixel }
export const screenTools = [
  [
    'click',
    obj({
      ...point,
      button: opt(oneOf(['left', 'middle', 'right', 'none'])),
      count: opt(int({ minimum: 1, maximum: 3 })),
    }),
    'Click at a screen pixel. Use count 2 for double-click or button none for hover.',
  ],
  [
    'press_key',
    obj({ key: str(), modifiers: opt(arr(oneOf(['ctrl', 'alt', 'shift', 'super']))) }),
    'Press a key or shortcut on the desktop, e.g. alt+f1 for GNOME Activities.',
  ],
  ['type_text', obj({ text: str() }), 'Type literal text into the currently focused field.'],
  [
    'scroll',
    obj({
      ...point,
      direction: oneOf(['up', 'down', 'left', 'right']),
      amount: opt(int({ minimum: 1, maximum: 50 })),
    }),
    'Scroll at a screen pixel.',
  ],
  ['drag', obj({ from_x: pixel, from_y: pixel, to_x: pixel, to_y: pixel }), 'Drag between screen pixels.'],
] as const

export async function screenAction(
  name: (typeof screenTools)[number][0],
  args: object,
  frame: Awaited<ReturnType<typeof captureScreen>>,
) {
  const allowed = screenTools.find(([tool]) => tool === name)![1].properties!
  const input = Object.fromEntries(Object.entries(args).filter(([key]) => Object.hasOwn(allowed, key)))
  for (const [key, value] of Object.entries(input)) {
    if (
      typeof value === 'number' &&
      ((key.endsWith('x') && value >= frame.width) || (key.endsWith('y') && value >= frame.height))
    )
      throw new Failure('outside screenshot')
  }
  await call(name, {
    ...input,
    target: { kind: 'desktop', display_id: 'primary' },
    ...(name === 'click' ? { capture_id: frame.captureId } : {}),
  })
}
