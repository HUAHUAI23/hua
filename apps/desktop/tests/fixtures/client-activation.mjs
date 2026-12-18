/** Load the packaged Host's authenticated frontend in an isolated Electron renderer. */
import { app, BrowserWindow } from 'electron'

async function run() {
  const { HUA_SMOKE_URL: url, HUA_SMOKE_COOKIE: cookie } = process.env
  delete process.env.HUA_SMOKE_COOKIE
  if (!url || !cookie) throw new Error('Missing desktop smoke Host credentials')
  const origin = new URL(url).origin
  await app.whenReady()
  const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  const contents = window.webContents
  contents.session.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = details.requestHeaders
    if (new URL(details.url).origin === origin) headers.Cookie = cookie
    callback({ requestHeaders: headers })
  })
  contents.on('console-message', ({ message }) => {
    if (/\bentr(?:y|ies) did not activate\b/u.test(message)) {
      console.error(message)
      app.exit(1)
    }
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

run().then(() => app.exit(0), error => { console.error(error); app.exit(1) })
