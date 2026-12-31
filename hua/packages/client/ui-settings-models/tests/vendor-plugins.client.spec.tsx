// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { PluginInfo } from '@deepseek-ai/dsh-api-remotes/client'
import type { ConnectionSettingsView, VendorPluginView } from '@hua/connections/types'
import { afterEach, expect, it, vi } from 'vitest'
import {
  GenerationPlugins, VendorBundleSection, type GenerationPluginActions,
} from '../src/client/GenerationPlugins.tsx'
import { ModelsSettingsSection, type ModelsSettingsActions } from '../src/client/ModelsSettingsSection.tsx'
import { createConnectionTests } from '../src/client/connection-tests.ts'
import { createPriceFocus } from '../src/client/price-focus.ts'
import type { VendorFocus } from '../src/client/vendor-plugins-domain.ts'
import { zh } from '../src/client/locales.ts'
import { vendors } from './fixtures.client.ts'

afterEach(cleanup)

const t = (key: keyof typeof zh) => zh[key]

const entry = (module: string, name: string, meta: PluginInfo['meta'], enabled = true) => ({
  entryId: `entry-${name}`, patchId: `hua-generation-vendor-${name}`, moduleName: module, enabled, meta,
}) as unknown as PluginInfo

const rows = [
  entry('@hua/ark', 'ark', { title: { en: 'Volcengine Ark', zh: '火山方舟' }, description: 'Volcengine · 火山方舟' }),
  entry('@hua/openai', 'openai', { title: '@hua/openai', description: 'OpenAI Images' }, false),
  entry('@hua/never', 'never', { title: '@hua/never', description: 'Never loaded' }),
]

const declared: readonly VendorPluginView[] = [
  { module: '@hua/ark', id: 'volcengine', name: 'Volcengine · 火山方舟', kinds: ['image', 'video'], families: ['Seedream', 'Seedance'], active: true, connectionIds: ['one', 'two'] },
  { module: '@hua/openai', id: 'openai', name: 'OpenAI', kinds: ['image'], families: ['GPT Image'], active: false, connectionIds: [] },
  { module: '@local/river', id: 'river', name: 'River', icon: 'data:image/png;base64,iVBORw0KGgo=', kinds: ['video'], families: ['Motion'], active: true, connectionIds: [] },
]

function actions(overrides: Partial<GenerationPluginActions> = {}) {
  return {
    list: vi.fn(async () => rows),
    vendors: vi.fn(async () => declared),
    reviewers: vi.fn(async () => [{ module: '@hua/ark', id: 'volcengine' }]),
    change: vi.fn<GenerationPluginActions['change']>(async () => 'applied'),
    pausedBy: vi.fn(async () => 0),
    resolveText: (text: Parameters<GenerationPluginActions['resolveText']>[0]) => typeof text === 'string' ? text : text.zh ?? text.en,
    open: vi.fn<GenerationPluginActions['open']>(),
    subscribe: () => () => {},
    ...overrides,
  } satisfies GenerationPluginActions
}

function mount(bound = actions()) {
  render(<GenerationPlugins {...{ view: 'page', actions: bound, t } as unknown as Parameters<typeof GenerationPlugins>[0]} />)
  return bound
}

const toggle = (name: string) => screen.getByRole('switch', { name })

it('describes each vendor from its declaration and links to its connections', async () => {
  const bound = mount()
  expect(await screen.findByText('提供图片、视频、素材备案 · Seedream · Seedance')).toBeTruthy()
  expect(screen.getByText('火山方舟', { selector: 'h4' })).toBeTruthy()
  expect(screen.getByText('已有 2 个连接')).toBeTruthy()
  expect(screen.getByText('未连接')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '管理连接 · 火山方舟' }))
  expect(bound.open).toHaveBeenCalledWith({ vendorId: 'volcengine', connectionId: 'one' })
  // 停用且没有连接的厂商不给出新增入口；从未注册过的插件只显示名称。
  expect(screen.queryByRole('button', { name: '去连接 · OpenAI' })).toBeNull()
  expect(screen.getByText('Never loaded', { selector: 'h4' })).toBeTruthy()
})

it('asks before pausing tasks and turns off directly without any', async () => {
  const bound = mount(actions({ pausedBy: vi.fn(async () => 2) }))
  await screen.findByText('火山方舟', { selector: 'h4' })
  fireEvent.click(toggle('火山方舟'))
  const dialog = await screen.findByRole('dialog', { name: '停用火山方舟？' })
  expect(within(dialog).getByText('会暂停 2 个任务，重新启用后继续。')).toBeTruthy()
  expect(bound.pausedBy).toHaveBeenCalledWith(['volcengine'])
  fireEvent.click(within(dialog).getByRole('button', { name: zh.kitCancel }))
  expect(bound.change).not.toHaveBeenCalled()
  fireEvent.click(toggle('火山方舟'))
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: '停用' }))
  expect(bound.change).toHaveBeenCalledWith('entry-ark', false)
  await waitFor(() => { expect(toggle('OpenAI').hasAttribute('disabled')).toBe(false) })
  // 启用不需要确认。
  fireEvent.click(toggle('OpenAI'))
  expect(bound.change).toHaveBeenCalledWith('entry-openai', true)
  expect(bound.pausedBy).toHaveBeenCalledTimes(2)
})

