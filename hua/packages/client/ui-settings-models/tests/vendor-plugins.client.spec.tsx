// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { PluginInfo } from '@deepseek-ai/dsh-api-remotes/client'
import type { ConnectionSettingsView, VendorPluginView } from '@hua/connections/types'
import { afterEach, expect, it, vi } from 'vitest'
import {
  GenerationPlugins, VendorBundleSection, type GenerationPluginActions, type VendorBundleActions,
} from '../src/client/GenerationPlugins.tsx'
import { VendorStopDialog } from '../src/client/VendorStopDialog.tsx'
import { createVendorStop } from '../src/client/vendor-stop.ts'
import { ModelsSettingsSection, type ModelsSettingsActions } from '../src/client/ModelsSettingsSection.tsx'
import { createConnectionTests } from '../src/client/connection-tests.ts'
import { createPriceFocus } from '../src/client/price-focus.ts'
import { switchBundleRow, type BundleSwitches, type VendorFocus } from '../src/client/vendor-plugins-domain.ts'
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

type Change = GenerationPluginActions['change']
type SwitchRow = VendorBundleActions['switchRow']

interface Overrides {
  readonly pausedBy?: (ids: readonly string[]) => Promise<number>
  readonly change?: Change
  readonly switchRow?: SwitchRow
}

/** 页面操作与真实的确认状态，和插件启动时的接线一致。 */
function actions(overrides: Overrides = {}) {
  const read = vi.fn(async () => declared)
  const pausedBy = vi.fn(overrides.pausedBy ?? (async () => 0))
  const stop = createVendorStop(read, pausedBy)
  return {
    stop, pausedBy,
    list: vi.fn(async () => rows),
    vendors: read,
    reviewers: vi.fn(async () => [{ module: '@hua/ark', id: 'volcengine' }]),
    change: vi.fn<Change>(overrides.change ?? (async () => 'applied')),
    switchRow: vi.fn<SwitchRow>(overrides.switchRow ?? (async () => 'applied')),
    confirmStop: (modules: readonly string[], name?: string) => stop.confirm({ action: 'disable', modules }, name),
    resolveText: (text: Parameters<GenerationPluginActions['resolveText']>[0]) => typeof text === 'string' ? text : text.zh ?? text.en,
    open: vi.fn<GenerationPluginActions['open']>(),
    subscribe: () => () => {},
  }
}

function mount(bound = actions()) {
  render(<>
    <GenerationPlugins {...{ view: 'page', actions: bound, t } as unknown as Parameters<typeof GenerationPlugins>[0]} />
    <VendorStopDialog stop={bound.stop} t={t} />
  </>)
  return bound
}

const toggle = (name: string) => screen.getByRole('switch', { name })
const click = (name: string) => { fireEvent.click(screen.getByRole('button', { name })) }
const answer = async (title: string, button: string) => {
  const dialog = await screen.findByRole('dialog', { name: title })
  fireEvent.click(within(dialog).getByRole('button', { name: button }))
  return dialog
}

it('describes each vendor from its declaration and links to its connections', async () => {
  const bound = mount()
  expect(await screen.findByText('提供图片、视频、素材备案 · Seedream · Seedance')).toBeTruthy()
  expect(screen.getByText('火山方舟', { selector: 'h4' })).toBeTruthy()
  expect(screen.getByText('已有 2 个连接')).toBeTruthy()
  click('管理连接 · 火山方舟')
  expect(bound.open).toHaveBeenCalledWith({ vendorId: 'volcengine', connectionId: 'one' })
  // 从未注册过的插件只显示名称。
  expect(screen.getByText('Never loaded', { selector: 'h4' })).toBeTruthy()
})

it('turns a disabled vendor on before opening its new connection', async () => {
  const bound = mount()
  expect(await screen.findByText(zh.vendorNotConnectedOff)).toBeTruthy()
  click('启用并连接 · OpenAI')
  await waitFor(() => { expect(bound.open).toHaveBeenCalledWith({ vendorId: 'openai' }) })
  expect(bound.change).toHaveBeenCalledWith('entry-openai', true)
  expect(bound.pausedBy).not.toHaveBeenCalled()
})

