import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import type { AdminPricingModel, AdminPricingRule, AdminTaskDetail, AdminTaskListItem } from '@mina/contracts/modules/admin'

import { AppShell } from '../../app/app-shell'
import { I18nProvider, useI18n } from '../../app/i18n-provider'
import { AuthProvider } from '../../features/auth/components/auth-provider'
import { AdminPageShell } from '../../features/admin/components/AdminPageShell'
import { AdminTaskDetailSheet } from '../../features/admin/components/AdminTaskDetailSheet'
import { AdminTasksTable } from '../../features/admin/components/AdminTasksTable'
import { AdminPricingRuleDialog } from '../../features/admin/components/AdminPricingRuleDialog'
import { AdminBrowserAccessPanel } from '../../features/admin/components/admin-browser-access-panel'
import { AdminRuntimeTuningPanel } from '../../features/admin/components/admin-runtime-tuning-panel'
import { AdminStyleLibraryPanel } from '../../features/admin/components/admin-style-library-panel'
import '@mina/ui/globals.css'
import '../../app/styles.css'

/** The administration rail, task table and detail sheet over mocked HTTP. */
const client = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } })
const now = '2026-09-07T09:12:00.000Z'
const owner = {
  accountId: 'account_1', accountName: '林工作室', displayName: '林可',
  email: 'lin@example.com', userId: 'user_1', username: 'lin',
}

const task = (patch: Partial<AdminTaskListItem>): AdminTaskListItem => ({
  actualCost: 2, completedAt: now, createdAt: now, credentialSource: 'system', durationMs: 18_400,
  estimatedCost: 3, id: 'task_1', kind: 'image_generation', mode: 'sync',
  model: 'doubao-seedream-5-0', outputCount: 1, owner, prompt: '海边清晨，逆光的少女侧影。',
  provider: 'volcengine', retryCount: 0, startedAt: now, status: 'succeeded', updatedAt: now,
  usageAmount: 1, usageMetric: 'image', ...patch,
})

const items: AdminTaskListItem[] = [
  task({ preview: { kind: 'image', resourceId: 'resource_image' }, ...(new URLSearchParams(window.location.search).has('upstreams') ? { credentialSource: 'user', credentialUpstream: 'mogu' } : {}) }),
  task({
    durationMs: 96_000, id: 'task_2', kind: 'video_generation', model: 'doubao-seedance-1-5',
    preview: { kind: 'video', resourceId: 'resource_video' }, prompt: '镜头缓慢推近，海浪拍岸。',
    usageMetric: 'duration_second', ...(new URLSearchParams(window.location.search).has('upstreams') ? { credentialSource: 'user', credentialUpstream: 'volcengine' } : {}),
  }),
  task({ actualCost: undefined, id: 'task_3', prompt: '同一场景的第二版构图。', status: 'failed' }),
]

const detail: AdminTaskDetail = {
  owner,
  resources: [
    { accountId: 'account_1', direction: 'output', id: 'resource_image', kind: 'image', outputIndex: 0, role: 'generated_image', taskId: 'task_1', url: 'mina://media/media_1' },
    { accountId: 'account_1', direction: 'output', id: 'resource_video', kind: 'video', outputIndex: 1, role: 'generated_video', taskId: 'task_1', url: 'mina://media/media_2' },
    { accountId: 'account_1', direction: 'input', id: 'resource_input', kind: 'image', role: 'reference_image', taskId: 'task_1', url: 'https://provider.example/reference.png' },
  ],
  task: {
    accountId: 'account_1',
    config: { kind: 'image_generation', media: { inputImages: [], referenceAudios: [], referenceImages: [], referenceVideos: [] }, model: 'doubao-seedream-5-0', params: { size: '2048x2048' }, prompt: '海边清晨，逆光的少女侧影。', provider: 'volcengine' },
    cost: { estimatedCost: 3, actualCost: 2, usage: { amount: 1, metric: 'image' } },
    createdAt: now, id: 'task_1', kind: 'image_generation', mode: 'sync', model: 'doubao-seedream-5-0',
    provider: 'volcengine', retryCount: 0, status: 'succeeded', updatedAt: now,
  },
  transactions: [],
}