it('turns off without a dialog when nothing is running', async () => {
  const bound = mount()
  await screen.findByText('火山方舟', { selector: 'h4' })
  fireEvent.click(toggle('火山方舟'))
  await waitFor(() => { expect(bound.change).toHaveBeenCalledWith('entry-ark', false) })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps the provider on when tasks cannot be counted, and recovers on retry', async () => {
  const bound = mount(actions({ pausedBy: vi.fn(async () => { throw new Error('offline') }) }))
  await screen.findByText('火山方舟', { selector: 'h4' })
  fireEvent.click(toggle('火山方舟'))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(bound.change).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: zh.retry }))
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
})

function bundle(subject: unknown, bound = actions()) {
  return render(<VendorBundleSection {...{ subject, actions: bound, t } as unknown as Parameters<typeof VendorBundleSection>[0]} />)
}

const river = (enabled: boolean) => ({
  kind: 'bundle',
  pkg: { name: '@local/river', enabled, rows: [{ rowId: 'river', moduleName: '@local/river', enabled: true }] },
})

it.each([true, false])('shows the same row on a user vendor plugin page (enabled: %s)', async enabled => {
  const bound = actions()
  bundle(river(enabled), bound)
  const section = await screen.findByRole('region', { name: '生成厂商' })
  expect(within(section).getByText('提供视频 · Motion')).toBeTruthy()
  expect(within(section).queryByRole('switch')).toBeNull()
  expect(within(section).queryByRole('button', { name: '去连接 · River' }) !== null).toBe(enabled)
})

it('adds nothing to pages of other plugins', async () => {
  const bound = actions()
  const item = bundle({ kind: 'item', id: 'shell' }, bound)
  expect(item.container.innerHTML).toBe('')
  const other = bundle({ kind: 'bundle', pkg: { name: 'x', enabled: true, rows: [{ rowId: 'x', moduleName: 'x', enabled: true }] } }, bound)
  await waitFor(() => { expect(bound.vendors).toHaveBeenCalled() })
  expect(other.container.innerHTML).toBe('')
})

const saved: ConnectionSettingsView = {
  id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00002', kind: 'image', source: 'byok', upstream: '方舟图片', format: 'volcengine-ark',
  vendor: 'volcengine', baseUrl: 'https://••••', models: [], weight: 1, enabled: false, health: 'healthy', healthScore: 1,
  credentialConfigured: true,
}

function settings(request: VendorFocus) {
  const vendorFocus = createPriceFocus<VendorFocus>()
  vendorFocus.request(request)
  const hostActions = {
    listModels: async () => [],
    listConnections: async () => [saved],
    listVendors: async () => vendors,
    getCapabilitySource: async () => 'byok',
    followHealth: async function* () {},
    listChatModelPrices: async () => [],
  } as unknown as ModelsSettingsActions
  render(<ModelsSettingsSection page="generation" actions={hostActions} modelFocus={createPriceFocus()} priceFocus={createPriceFocus()}
    vendorFocus={vendorFocus} t={t} tests={createConnectionTests()} />)
  return vendorFocus
}

it('opens a new connection with the vendor chosen', async () => {
  const focus = settings({ vendorId: 'volcengine' })
  const dialog = await screen.findByRole('dialog', { name: zh.addConnection })
  // 有两种用途时先选用途，厂商保持预选。
  fireEvent.click(within(dialog).getByRole('button', { name: zh.dialogContinue }))
  expect(within(dialog).getByRole('radio', { name: /Volcengine/u }).getAttribute('aria-checked')).toBe('true')
  expect(focus.getSnapshot()).toBeUndefined()
})

it('goes straight to the details when the vendor has one use', async () => {
  settings({ vendorId: 'openai' })
  const dialog = await screen.findByRole('dialog', { name: zh.addConnection })
  expect(within(dialog).getByRole('button', { name: zh.dialogSave })).toBeTruthy()
})

it('shows and focuses the saved connection, including a disabled one', async () => {
  const scroll = vi.fn()
  Element.prototype.scrollIntoView = scroll
  settings({ vendorId: 'volcengine', connectionId: saved.id })
  await waitFor(() => { expect(document.activeElement?.textContent).toContain('方舟图片') })
  expect(scroll).toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
})