it.each(['restart-required', 'failed'] as const)('stays on the page when turning on ends in %s', async application => {
  const bound = mount(actions({ change: async () => application }))
  await screen.findByText(zh.vendorNotConnectedOff)
  click('启用并连接 · OpenAI')
  expect(await screen.findByText(application === 'failed' ? zh.generationPluginsFailed : zh.generationPluginsRestart)).toBeTruthy()
  expect(bound.open).not.toHaveBeenCalled()
})

it('asks before pausing tasks and turns off directly without any', async () => {
  const bound = mount(actions({ pausedBy: async () => 2 }))
  await screen.findByText('火山方舟', { selector: 'h4' })
  fireEvent.click(toggle('火山方舟'))
  const dialog = await answer('停用火山方舟？', zh.kitCancel)
  expect(dialog.textContent).toContain('会暂停 2 个任务，重新启用后继续。')
  expect(bound.pausedBy).toHaveBeenCalledWith(['volcengine'])
  await waitFor(() => { expect(toggle('火山方舟').hasAttribute('disabled')).toBe(false) })
  expect(bound.change).not.toHaveBeenCalled()
  fireEvent.click(toggle('火山方舟'))
  await answer('停用火山方舟？', '停用')
  await waitFor(() => { expect(bound.change).toHaveBeenCalledWith('entry-ark', false) })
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
  const bound = mount(actions({ pausedBy: async () => { throw new Error('offline') } }))
  await screen.findByText('火山方舟', { selector: 'h4' })
  fireEvent.click(toggle('火山方舟'))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(bound.change).not.toHaveBeenCalled()
  click(zh.retry)
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
})

const river = (enabled: boolean, rowEnabled = enabled) => ({
  kind: 'bundle',
  pkg: { name: '@local/river', enabled, rows: [{ rowId: 'river', moduleName: '@local/river', enabled: rowEnabled }] },
})

function bundle(subject: unknown, bound = actions()) {
  return render(<>
    <VendorBundleSection {...{ subject, actions: bound, t } as unknown as Parameters<typeof VendorBundleSection>[0]} />
    <VendorStopDialog stop={bound.stop} t={t} />
  </>)
}

it('switches a user vendor on its plugin page after the same confirmation', async () => {
  const bound = actions({ pausedBy: async () => 1 })
  const subject = river(true)
  bundle(subject, bound)
  const section = await screen.findByRole('region', { name: '生成厂商' })
  expect(within(section).getByText('提供视频 · Motion')).toBeTruthy()
  fireEvent.click(toggle('River'))
  await answer('停用River？', zh.kitCancel)
  await waitFor(() => { expect(toggle('River').hasAttribute('disabled')).toBe(false) })
  expect(bound.switchRow).not.toHaveBeenCalled()
  fireEvent.click(toggle('River'))
  await answer('停用River？', '停用')
  await waitFor(() => { expect(bound.switchRow).toHaveBeenCalledWith(subject.pkg, subject.pkg.rows[0], false) })
  expect(bound.pausedBy).toHaveBeenCalledWith(['river'])
})

it.each([[false, true], [true, false]])('offers to turn a stopped user vendor on and connect (bundle: %s, row: %s)', async (enabled, rowEnabled) => {
  const bound = actions()
  const subject = river(enabled, rowEnabled)
  bundle(subject, bound)
  expect(await screen.findByText(zh.vendorNotConnectedOff)).toBeTruthy()
  click('启用并连接 · River')
  await waitFor(() => { expect(bound.open).toHaveBeenCalledWith({ vendorId: 'river' }) })
  expect(bound.switchRow).toHaveBeenCalledWith(subject.pkg, subject.pkg.rows[0], true)
})

it('reports a failed switch on the plugin page and clears it on retry', async () => {
  const bound = actions({ switchRow: async () => { throw new Error('refused') } })
  bundle(river(true), bound)
  await screen.findByRole('region', { name: '生成厂商' })
  fireEvent.click(toggle('River'))
  expect(await screen.findByText(zh.generationPluginsFailed)).toBeTruthy()
  click(zh.retry)
  await waitFor(() => { expect(screen.queryByRole('alert')).toBeNull() })
})

