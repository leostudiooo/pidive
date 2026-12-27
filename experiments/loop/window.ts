// SPDX-License-Identifier: LicenseRef-MITNC-1.1
// Rights-Reserved: TDM reserved under EU 2019/790 Art. 4(3), subject to LICENSE
import { McpClient, StdioTransport } from '../../repos/pi/packages/mcp/dist/index.js'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { platform, tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { arr, compile, int, obj, oneOf, opt, str } from '../../repos/pi/packages/schema/dist/index.js'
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
        timeout: tool === 'run_steps' ? 61000 : 10000,
        maxBuffer: 8 * 1024 * 1024,
      },
    )
    const result = JSON.parse(stdout)
    if (result.error || result.ok === false) throw Error()
    return result
  } catch {
    if (tool === 'run_steps')
      throw new Failure(
        'Batch failed or incomplete. Inspect the next screenshot before continuing. Do not replay the batch.',
      )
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

// Keep capture IDs and subsequent actions on one MCP connection. Only a new
// observation can reconnect: never retry a possibly dispatched click.
export function desktopConnection() {
  let client: McpClient | undefined
  let session = ''
  async function capture(signal?: AbortSignal) {
    if (platform() !== 'darwin') return captureScreen()
    if (!client) {
      const next = new McpClient({ name: 'pidive', version: '1', requestTimeoutMs: 10000 })
      const env = { HOME: process.env.HOME!, PATH: process.env.PATH! }
      session = 'pidive-' + crypto.randomUUID().slice(0, 12)
      client = next
      next.onClose(() => {
        if (client === next) client = undefined
      })
      try {
        await next.connect(
          new StdioTransport({
            command: 'cua-driver',
            args: ['mcp'],
            inheritEnv: false,
            env,
            maxMessageBytes: 32 * 1024 * 1024,
          }),
        )
      } catch {
        await next.close()
        throw new Failure('Could not connect to cua-driver mcp')
      }
    }
    signal?.throwIfAborted()
    const result = await client.callTool(
      'get_desktop_state',
      { session, max_image_dimension: maxImageDimension },
      { signal },
    )
    const image = result.content.find((c) => c.type === 'image')
    const captureId = (result.structuredContent as { capture_id?: unknown } | undefined)?.capture_id
    if (result.isError || !image || image.mimeType !== 'image/png' || typeof captureId !== 'string')
      throw new Failure('Missing desktop image or capture ID')
    return screenFrame(image.data, captureId)
  }
  async function dispatch(tool: string, args: Record<string, unknown>) {
    if (platform() !== 'darwin') return call(tool, args)
    if (!client) throw new Failure('Desktop connection closed. Observe again.')
    const result = await client.callTool(
      tool,
      { session, ...args },
      { timeoutMs: tool === 'run_steps' ? 61000 : 10000 },
    )
    if (result.isError || (result.structuredContent as { ok?: boolean } | undefined)?.ok === false)
      throw new Failure('Desktop action failed. Verify the new screen before continuing.')
    return result.structuredContent ?? {}
  }
  return {
    capture,
    dispatch,
    close: async () => {
      await client?.close()
    },
  }
}

function screenFrame(data: string, captureId?: string) {
  const png = Buffer.from(data.slice(0, 32), 'base64')
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47) throw new Failure('invalid desktop PNG')
  return {
    image: { type: 'image' as const, mimeType: 'image/png', data },
    width: png.readUInt32BE(16),
    height: png.readUInt32BE(20),
    captureId,
  }
}

