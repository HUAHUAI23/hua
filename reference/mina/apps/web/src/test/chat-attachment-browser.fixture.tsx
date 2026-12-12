import { createRoot } from 'react-dom/client'
import { ChatDocumentAttachment } from '../features/workflow-canvas/agent-chat/components/ChatDocumentAttachment'
import { I18nProvider } from '../app/i18n-provider'

const root = createRoot(document.getElementById('root')!)
const fullText = '正文😀'.repeat(20000)
let aborted = 0, loads = 0
const nativeFetch = window.fetch.bind(window)
window.fetch = (input, init) => {
  if (String(input).includes('/attachments/')) {
    loads++
    init?.signal?.addEventListener('abort', () => { aborted++ }, { once: true })
  }
  return nativeFetch(input, init)
}
const mount = (id: string) => root.render(<I18nProvider><ChatDocumentAttachment key={id} threadId="thread" messageId={id} partIndex={0} user
  part={{ type: 'file', mediaObjectId: `media-${id}`, name: `${id}.txt`, extractedRef: { id: `text-${id}`, contentHash: 'a'.repeat(64), characters: id === 'first' ? fullText.length : 8 } }} /></I18nProvider>)
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const waitFor = async (check: () => boolean, label: string) => {
  for (let i = 0; i < 500; i++) { if (check()) return; await pause(10) }
  throw new Error(`Browser timeout: ${label}`)
}
const text = () => document.querySelector('[role="dialog"]')?.textContent ?? ''
const open = () => (document.querySelector('#root button') as HTMLButtonElement).click()
const close = async () => {
  (document.querySelector('[data-slot="dialog-close"]') as HTMLButtonElement).click()
  await waitFor(() => !document.querySelector('[role="dialog"]'), 'close dialog')
}
const control = (mode: string) => fetch('/control', { method: 'POST', body: mode })
const report = (value: unknown) => fetch('/report', { method: 'POST', body: JSON.stringify(value) })
window.addEventListener('error', event => { void report({ error: event.message }) })
window.addEventListener('unhandledrejection', event => { void report({ error: String(event.reason) }) })

async function run() {
  mount('first'); await waitFor(() => !!document.querySelector('#root button'), 'mount'); await pause(100)
  if (loads !== 0) throw new Error('History rendering fetched an unopened attachment')
  open(); await waitFor(() => text().includes(fullText), 'complete long body')
  if (Number(loads) !== 1) throw new Error('Preview fetched repeatedly')
  await close()
  await control('hold'); open(); await waitFor(() => loads === 2, 'held preview')
  const beforeClose = aborted
  await close(); await waitFor(() => aborted > beforeClose, 'close aborts request')
  await control('ok'); mount('second')
  await waitFor(() => document.querySelector('#root button')?.textContent?.includes('second') === true, 'switch message')
  open(); await waitFor(() => text().includes('new body'), 'new message preview')
  await control('release'); await pause(100)
  if (text().includes(fullText) || !text().includes('new body')) throw new Error('A late old response replaced the current preview')
  await close(); await control('fail'); open()
  await waitFor(() => !!document.querySelector('[role="alert"]'), 'visible load failure')
  await control('ok'); (document.querySelector('[role="alert"] button') as HTMLButtonElement).click()
  await waitFor(() => text().includes('new body'), 'manual retry')
  await close(); await control('hold'); open()
  await waitFor(() => loads === 6, 'pending request at unmount')
  const beforeUnmount = aborted
  root.unmount(); await waitFor(() => aborted > beforeUnmount, 'unmount aborts request')
  await control('release')
  await report({ passed: true, unopenedReads: 0, loads, completeTextCharacters: fullText.length,
    closeAbortsPendingRequest: true, unmountAbortsPendingRequest: true, lateResponseIgnored: true, manualRetryPassed: true })
}
void run().catch(error => report({ error: String(error), loads, aborted }))