it('adds nothing to pages of other plugins', async () => {
  const bound = actions()
  const item = render(<VendorBundleSection {...{ subject: { kind: 'item', id: 'shell' }, actions: bound, t } as unknown as Parameters<typeof VendorBundleSection>[0]} />)
  expect(item.container.innerHTML).toBe('')
  const other = bundle({ kind: 'bundle', pkg: { name: 'x', enabled: true, rows: [{ rowId: 'x', moduleName: 'x', enabled: true }] } }, bound)
  await waitFor(() => { expect(bound.vendors).toHaveBeenCalled() })
  expect(other.container.innerHTML).toBe('')
})

it('counts every vendor a stop touches once and only those the modules hold', async () => {
  const pausedBy = vi.fn(async () => 3)
  const view = (module: string, id: string, active = true): VendorPluginView =>
    ({ module, id, name: id, kinds: ['video'], families: [], connectionIds: [], active })
  const stop = createVendorStop(async () => [
    view('a', 'one'), view('b', 'one'), view('b', 'two'), view('b', 'stale', false), view('c', 'three'),
  ], pausedBy)
  render(<VendorStopDialog stop={stop} t={t} />)
  const first = stop.confirm({ action: 'uninstall', modules: ['a', 'b'] })
  const dialog = await screen.findByRole('dialog', { name: '卸载one、two？' })
  expect(dialog.textContent).toContain('会暂停 3 个任务，重新安装后继续。')
  expect(pausedBy).toHaveBeenCalledWith(['one', 'two'])
  // 后一次确认取代前一次，前一次按取消处理。
  const second = stop.confirm({ action: 'disable', modules: ['c'] })
  await expect(first).resolves.toBe(false)
  await answer('停用three？', '停用')
  await expect(second).resolves.toBe(true)
  stop.answer(true)
  // 不提供厂商的插件和停用中的声明不询问。
  await expect(stop.confirm({ action: 'disable', modules: ['unrelated'] })).resolves.toBe(true)
  expect(pausedBy).toHaveBeenCalledTimes(2)
})

it('turns on the bundle before its row and leaves a row that is already right', async () => {
  const pkg = river(false, false).pkg as unknown as Parameters<typeof switchBundleRow>[1]
  const row = pkg.rows[0]!
  const entries = (enabled: boolean) => [{ entryId: 'entry-river', patchId: 'river', moduleName: '@local/river', enabled }] as unknown as PluginInfo[]
  const switches = (enabled: boolean) => ({
    setBundle: vi.fn<BundleSwitches['setBundle']>(async () => 'applied'),
    list: vi.fn(async () => entries(enabled)),
    setEntry: vi.fn<BundleSwitches['setEntry']>(async () => 'applied'),
  })
  const off = switches(false)
  await expect(switchBundleRow(off, pkg, row, true)).resolves.toBe('applied')
  expect(off.setBundle).toHaveBeenCalledWith('@local/river', true)
  expect(off.setEntry).toHaveBeenCalledWith('entry-river', true)
  const started = switches(true)
  await switchBundleRow(started, pkg, row, true)
  expect(started.setEntry).not.toHaveBeenCalled()
  const running = switches(true)
  await switchBundleRow(running, { ...pkg, enabled: true }, row, false)
  expect(running.setBundle).not.toHaveBeenCalled()
  expect(running.setEntry).toHaveBeenCalledWith('entry-river', false)
  const restart = { ...switches(false), setBundle: vi.fn<BundleSwitches['setBundle']>(async () => 'restart-required') }
  await expect(switchBundleRow(restart, pkg, row, true)).resolves.toBe('restart-required')
  expect(restart.list).not.toHaveBeenCalled()
  const missing = { ...switches(true), list: vi.fn(async () => []) }
  await expect(switchBundleRow(missing, { ...pkg, enabled: true }, row, false)).resolves.toBe('failed')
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

it('stays on the models page for a vendor it cannot offer', async () => {
  const focus = settings({ vendorId: 'gone' })
  await waitFor(() => { expect(focus.getSnapshot()).toBeUndefined() })
  expect(screen.queryByRole('dialog')).toBeNull()
})