// Desktop actions use the same returned pixel grid as get_desktop_state.
// Never pass window metadata, the accessibility tree or raw driver output to Pi.
async function captureScreen() {
  const dir = await mkdtemp(tmpdir() + '/pidive-screen-')
  try {
    const file = dir + '/screen.png'
    const state = await call('get_desktop_state', { max_image_dimension: maxImageDimension }, file)
    const png = await readFile(file)
    return screenFrame(png.toString('base64'), state.capture_id)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const pixel = int({ minimum: 0 })
const point = { x: pixel, y: pixel }
const sequenceSchema = obj({ points: arr(obj(point), { minItems: 2, maxItems: 64 }) })
// Resolve on the machine running the bundle, which may differ from the build host.
export function desktopProfile(os = platform()) {
  const mac = os === 'darwin'
  const guidance = mac
    ? `You are controlling macOS. Use Command (cmd) for common shortcuts such as copy, paste, save and app switching.
To open an app, use Spotlight (cmd+space) or the Dock. Check that Spotlight is visible before typing the
application name. Verify the selected result before pressing return. Use the supplied image pixels directly. The driver handles display scaling.`
    : `You are controlling GNOME on Linux. Use Alt+F1 for Activities, search by application name,
and verify the selected result before pressing enter.`
  const tools = [
    [
      'click',
      obj({
        ...point,
        button: opt(oneOf(mac ? ['left', 'middle', 'right'] : ['left', 'middle', 'right', 'none'])),
        count: opt(int({ minimum: 1, maximum: 3 })),
      }),
      'Click at a screen pixel. Use count 2 for double-click.' + (mac ? '' : ' Use button none for hover.'),
    ],
    [
      'press_key',
      obj({
        key: str(),
        modifiers: opt(
          arr(oneOf(mac ? ['cmd', 'shift', 'option', 'alt', 'ctrl', 'fn'] : ['ctrl', 'alt', 'shift', 'super'])),
        ),
      }),
      mac
        ? 'Press a macOS key or shortcut. For Spotlight use key "space" with modifiers ["cmd"]. Use "return" to confirm.'
        : 'Press a key or shortcut on the desktop, e.g. alt+f1 for GNOME Activities.',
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
    [
      'click_sequence',
      sequenceSchema,
      'Click visible fixed targets in order in one batch. No observations or interruption between clicks. Stop before a layout change.',
    ],
  ] as const
  return { guidance, tools, maxImageDimension: mac ? 1440 : 0 }
}

export const { guidance: desktopGuidance, tools: screenTools, maxImageDimension } = desktopProfile()

const screenTarget = { kind: 'desktop', display_id: 'primary' }
const sequence = compile(sequenceSchema)

export function clickBatch(args: object, frame: { width: number; height: number; captureId?: string }) {
  if (!sequence.check(args)) throw new Failure('Invalid click sequence')
  const steps = args.points.map(({ x, y }, index) => {
    if (x >= frame.width || y >= frame.height) throw new Failure('outside screenshot')
    // Capture IDs are single-use. Subsequent clicks share the session screenshot grid.
    return {
      tool: 'click',
      args: { x, y, target: screenTarget, ...(index === 0 ? { capture_id: frame.captureId } : {}) },
    }
  })
  return { steps }
}

export async function screenAction(
  name: (typeof screenTools)[number][0],
  args: object,
  frame: ReturnType<typeof screenFrame>,
  dispatch: ReturnType<typeof desktopConnection>['dispatch'],
) {
  if (name === 'click_sequence') {
    const batch = clickBatch(args, frame)
    const result = await dispatch('run_steps', batch)
    if (result.ok !== true || result.executed !== batch.steps.length)
      throw new Failure('Incomplete batch. Verify the screen before continuing.')
    return
  }
  const allowed = screenTools.find(([tool]) => tool === name)![1].properties!
  const input = Object.fromEntries(Object.entries(args).filter(([key]) => Object.hasOwn(allowed, key)))
  for (const [key, value] of Object.entries(input)) {
    if (
      typeof value === 'number' &&
      ((key.endsWith('x') && value >= frame.width) || (key.endsWith('y') && value >= frame.height))
    )
      throw new Failure('outside screenshot')
  }
  await dispatch(name, {
    ...input,
    target: screenTarget,
    ...(name === 'click' ? { capture_id: frame.captureId } : {}),
  })
}
