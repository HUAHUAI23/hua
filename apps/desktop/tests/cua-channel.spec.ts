import { EventEmitter } from 'node:events'
import { beforeEach, expect, it, vi } from 'vitest'
import { createCuaChannel, cuaPlatform } from '../src/cua-channel.ts'
import { resolveDesktopLocale } from '../src/locale.ts'

it.each([
  ['darwin', 'arm64', '14.0', 'darwin'], ['darwin', 'x64', '15.1', 'darwin'],
  ['darwin', 'arm64', '13.6', ''], ['win32', 'x64', '10.0', 'win32'],
  ['win32', 'arm64', '10.0', ''], ['linux', 'x64', '24.04', ''],
])('selects the desktop helper for %s %s %s', (platform, arch, version, expected) => {
  expect(cuaPlatform(platform, arch, version)).toBe(expected)
})

const shell = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const windows: Panel[] = []
  class Panel extends EventEmitter {
    readonly webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn<(handler: (details: { url: string }) => { action: string }) => void>(),
    })
    readonly loadURL = vi.fn(async (_url: string) => {})
    readonly setVisibleOnAllWorkspaces = vi.fn()
    readonly setContentProtection = vi.fn()
    readonly showInactive = vi.fn()
    readonly isVisible = vi.fn(() => true)
    readonly isDestroyed = vi.fn(() => false)
    readonly destroy = vi.fn(() => { this.emit('closed') })
    constructor(readonly options: object) {
      super()
      windows.push(this)
    }
    click() {
      return this.webContents.setWindowOpenHandler.mock.calls[0]![0]({ url: 'about:blank' })
    }
    document() { return decodeURIComponent(this.loadURL.mock.calls.at(-1)![0]) }
  }
  return {
    windows, Panel, register: vi.fn<(...args: [string, () => void]) => boolean>(),
    unregister: vi.fn(), dialog: vi.fn(async () => ({})),
    display: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 1440, height: 900 } })),
  }
})

vi.mock('electron', () => ({
  BrowserWindow: shell.Panel, screen: { getPrimaryDisplay: shell.display },
  globalShortcut: { register: shell.register, unregister: shell.unregister },
  dialog: { showMessageBox: shell.dialog },
}))

beforeEach(() => {
  vi.clearAllMocks()
  shell.register.mockReturnValue(true)
  shell.windows.length = 0
})

function setup() {
  const lifetime = new AbortController()
  const send = vi.fn(() => true)
  const child = Object.assign(new EventEmitter(), { connected: true, send, kill: () => true })
  const receive = createCuaChannel(() => resolveDesktopLocale('zh'), lifetime.signal)
    .attach(child, { stopping: () => false, fail: (error) => { throw error } })
  return { lifetime, child, send, receive,
    activity: (name: string | null, id = 'one') => receive({ type: 'cua-activity', name, id }) }
}

it('offers global and window stops for all active programs without focus or conversation IPC', async () => {
  const f = setup()
  expect(f.receive({ type: 'ready' })).toBe(false)
  expect(f.receive({ type: 'cua-activity', id: 1, name: 'invalid' })).toBe(true)
  expect(shell.windows).toHaveLength(0)
  f.activity('剪映 <img src="x">')
  const panel = shell.windows[0]!
  expect(panel.options).toMatchObject({ alwaysOnTop: true, show: false, webPreferences: { sandbox: true, nodeIntegration: false } })
  expect(panel.setContentProtection).toHaveBeenCalledWith(true)
  expect(panel.document()).toContain('正在操作：剪映 &lt;img')
  expect(panel.document()).toContain('href="about:blank" target="_blank"')
  await Promise.resolve()
  expect(panel.showInactive).toHaveBeenCalledOnce()
  f.activity('应用二', 'two')
  expect(panel.document()).toContain('全部停止')
  expect(shell.register).toHaveBeenCalledOnce()
  const [accelerator, stop] = shell.register.mock.calls[0]!
  stop()
  expect(f.send).toHaveBeenCalledWith({ type: 'cua-stop', id: 'one' }, expect.any(Function))
  expect(f.send).toHaveBeenCalledWith({ type: 'cua-stop', id: 'two' }, expect.any(Function))
  f.activity(null, 'two')
  expect(panel.click()).toEqual({ action: 'deny' })
  expect(f.send).toHaveBeenCalledTimes(3)
  f.activity(null)
  expect(shell.unregister).toHaveBeenCalledWith(accelerator)
  expect(panel.destroy).toHaveBeenCalledOnce()
  expect(shell.dialog).not.toHaveBeenCalled()
})

it('leaves the stop button usable and does not unregister a shortcut owned elsewhere', () => {
  shell.register.mockReturnValue(false)
  const f = setup()
  f.activity('剪映')
  const panel = shell.windows[0]!
  expect(panel.document()).toContain('快捷键不可用')
  panel.click()
  expect(f.send).toHaveBeenCalledOnce()
  f.child.emit('exit')
  expect(shell.unregister).not.toHaveBeenCalled()
  expect(panel.destroy).toHaveBeenCalledOnce()
})

it.each(['open', 'load', 'crash', 'hidden'])('preserves global stop and reports the chat fallback on panel failure (%s)', async (failure) => {
  const f = setup()
  if (failure === 'open') shell.display.mockImplementationOnce(() => { throw new Error('No display') })
  f.activity('剪映')
  const panel = shell.windows[0]
  if (failure === 'load') {
    panel!.loadURL.mockRejectedValueOnce(new Error('Load failed'))
    f.activity('其他应用')
  }
  if (failure === 'crash') panel!.webContents.emit('render-process-gone')
  if (failure === 'hidden') panel!.isVisible.mockReturnValue(false)
  await Promise.resolve()
  await Promise.resolve()
  expect(shell.dialog).toHaveBeenCalledWith(expect.objectContaining({ detail: '可在对话中停止' }))
  shell.register.mock.calls[0]![1]()
  expect(f.send).toHaveBeenCalledOnce()
  f.lifetime.abort()
  expect(shell.unregister).toHaveBeenCalledOnce()
})

it('discards pending loads and late messages after the host exits', async () => {
  const f = setup()
  f.activity('剪映')
  f.child.emit('exit')
  f.activity('late')
  await Promise.resolve()
  expect(shell.windows).toHaveLength(1)
  expect(shell.windows[0]!.showInactive).not.toHaveBeenCalled()
  expect(shell.unregister).toHaveBeenCalledOnce()
  expect(shell.dialog).not.toHaveBeenCalled()
})
