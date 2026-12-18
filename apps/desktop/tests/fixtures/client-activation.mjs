/** Load the packaged Host's authenticated frontend in an isolated Electron renderer. */
import { app, BrowserWindow } from 'electron'

let failed = false

function fail(message) {
  if (failed) return
  failed = true
  process.stderr.write(`${message}\n`, () => app.exit(1))
}

async function run() {
  const { HUA_SMOKE_URL: url, HUA_SMOKE_COOKIE: cookie } = process.env
  delete process.env.HUA_SMOKE_COOKIE
  if (!url || !cookie) throw new Error('Missing desktop smoke Host credentials')
  const target = new URL(url)
  const socketProtocol = target.protocol === 'https:' ? 'wss:' : 'ws:'
  await app.whenReady()
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  const contents = window.webContents
  contents.session.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders
    const requested = new URL(details.url)
    if (requested.host === target.host && (requested.protocol === target.protocol || requested.protocol === socketProtocol)) {
      headers.Cookie = cookie
    }
    callback({ requestHeaders: headers })
  })
  contents.on('console-message', ({ message }) => {
    if (/\bentr(?:y|ies) did not activate\b/u.test(message)) fail(message)
  })
  await window.loadURL(url)
  // The boot audit reports inactive plugins before replacing the boot page.
  await contents.executeJavaScript(`new Promise(resolve => {
    const check = () => {
      if (document.querySelector('#root > :not([data-dsh-boot])')) {
        observer.disconnect()
        resolve(true)
      }
    }
    const observer = new MutationObserver(check)
    observer.observe(document.getElementById('root'), { childList: true })
    check()
  })`)
}

run().then(() => {
  if (!failed) app.exit(0)
}, error => fail(error.stack ?? error))
