/** Main owns the Computer Use stop controls independently of the conversation renderer. */
import { BrowserWindow, dialog, globalShortcut, screen } from 'electron'
import type { DesktopHostChannel } from './host-process.ts'
import type { DesktopLocale } from './locale.ts'
import { cuaWindowDocument } from './cua-window.ts'

/**
 * Select the helper shipped for this Desktop Host.
 * @param platform Desktop platform.
 * @param arch Desktop executable architecture.
 * @param version System version reported by Electron.
 * @returns Native platform, or an empty value to disable desktop control.
 */
export function cuaPlatform(platform: string, arch: string, version: string): string {
  if (platform === 'win32' && arch === 'x64') return platform
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64') && Number(version.split('.')[0]) >= 14) return platform
  return ''
}

const accelerator = 'CommandOrControl+Shift+.'
const shortcutLabel = process.platform === 'darwin' ? '⌘ + ⇧ + .' : 'Ctrl + Shift + .'

/**
 * Bind the floating window and shortcut to a single Host lifetime.
 * @param locale Current desktop language.
 * @param lifetime Aborted on Host failure, including before child exit.
 * @returns Private channel for activity updates and targeted cancellation.
 */
export function createCuaChannel(locale: () => DesktopLocale, lifetime: AbortSignal): DesktopHostChannel {
  return {
    attach(child, host) {
      const active = new Map<string, string>()
      let panel: BrowserWindow | undefined
      let registered = false
      let closed = false

      function warn(message: string): void {
        const messages = locale().messages
        void dialog.showMessageBox({ type: 'warning', message, detail: messages.cuaStopInChat })
          .catch((error: unknown) => { console.error('Computer Use warning failed', error) })
      }

      function stop(): void {
        for (const id of active.keys()) {
          const failed = (error: unknown): void => {
            if (error && active.has(id)) warn(locale().messages.cuaStopFailed)
          }
          try { child.send({ type: 'cua-stop', id }, failed) }
          catch (error) { failed(error) }
        }
      }

      function destroyPanel(): void {
        const previous = panel
        panel = undefined
        if (previous && !previous.isDestroyed()) previous.destroy()
      }

      function hide(): void {
        destroyPanel()
        if (registered) globalShortcut.unregister(accelerator)
        registered = false
      }

      function dispose(): void {
        closed = true
        lifetime.removeEventListener('abort', dispose)
        child.off?.('exit', dispose)
        active.clear()
        hide()
      }

      function unavailable(): void {
        destroyPanel()
        const messages = locale().messages
        warn([messages.cuaWindowUnavailable, registered ? shortcutLabel : messages.cuaShortcutUnavailable].join(' '))
      }

      function open(): void {
        try { registered = globalShortcut.register(accelerator, stop) }
        catch (error) { console.warn('Computer Use shortcut unavailable', error) }
        const { x, y, width, height } = screen.getPrimaryDisplay().workArea
        const window = new BrowserWindow({
          width: 384, height: 80, x: x + Math.round((width - 384) / 2), y: y + height - 104,
          show: false, frame: false, alwaysOnTop: true, skipTaskbar: true, resizable: false, minimizable: false,
          maximizable: false, fullscreenable: false, acceptFirstMouse: true,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        })
        panel = window
        window.setContentProtection(true)
        if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
        const failed = (): void => { if (panel === window) unavailable() }
        window.once('closed', failed)
        window.once('unresponsive', failed)
        window.webContents.once('render-process-gone', failed)
        window.webContents.on('will-navigate', (event) => { event.preventDefault() })
        window.webContents.setWindowOpenHandler(({ url }) => {
          if (panel === window && url === 'about:blank') stop()
          return { action: 'deny' }
        })
      }

      let revision = 0
      function render(): void {
        const window = panel
        if (!window) return
        const current = ++revision
        const document = cuaWindowDocument(locale(), [...active.values()], registered ? shortcutLabel : undefined)
        void window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(document)).then(() => {
          if (panel !== window || revision !== current) return
          window.showInactive()
          if (!window.isVisible()) unavailable()
        }).catch(() => { if (panel === window && revision === current) unavailable() })
      }

      child.on?.('exit', dispose)
      lifetime.addEventListener('abort', dispose, { once: true })
      return (message) => {
        if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'cua-activity') return false
        if (closed || host.stopping() || !('id' in message) || typeof message.id !== 'string' || !('name' in message)) return true
        const { id, name } = message
        const first = active.size === 0
        if (name === null) {
          if (!active.delete(id)) return true
        } else if (typeof name === 'string') {
          active.set(id, name)
        } else return true
        if (!active.size) hide()
        else {
          try {
            if (first) open()
            render()
          } catch (error) {
            console.warn('Computer Use window unavailable', error)
            unavailable()
          }
        }
        return true
      }
    },
  }
}
