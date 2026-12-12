import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useScriptChecks } from '../features/screenwriting/hooks/use-screenwriting'
import { canSubmitCheckpoint } from '../features/screenwriting/domain/checkpoint-confirmation'
import { screenwritingKeys } from '../features/screenwriting/api/keys'

const root = createRoot(document.getElementById('root')!)
const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 60_000 } } })
const reads: Record<string, number> = {}, aborts: Record<string, number> = {}
const invalidations = new Set<string>()
const unsubscribe = client.getQueryCache().subscribe(event => {
  if (event.type === 'updated' && event.action.type === 'invalidate') invalidations.add(JSON.stringify(event.query.queryKey))
})
const nativeFetch = window.fetch.bind(window)
window.fetch = (input, init) => {
  const match = /\/scripts\/([^/]+)\/stages\/1\/checks/.exec(String(input))
  if (match) {
    const id = match[1]!
    reads[id] = (reads[id] ?? 0) + 1
    init?.signal?.addEventListener('abort', () => { aborts[id] = (aborts[id] ?? 0) + 1 }, { once: true })
  }
  return nativeFetch(input, init)
}
let current: ReturnType<typeof useScriptChecks> | undefined
function Probe({ scriptId }: { scriptId: string }) {
  current = useScriptChecks(scriptId, 1, true)
  return <output data-script={current.query.data?.stageRun.scriptId ?? ''} data-status={current.query.status}
    data-detail={current.query.data?.detail ?? ''} data-confirm={String(canSubmitCheckpoint(current.query.data))} />
}
const mount = (scriptId: string) => root.render(<QueryClientProvider client={client}><Probe scriptId={scriptId} /></QueryClientProvider>)
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const waitFor = async (check: () => boolean, label: string, timeout = 6000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) { if (check()) return; await pause(10) }
  throw new Error(`Browser timeout: ${label}`)
}
const control = (mode: string) => fetch('/control', { method: 'POST', body: mode })
const report = (value: unknown) => fetch('/report', { method: 'POST', body: JSON.stringify(value) })
window.addEventListener('error', event => { void report({ error: event.message }) })
window.addEventListener('unhandledrejection', event => { void report({ error: String(event.reason) }) })

async function run() {
  for (const key of [screenwritingKeys.overview('story'), screenwritingKeys.steps('story', 1), screenwritingKeys.messages('story', 1), screenwritingKeys.documents('story')]) {
    client.setQueryData(key, { synthetic: true })
  }
  mount('story')
  await waitFor(() => (reads.story ?? 0) >= 3 && current?.query.data?.detail === 'progress', 'repeated lightweight polls')
  if (canSubmitCheckpoint(current?.query.data)) throw new Error('Running progress enabled confirmation')
  const runningPolls = reads.story
  await control('complete')
  await waitFor(() => current?.query.data?.detail === 'full', 'terminal details')
  if (current?.query.data?.round?.targetTasks[0]?.content !== '稿件😀'.repeat(20000)) throw new Error('Terminal read lost the complete retained draft')
  if (!canSubmitCheckpoint(current?.query.data)) throw new Error('Terminal permissions did not recover')
  await waitFor(() => invalidations.size === 4, 'completion refreshes dependent views')
  const terminalReads = reads.story
  await pause(2300)
  if (reads.story !== terminalReads) throw new Error('Terminal stage kept polling')

  await control('hold'); mount('old-story')
  await waitFor(() => reads['old-story'] === 1, 'held old scope')
  await control('running'); mount('new-story')
  await waitFor(() => (aborts['old-story'] ?? 0) > 0 && current?.query.data?.stageRun.scriptId === 'new-story', 'scope cancellation')
  await control('release'); await pause(100)
  if (current?.query.data?.stageRun.scriptId !== 'new-story') throw new Error('Late old response changed current scope')

  await control('hold'); mount('timeout-story')
  await waitFor(() => reads['timeout-story'] === 1, 'deadline request')
  await waitFor(() => (aborts['timeout-story'] ?? 0) > 0 && current?.query.isError === true, 'ten second request deadline', 11500)
  if (reads['timeout-story'] !== 1) throw new Error('Query retry overlapped the polling scheduler')
  await control('running'); await control('release')
  await current!.query.refetch()
  await waitFor(() => current?.query.data?.stageRun.scriptId === 'timeout-story', 'recovery after deadline')

  mount('denied')
  await waitFor(() => current?.query.isError === true && reads.denied === 1, 'auth failure')
  await pause(3300)
  if (reads.denied !== 1) throw new Error('Auth failure kept polling')

  await control('hold'); mount('unmount-story')
  await waitFor(() => reads['unmount-story'] === 1, 'held unmount request')
  root.unmount()
  await waitFor(() => (aborts['unmount-story'] ?? 0) > 0, 'unmount cancellation')
  await control('release'); await pause(100)
  const before = JSON.stringify(reads)
  await pause(2200)
  if (JSON.stringify(reads) !== before) throw new Error('Unmounted hook kept polling')
  unsubscribe(); client.clear()
  await report({ passed: true, runningPolls, completeTextCharacters: 80000, terminalStopsPolling: true,
    completionInvalidations: invalidations.size, scopeChangeAbortsRequest: true, lateResponseIgnored: true,
    requestDeadlineMs: 10000, deadlineRecoveryPassed: true, authStopsPolling: true, unmountAbortsRequest: true, reads })
}
void run().catch(error => report({ error: String(error), reads }))