const pricingRule = {
  activeFrom: '2026-01-01T00:00:00.000Z', billingMetric: 'token', createdAt: now, currency: 'credit', id: 'rule_1',
  model: 'text-embedding-3-small', priority: 10, provider: 'knowledge-platform', registered: true, state: 'active',
  taskKind: 'ai_chat', unitPrice: 0.001, updatedAt: now,
} as AdminPricingRule
const pricingModels: AdminPricingModel[] = [
  { activeRuleCount: 1, billingMetric: 'image', displayName: 'Seedream 5.0 Pro', model: 'doubao-seedream-5-0-pro-260628', pricingKeys: ['1K', '1.5K', '2K'], provider: 'volcengine', taskKind: 'image_generation' },
  { activeRuleCount: 0, billingMetric: 'image', displayName: 'Gemini 3.1 Flash Image Preview', model: 'gemini-3.1-flash-image-preview', pricingKeys: ['1K', '2K'], provider: 'google', taskKind: 'image_generation' },
  { activeRuleCount: 6, billingMetric: 'image', displayName: 'GPT Image 2.5 Flare', model: 'gpt-image-2.5-flare', pricingKeys: ['quality:auto', 'quality:low', 'quality:medium', 'quality:high', 'quality:xhigh', 'quality:max'], provider: 'openai', taskKind: 'image_generation', minUnitPrice: 1, maxUnitPrice: 8 },
  { activeRuleCount: 0, billingMetric: 'token', displayName: 'DeepSeek V4.1 Flash', model: 'deepseek-v4.1-flash', pricingKeys: ['input', 'output'], provider: 'platform', taskKind: 'ai_chat' },
  { activeRuleCount: 3, billingMetric: 'duration_second', displayName: 'Seedance 2.5', model: 'doubao-seedance-2-5-260628', pricingKeys: ['resolution:480p', 'resolution:720p', 'resolution:1080p'], provider: 'volcengine', taskKind: 'video_generation', minUnitPrice: 5, maxUnitPrice: 8 },
]

/** The pricing rule form on its own: `?pricing=edit` or `?pricing=create`. */
function PricingDialogHarness({ mode }: { mode: 'create' | 'edit' }) {
  const { locale, messages: m } = useI18n()
  const [saved, setSaved] = useState<unknown>()
  return (
    <AppShell>
      <output data-testid="pricing-saved" hidden>{saved ? JSON.stringify(saved) : ''}</output>
      <AdminPricingRuleDialog
        isPending={false}
        locale={locale}
        m={m}
        models={pricingModels}
        onClose={() => {}}
        onCreate={setSaved}
        onUpdate={(_ruleId, input) => setSaved(input)}
        seed={mode === 'edit' ? { mode, rule: pricingRule } : { mode, model: pricingModels.find((item) => item.model === new URLSearchParams(window.location.search).get('model')) ?? pricingModels[0] }}
      />
    </AppShell>
  )
}

function Console() {
  const { locale, messages: m } = useI18n()
  const [selected, setSelected] = useState<AdminTaskListItem>()

  if (new URLSearchParams(window.location.search).has('browser-access')) return <AppShell><AdminBrowserAccessPanel /></AppShell>
  if (new URLSearchParams(window.location.search).has('runtime-tuning')) return <AppShell><AdminRuntimeTuningPanel /></AppShell>
  if (new URLSearchParams(window.location.search).has('style-library')) return <AppShell><AdminStyleLibraryPanel /></AppShell>
  const pricing = new URLSearchParams(window.location.search).get('pricing')
  if (pricing === 'edit' || pricing === 'create') return <PricingDialogHarness mode={pricing} />

  return (
    <AppShell>
      <AdminPageShell description={m.admin_tasks_description()} title={m.admin_tasks_title()}>
        <section className="overflow-hidden rounded-md border border-border bg-surface-container-lowest">
          <AdminTasksTable
            isFetching={false}
            isLoading={false}
            items={items}
            locale={locale}
            m={m}
            onOwnerSelect={() => {}}
            onPaginationChange={() => {}}
            onRowSelect={setSelected}
            pagination={{ pageIndex: 0, pageSize: 25 }}
            totalCount={items.length}
          />
        </section>
        <AdminTaskDetailSheet
          detail={selected ? detail : undefined}
          isLoading={false}
          item={selected}
          locale={locale}
          m={m}
          onOpenBilling={() => {}}
          onOpenChange={(open) => {
            if (!open) {
              setSelected(undefined)
            }
          }}
        />
      </AdminPageShell>
    </AppShell>
  )
}

const rootRoute = createRootRoute({ component: Console })
const paths = [
  '/admin/users', '/admin/billing', '/admin/storage', '/admin/tasks', '/admin/browser-access', '/admin/runtime-tuning', '/admin/style-library', '/projects', '/script',
  '/studio', '/assets', '/account/profile', '/account/storage', '/account/billing', '/account/agent',
]
const router = createRouter({
  history: createMemoryHistory({ initialEntries: [new URLSearchParams(window.location.search).has('browser-access') ? '/admin/browser-access'
    : new URLSearchParams(window.location.search).has('runtime-tuning') ? '/admin/runtime-tuning'
    : new URLSearchParams(window.location.search).has('style-library') ? '/admin/style-library' : '/admin/tasks'] }),
  routeTree: rootRoute.addChildren(paths.map((path) => createRoute({
    component: () => null,
    getParentRoute: () => rootRoute,
    path,
  }))),
})

createRoot(window.document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <I18nProvider>
      <AuthProvider>
        <RouterProvider basepath="/" router={router as never} />
      </AuthProvider>
    </I18nProvider>
  </QueryClientProvider>,
)
