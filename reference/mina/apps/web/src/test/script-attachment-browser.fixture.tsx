import { createRoot } from 'react-dom/client'
import { ScriptMessageAttachments } from '../features/screenwriting/components/ScriptMessageAttachments'
import { useScriptAttachments } from '../features/screenwriting/hooks/use-script-attachments'
import { I18nProvider } from '../app/i18n-provider'
import type { ScriptAttachment } from '@mina/contracts/modules/screenwriting'

const root = createRoot(document.getElementById('root')!)
const fullText = '正文😀'.repeat(20000)
const first: ScriptAttachment = { kind: 'text', mediaObjectId: 'media-first', name: 'first.txt', mimeType: 'text/plain', byteSize: 200000,
  contentHash: 'b'.repeat(64), textRef: { id: 'first-text', contentHash: 'a'.repeat(64), characters: fullText.length } }
const second: ScriptAttachment = { ...first, mediaObjectId: 'media-second', name: 'second.txt', textRef: { ...first.textRef!, id: 'second-text', characters: 8 } }
let aborted = 0
const paths: string[] = []
const nativeFetch = window.fetch.bind(window)
window.fetch = (input, init) => {
  if (String(input).includes('/attachments/')) {
    paths.push(String(input)); init?.signal?.addEventListener('abort', () => { aborted++ }, { once: true })
  }
  return nativeFetch(input, init)
}
let replaceDraft: ((items: ScriptAttachment[]) => void) | undefined
function Probe({ items, prepared = false, filtered = false }: { items: ScriptAttachment[]; prepared?: boolean; filtered?: boolean }) {
  const drafts = useScriptAttachments('script', false)
  replaceDraft = drafts.replace
  return <><output data-over-budget={String(drafts.pending)} />
    <ScriptMessageAttachments items={items} scriptId="script" messageId={prepared ? undefined : 'message'} sourceItems={filtered ? [first, second] : undefined} /></>
}
const mount = (items: ScriptAttachment[], options: { prepared?: boolean; filtered?: boolean } = {}) => root.render(<I18nProvider><Probe items={items} {...options} /></I18nProvider>)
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
  mount([{ ...first, text: fullText }], { prepared: true })
  await waitFor(() => !!document.querySelector('#root button'), 'mount prepared preview')
  open(); await waitFor(() => text().includes(fullText), 'prepared complete text')
  if (paths.length) throw new Error('Prepared text triggered an unnecessary request')
  await close()
  mount([first, second]); await waitFor(() => document.querySelectorAll('#root button').length === 2, 'history mount'); await pause(100)
  if (paths.length) throw new Error('Unopened history triggered a body read')
  open(); await waitFor(() => text().includes(fullText), 'complete historical text')
  await close()
  mount([second], { filtered: true }); await waitFor(() => document.querySelectorAll('#root button').length === 1, 'filtered composer')
  open(); await waitFor(() => text().includes('new body'), 'original index lookup')
  if (!paths.at(-1)?.endsWith('/attachments/1/text')) throw new Error('Filtered attachment used its composer index')
  await close(); await control('hold'); mount([first, second])
  await waitFor(() => document.querySelectorAll('#root button').length === 2, 'restore full history'); open()
  await waitFor(() => paths.length === 3, 'held preview')
  const beforeClose = aborted
  await close(); await waitFor(() => aborted > beforeClose, 'close aborts request')
  await control('ok'); mount([second], { filtered: true })
  await waitFor(() => document.querySelectorAll('#root button').length === 1, 'second selection')
  open(); await waitFor(() => text().includes('new body'), 'new preview')
  await control('release'); await pause(100)
  if (text().includes(fullText) || !text().includes('new body')) throw new Error('Late old response replaced the current preview')
  await close(); await control('fail'); open()
  await waitFor(() => !!document.querySelector('[role="alert"]'), 'visible load failure')
  await control('ok'); (document.querySelector('[role="alert"] button') as HTMLButtonElement).click()
  await waitFor(() => text().includes('new body'), 'manual retry')
  await close()
  replaceDraft!([first, second].map(item => ({ ...item, textRef: { ...item.textRef!, characters: 110000 } })))
  await waitFor(() => document.querySelector('output')?.getAttribute('data-over-budget') === 'true', 'reference-only draft budget')
  await control('hold'); open(); await waitFor(() => paths.length === 7, 'request at unmount')
  const beforeUnmount = aborted
  root.unmount(); await waitFor(() => aborted > beforeUnmount, 'unmount aborts request')
  await control('release')
  await report({ passed: true, preparedPreviewReads: 0, unopenedReads: 0, loads: paths.length, completeTextCharacters: fullText.length,
    originalMessageIndexUsed: true, draftTextBudgetPassed: true, closeAbortsPendingRequest: true, unmountAbortsPendingRequest: true,
    lateResponseIgnored: true, manualRetryPassed: true })
}
void run().catch(error => report({ error: String(error), paths, aborted }))
