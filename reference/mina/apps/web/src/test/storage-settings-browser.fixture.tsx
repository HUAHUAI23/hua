/** Real admin page with in-memory transport. No database or external service is reachable. */
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuthResponseSchema } from '@mina/contracts/modules/accounts'
import { DEFAULT_RUNTIME_RETENTION_POLICY, type RuntimeRetentionView, type StorageRetentionPolicyView } from '@mina/contracts/modules/storage'
import { I18nProvider } from '../app/i18n-provider'
import { writeStoredLocale } from '../app/locale-storage'
import { AuthProvider } from '../features/auth/components/auth-provider'
import { storeAuthSession } from '../features/auth/auth-session'
import { AdminStoragePanel } from '../features/admin/components/admin-storage-panel'
import { adminKeys } from '../features/admin/api/admin-keys'

const params = new URLSearchParams(location.search)
writeStoredLocale(params.get('locale') === 'en' ? 'en' : 'zh-Hans')
document.documentElement.classList.toggle('dark', params.get('theme') === 'dark')
const date = '2026-10-17T09:00:00.000Z'
const auth = AuthResponseSchema.parse({ user: { id: 'admin-fixture', role: 'admin', createdAt: date, updatedAt: date },
  session: { id: 'fixture', token: 'synthetic-offline-token-not-a-real-session', userId: 'admin-fixture', expiresAt: '2099-01-01T00:00:00.000Z' } })
storeAuthSession(auth)
const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } })
let media: StorageRetentionPolicyView = { revision: 0, source: 'default', policy: {
  autoPurgeEnabled: true, trashGraceDays: 30, purgeAfterDays: 7, maxTrashRatio: 1, sweepBatchSize: 100,
  overageCleanupEnabled: true, overageGraceDays: 30, overageRestoreDays: 7,
} }
let runtime: RuntimeRetentionView = { revision: 0, policy: structuredClone(DEFAULT_RUNTIME_RETENTION_POLICY) }
const run = { id: 'cleanup-fixture', byteSize: 2048, objectCount: 2, failureCount: 0, graceDays: 30, retentionDays: 7,
  startedAt: date, finishedAt: date, scope: 'platform', trigger: 'manual', status: 'succeeded' }
const state = {
  requests: [] as { path: string; method: string; body: unknown }[],
  failPreview: false,
  failRuns: false,
  emptyPreview: false,
  refreshMedia() { media = { ...media, revision: media.revision + 1 }; client.setQueryData(adminKeys.storagePolicy(), media) },
  refreshRuntime() { runtime = { ...runtime, revision: runtime.revision + 1 }; client.setQueryData([...adminKeys.storage(), 'runtime-retention'], runtime) },
  refetch() { return client.invalidateQueries({ queryKey: adminKeys.storage() }) },
}
declare global { interface Window { storageFixture: typeof state } }
window.storageFixture = state
window.fetch = async (input, init) => {
  const request = new Request(new URL(input instanceof Request ? input.url : String(input), location.href), init)
  const path = new URL(request.url).pathname
  const body = request.method === 'GET' ? undefined : await request.json()
  state.requests.push({ path, method: request.method, body })
  const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } })
  const failed = () => new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Synthetic failure' } }), { status: 500 })
  if (path === '/api/auth/session') return json(auth)
  if (path === '/api/admin/storage/policy') {
    if (request.method === 'PUT') {
      const { expectedRevision, ...policy } = body
      media = { policy, revision: expectedRevision + 1, source: 'database', updatedAt: date }
    }
    return json({ item: media })
  }
  if (path === '/api/admin/storage/runtime/policy') {
    if (request.method === 'PUT') runtime = { policy: body.policy, revision: body.expectedRevision + 1, updatedAt: date }
    return json({ item: runtime })
  }
  if (path === '/api/admin/storage/runtime/preview') return json({ item: { callRequests: 12, cleanupAudit: 0, sampled: true } })
  if (path === '/api/admin/storage/runtime/runs') return json({ items: [] })
  if (path === '/api/admin/storage/cleanup/preview') return state.failPreview ? failed() : json({ item: {
    eligibleBytes: state.emptyPreview ? 0 : 2048, eligibleObjectCount: state.emptyPreview ? 0 : 2,
    pendingPurgeBytes: 1024, pendingPurgeObjectCount: 1, trashedBytes: 4096, trashedObjectCount: 4, policy: media.policy,
  } })
  if (path === '/api/admin/storage/cleanup/runs') return state.failRuns ? failed() : json(request.method === 'POST'
    ? { item: run } : { items: [run], totalCount: 1, limit: 10, offset: 0 })
  throw new Error(`Unexpected fixture request: ${request.method} ${path}`)
}
createRoot(document.getElementById('root')!).render(<I18nProvider><QueryClientProvider client={client}>
  <AuthProvider><AdminStoragePanel onUserChange={() => {}} /></AuthProvider>
</QueryClientProvider></I18nProvider>)
