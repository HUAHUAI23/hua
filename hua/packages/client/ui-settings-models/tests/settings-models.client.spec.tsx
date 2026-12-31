// @vitest-environment jsdom
import type { ComponentType } from 'react'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import { ModelKeySchema } from '@hua/contracts'
import type {
  ConnectionHealthUpdate,
  ConnectionKind,
  ConnectionSettingsView,
  ConnectionTestResult,
} from '@hua/connections/types'
import type { ModelInfo } from '@hua/generation/types'
import { documentationLink } from '../src/client/RelayCheck.tsx'
import { ConnectionList } from '../src/client/ConnectionList.tsx'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HUA_MODELS_SETTINGS_SECTION_ID,
  HUA_USAGE_SETTINGS_SECTION_ID,
  ModelsSettingsSection,
  PromptModulesSettingsSection,
  UsageSettingsSection,
  apply,
  createConnectionTests,
  createPriceFocus,
  en,
  zh,
  type ConnectionTests,
  type ModelsSettingsActions,
  type ModelsSettingsLocaleKey,
  type PriceFocus,
  type PromptFocus,
  type PromptModulesSettingsActions,
} from '../src/client/index.ts'

import { imageOperations, videoOperations, seedream, vendors } from './fixtures.client.ts'

afterEach(() => { cleanup() })

const sampleModels: readonly ModelInfo[] = [
  {
    key: ModelKeySchema.parse('image/openai/gpt-image-1'),
    kind: 'image',
    displayName: 'GPT Image 1',
    description: 'High fidelity image generation and editing',
    apiFormats: ['openai-images'],
    capabilities: { outputKind: 'image', supportsReferenceImages: true },
    pricing: { currency: 'USD', billingMetric: 'image' },
  },
  {
    key: ModelKeySchema.parse('video/volcengine/seedance-1-pro'),
    kind: 'video',
    displayName: 'Seedance 1 Pro',
    description: 'First- and last-frame controllable video generation',
    apiFormats: ['volcengine-ark'],
    capabilities: { outputKind: 'video', supportsFirstFrame: true, supportsLastFrame: true },
    pricing: { currency: 'CNY', billingMetric: 'duration_second' },
  },
]

const sampleConnections: readonly ConnectionSettingsView[] = [
  {
    id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00001',
    kind: 'llm',
    source: 'byok',
    upstream: 'OpenAI Gateway',
    format: 'openai-compatible',
    baseUrl: 'https://••••',
    models: ['gpt-4o', 'gpt-4.1-mini'],
    weight: 2,
    enabled: true,
    health: 'healthy',
    healthScore: 1,
    credentialConfigured: true,
    maskedSecret: '••••abcd',
  },
  {
    id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00002',
    kind: 'image',
    source: 'byok',
    upstream: 'OpenAI Images',
    format: 'openai-images',
    vendor: 'openai',
    channel: 'official',
    baseUrl: 'https://••••',
    models: [],
    weight: 1,
    enabled: true,
    health: 'healthy',
    healthScore: 1,
    credentialConfigured: true,
    maskedSecret: '••••9876',
  },
]

const translateEn = (key: ModelsSettingsLocaleKey): string => en[key]
const translateZh = (key: ModelsSettingsLocaleKey): string => zh[key]

function createHealthChannel() {
  const queue: ConnectionHealthUpdate[] = []
  let ready = Promise.withResolvers<undefined>()
  let aborted = false
  const followHealth: ModelsSettingsActions['followHealth'] = async function* (signal) {
    const onAbort = () => {
      aborted = true
      ready.resolve(undefined)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      while (!signal.aborted) {
        const next = queue.shift()
        if (next) yield next
        else {
          await ready.promise
          ready = Promise.withResolvers<undefined>()
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }
  return {
    isAborted: () => aborted,
    emit(update: ConnectionHealthUpdate) {
      queue.push(update)
      ready.resolve(undefined)
    },
    followHealth,
  }
}

function createActions(overrides: Partial<ModelsSettingsActions> = {}): ModelsSettingsActions {
  const sourceState: Record<ConnectionKind, 'byok' | 'cloud'> = {
    llm: 'byok',
    image: 'byok',
    video: 'byok',
    audio: 'byok',
  }
  const healthChannel = createHealthChannel()
  return {
    listModels: vi.fn(async () => sampleModels),
    listConnections: vi.fn(async () => sampleConnections),
    probeChat: vi.fn<ModelsSettingsActions['probeChat']>(async () => ({ outcome: 'ok' as const })),
    customChatModels: vi.fn<ModelsSettingsActions['customChatModels']>(async input => input.models),
    listVendors: vi.fn(async () => vendors),
    upsertConnection: vi.fn<ModelsSettingsActions['upsertConnection']>(async input => ({
      id: input.id ?? '018f2f4e-7a50-7cc0-8a12-0d8d4ef00099',
      kind: input.kind,
      source: input.source,
      upstream: input.upstream,
      format: input.format,
      ...(input.vendor === undefined ? {} : { vendor: input.vendor }),
      baseUrl: input.kind === 'llm' ? 'https://••••' : input.baseUrl ?? 'https://••••',
      ...(input.endpoints && { endpoints: input.endpoints }),
      models: [...input.models],
      weight: input.weight,
      enabled: input.enabled,
      health: 'healthy' as const,
      healthScore: 1,
      credentialConfigured: true,
      maskedSecret: '••••newk',
    })),
    setModelShare: vi.fn(async () => {}),
    removeConnection: vi.fn(async () => {}),
    testConnection: vi.fn<ModelsSettingsActions['testConnection']>(async () => ({
      ok: true,
      outcome: 'ok' as const,
      latencyMs: 92,
      status: 200,
      message: '连接成功，已获取模型列表',
    })),
    getCapabilitySource: vi.fn<ModelsSettingsActions['getCapabilitySource']>(async kind => sourceState[kind]),
    setCapabilitySource: vi.fn<ModelsSettingsActions['setCapabilitySource']>(async (kind, source) => {
      sourceState[kind] = source
    }),
    followHealth: healthChannel.followHealth,
    listChatModelPrices: vi.fn(async () => []),
    getModelPrice: vi.fn<ModelsSettingsActions['getModelPrice']>(),
    saveModelPrice: vi.fn<ModelsSettingsActions['saveModelPrice']>(),
    removeModelPrice: vi.fn<ModelsSettingsActions['removeModelPrice']>(),
    ...overrides,
  }
}

const cloudConnection = (kind: ConnectionKind): ConnectionSettingsView => ({
  id: `018f2f4e-7a50-7cc0-8a12-0d8d4ef0c${kind}`,
  kind,
  source: 'cloud',
  upstream: 'hua-cloud',
  format: 'hua-cloud',
  baseUrl: 'https://••••',
  models: ['cloud-model'],
  weight: 1,
  enabled: true,
  health: 'healthy',
  healthScore: 1,
  credentialConfigured: false,
})

function renderSection(page: 'assistant' | 'generation', actions: ModelsSettingsActions, options: {
  billing?: import('../src/client/model-billing.tsx').ModelBilling
  t?: typeof translateEn
  tests?: ConnectionTests
  priceFocus?: PriceFocus
} = {}) {
  return render(
    <ModelsSettingsSection
      page={page}
      actions={actions}
      billing={options.billing}
      modelFocus={createPriceFocus()}
      priceFocus={options.priceFocus ?? createPriceFocus()}
      t={options.t ?? translateEn}
      tests={options.tests ?? createConnectionTests()}
    />,
  )
}

function vendorUpdates() {
  let view = { vendorRevision: 0, sources: {}, failed: false, cloud: { summary: '', blocked: undefined, revision: 0 } }
  const listeners = new Set<() => void>()
  return {
    billing: {
      get: () => view,
      subscribe(notify: () => void) { listeners.add(notify); return () => { listeners.delete(notify) } },
      openModels: vi.fn(), openAccount: vi.fn(), DraftNotice: () => null,
    },
    listeners,
    refresh: async () => {
      view = { ...view, vendorRevision: view.vendorRevision + 1 }
      await act(async () => { for (const notify of listeners) notify() })
    },
  }
}

async function row(name: string): Promise<HTMLElement> {
  if (!screen.queryByRole('heading', { name, level: 3 })) {
    const target = await screen.findByText(name)
    const service = target.closest('button[aria-expanded=false]')
    if (service) {
      fireEvent.click(service)
      fireEvent.click(screen.getByRole('button', { name: /Advanced settings|高级设置/ }))
    }
  }
  const heading = await screen.findByRole('heading', { name, level: 3 })
  return heading.closest('li')!
}

function chooseFromMenu(card: HTMLElement, name: string, item: string): void {
  fireEvent.click(within(card).getByRole('button', { name: en.actionMore.replace('{name}', name) }))
  fireEvent.click(screen.getByRole('menuitem', { name: item }))
}

const openFold = (title: string) => { fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${title}`, 'u') })) }

describe('ModelsSettingsSection', () => {
  it('previews proportional shares, reloads the saved group and rejects invalid or all-zero splits', async () => {
    const model = String(sampleModels[0]!.key)
    const rows = [60, 30, 10].map((percent, i) => ({
      ...sampleConnections[1]!, id: 'c' + String(i), serviceId: 's' + String(i), upstream: 'Studio', modelShares: { [model]: percent },
    }))
    const setModelShare = vi.fn(async () => {
      rows.forEach((row, i) => { row.modelShares[model] = i === 0 ? 100 : 0 })
    })
    renderSection('generation', createActions({ listConnections: async () => rows, setModelShare }))
    const card = within(await screen.findByRole('region', { name: 'GPT Image 1' }))
    const inputs = card.getAllByRole<HTMLInputElement>('textbox')
    const first = inputs[0]!
    fireEvent.change(first, { target: { value: '50' } })
    expect(inputs.map(input => input.value)).toEqual(['50', '38', '12'])
    fireEvent.change(first, { target: { value: '100' } })
    fireEvent.blur(first)
    await waitFor(() => { expect(first.readOnly).toBe(false) })
    expect(card.getAllByText(en.connectionStandby)).toHaveLength(2)
    expect(setModelShare).toHaveBeenCalledWith('c0', model, 100)
    for (const value of ['0', '', '-1', '1.5', '101', '1000']) {
      fireEvent.change(first, { target: { value } })
      expect(card.getByRole('alert').textContent).toBe(value === '0' ? en.splitLast : en.splitInvalid)
      fireEvent.blur(first)
      expect(first.value).toBe('100')
    }
    expect(setModelShare).toHaveBeenCalledTimes(1)
  })

  it('omits the split for a single service', async () => {
    const item = { ...sampleConnections[1]!, serviceId: 'single', modelShares: { model: 100 } }
    renderSection('generation', createActions({ listConnections: async () => [item] }))
    await screen.findByText(item.upstream)
    expect(screen.queryByText(en.splitTitle)).toBeNull()
  })

  it('hides command-line authorization without a desktop bridge', async () => {
    renderSection('generation', createActions())
    await screen.findByText('OpenAI Images')
    expect(screen.queryByRole('switch', { name: en.cliCredentials })).toBeNull()
  })

  it('waits for a confirmed grant and offers revocation on keychain failure', async () => {
    const pending = Promise.withResolvers<string>()
    const set = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce('disabled')
    vi.stubGlobal('dshDesktop', { cliCredentials: { get: async () => 'disabled', set } })
    try {
      renderSection('assistant', createActions(), { t: translateZh })
      const toggle = await screen.findByRole('switch', { name: zh.cliCredentials })
      await waitFor(() => { expect(toggle.hasAttribute('disabled')).toBe(false) })
      fireEvent.click(toggle)
      expect(toggle.hasAttribute('disabled')).toBe(true)
      expect(toggle.getAttribute('aria-checked')).toBe('false')
      fireEvent.click(toggle)
      expect(set).toHaveBeenCalledExactlyOnceWith(true)
      pending.reject(new Error('private error'))
      await screen.findByText(zh.cliCredentialsError)
      expect(screen.queryByText('private error')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: zh.cliCredentialsRevoke }))
      expect(set).toHaveBeenLastCalledWith(false)
      expect((await screen.findByRole('switch', { name: zh.cliCredentials })).getAttribute('aria-checked')).toBe('false')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each([['en', translateEn], ['zh', translateZh]] as const)('uses plugin storage labels and fields in %s', async (lang, t) => {
    const video = { ...sampleConnections[1]!, kind: 'video' as const }
    const label = { en: 'Studio storage', zh: '工作室存储' }
    const container = { en: 'Container', zh: '容器' }
    const project = { en: 'Project', zh: '项目' }
    const adapter: import('@hua/media-review/types').ReviewSettings['adapters'][number] = {
      id: 'studio', name: 'Studio', source: 'url', credential: 'connection', dedicated: { label, fields: ['container'] },
      reviews: ['image'], supports: ['video/test/demo'], helpUrl: 'https://example.invalid/guide', limits: {},
      settings: [
        { type: 'text', key: 'container', label: container, default: 'auto' },
        { type: 'text', key: 'bucket', label: project, default: 'default' },
      ],
    }
    const storage = { presets: [], warnings: [], saved: {
      endpoint: 'https://storage.example.org', region: 'test', bucket: 'images', style: 'virtual' as const,
    } }
    const view = { adapters: [adapter], storage }
    const configure = vi.fn().mockResolvedValue({
      ...view, adapterId: adapter.id, shared: true, available: true, canRecheck: true, values: { container: 'auto', bucket: 'studio' },
    })
    renderSection('generation', createActions({ listConnections: async () => [video], review: {
      language: () => lang, settings: async () => view, configure,
    } }), { t })
    fireEvent.click(await screen.findByText(video.upstream))
    await screen.findByText(label[lang])
    const review = screen.getByRole('button', { name: t('serviceReview') + ' ' + t('reviewPending'), expanded: false })
    expect(within(review).queryByRole('img')).toBeNull()
    fireEvent.click(review)
    fireEvent.click(screen.getByText(t('reviewMore')))
    type(screen.getByLabelText(container[lang]), '')
    type(screen.getByLabelText(project[lang]), 'studio')
    expect(screen.getByText(t('reviewSave')).closest('button')?.disabled).toBe(true)
    fireEvent.click(screen.getByText(t('storageOther')))
    expect(screen.queryByLabelText(container[lang])).toBeNull()
    expect(screen.getByLabelText<HTMLInputElement>(project[lang]).value).toBe('studio')
    fireEvent.click(screen.getByText(t('reviewSave')))
    await screen.findByText(t('reviewAgain'))
    expect(within(review).getByText(t('reviewPurpose'))).toBeTruthy()
    expect(within(review).getByRole('img', { name: t('reviewReady') })).toBeTruthy()
    expect(configure).toHaveBeenCalledExactlyOnceWith({ id: video.id, adapterId: adapter.id, shared: true,
      values: { container: 'auto', bucket: 'studio' } })
  })

  it('checks shared storage separately, then binds it without resending either key', async () => {
    const video = { ...sampleConnections[1]!, kind: 'video' as const, format: 'volcengine-ark', vendor: 'volcengine' }
    const adapter: import('@hua/media-review/types').ReviewSettings['adapters'][number] = {
      id: 'studio', name: 'Studio', source: 'url', dedicated: { fields: [] }, credential: 'connection',
      reviews: ['image'], supports: ['video/test/demo'], helpUrl: 'https://example.invalid/guide', limits: {}, settings: [],
    }
    const view = { adapters: [adapter], adapterId: adapter.id, available: true, canRecheck: true,
      storage: { presets: [], warnings: [] } }
    const saved = { endpoint: 'https://s3.example.org', region: 'eu-test', bucket: 'images', style: 'virtual' }
    const configured = { ...view, storage: { ...view.storage, saved, warnings: ['no_expiration'] } }
    const configure = vi.fn().mockResolvedValueOnce({ ...view, storageFailure: 'bucket' })
      .mockResolvedValueOnce(configured).mockResolvedValueOnce({ ...configured, shared: true }).mockResolvedValueOnce(configured)
    renderSection('generation', createActions({ listConnections: async () => [video], review: {
      language: () => 'en', settings: async () => view, configure,
    } }))
    fireEvent.click(await screen.findByText(video.upstream))
    fireEvent.click(await screen.findByText(en.storageOther))
    fireEvent.click(screen.getByRole('button', { name: /^Asset review / }))
    expect(screen.getByText(en.reviewSave).closest('button')?.disabled).toBe(true)
    for (const [label, value] of [[en.storageRegion, saved.region], [en.storageEndpoint, saved.endpoint],
      [en.storageBucket, saved.bucket], [en.storageId, 'test-id'], [en.storageSecret, 'test-key']] as const) {
      type(screen.getByLabelText(label), value)
    }
    fireEvent.click(screen.getByText(en.storageSave))
    await screen.findByText(en.storageBucketError)
    expect(screen.getByLabelText<HTMLInputElement>(en.storageSecret).value).toBe('test-key')
    fireEvent.click(screen.getByText(en.storageSave))
    await screen.findByText(en.storageExpiration)
    expect(configure).toHaveBeenLastCalledWith({ id: video.id, adapterId: adapter.id,
      relay: { ...saved, accessKeyId: 'test-id', secretAccessKey: 'test-key' } })
    fireEvent.click(screen.getByText(en.reviewSave))
    await screen.findByText(en.reviewAgain)
    expect(configure).toHaveBeenLastCalledWith({ id: video.id, adapterId: adapter.id, shared: true })
    fireEvent.click(screen.getByText(en.storageDedicated))
    fireEvent.click(screen.getByText(en.reviewSave))
    await screen.findByText(en.reviewAgain)
    expect(configure).toHaveBeenLastCalledWith({ id: video.id, adapterId: adapter.id, shared: false })
  })

  it('renders an added review adapter from its bilingual fields and rechecks without sending secrets', async () => {
    const video = { ...sampleConnections[1]!, kind: 'video' as const, format: 'volcengine-ark', vendor: 'volcengine' }
    const adapter: import('@hua/media-review/types').ReviewSettings['adapters'][number] = {
      id: 'studio', name: 'Studio', source: 'file', credential: 'own', reviews: ['image'], supports: ['video/test/demo'],
      helpUrl: 'https://example.invalid/guide', limits: {}, instructions: { zh: '先开通审核', en: 'Enable screening first' },
      settings: [
        { type: 'text', key: 'workspace', label: { en: 'Studio ID', zh: '工作室' }, default: 'test', hint: { en: 'Enter the studio ID', zh: '填写工作室编号' } },
        { type: 'secret', key: 'token', label: { en: 'Studio key', zh: '令牌' } },
        { type: 'select', key: 'tier', label: { en: 'Tier', zh: '等级' }, default: 'free',
          createBucket: 'create', hint: { en: 'Traffic fees apply', zh: '产生流量费用' },
          options: [{ value: 'free', label: { en: 'Free', zh: '免费' } }, { value: 'create', label: { en: 'Create', zh: '新建' } }] },
      ],
    }
    const configure = vi.fn().mockRejectedValueOnce({ code: 'HUA_MEDIA_REVIEW_PERMISSION_DENIED' })
      .mockRejectedValueOnce({ code: 'HUA_MEDIA_REVIEW_BUCKET_MISSING' })
      .mockResolvedValue({ adapters: [adapter], adapterId: 'studio', available: true, canRecheck: true, values: { workspace: 'test', tier: 'free' } })
    renderSection('generation', createActions({ listConnections: async () => [video], review: {
      language: () => 'en', settings: async () => ({ adapters: [adapter] }), configure,
    } }))
    await row(video.upstream)
    fireEvent.click(await screen.findByRole('button', { name: 'Asset review Not configured' }))
    expect(screen.queryByText(en.storageNote)).toBeNull()
    expect(screen.getByText('Enable screening first')).toBeTruthy()
    const more = screen.getByText(en.reviewMore)
    expect(more.closest('details')?.open).toBe(false)
    fireEvent.click(more)
    expect(screen.getByDisplayValue('test').closest('details')?.open).toBe(true)
    expect(screen.getByText('Enter the studio ID')).toBeTruthy()
    expect(screen.getByText('Traffic fees apply')).toBeTruthy()
    const token = screen.getByLabelText('Studio key') as HTMLInputElement
    expect(token.type).toBe('password')
    fireEvent.change(token, { target: { value: 'sample' } })
    fireEvent.click(screen.getByRole('button', { name: en.generationNav }))
    const service = screen.getByRole('button', { name: new RegExp(en.serviceReview) })
    expect(service.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(service)
    expect(screen.getByLabelText<HTMLInputElement>('Studio key').value).toBe('sample')
    fireEvent.click(screen.getByText(en.reviewSave))
    expect(await screen.findByText(en.reviewPermission)).toBeTruthy()
    expect(screen.queryByText(en.reviewCreateBucket)).toBeNull()
    fireEvent.click(more)
    fireEvent.click(screen.getByText(en.reviewSave))
    expect(await screen.findByText(en.reviewBucketMissing)).toBeTruthy()
    expect(configure).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByText(en.reviewCreateBucket))
    expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ createBucket: true }))
    expect(await screen.findByText(en.reviewAgain)).toBeTruthy()
    expect(token.value).toBe('')
    expect(configure).toHaveBeenCalledWith({ id: video.id, adapterId: 'studio', values: { workspace: 'test', tier: 'free', token: 'sample' } })
    fireEvent.click(screen.getByText(en.reviewAgain))
    await waitFor(() => { expect(configure).toHaveBeenLastCalledWith({ id: video.id, adapterId: 'studio' }) })
  })

  it('reloads a fieldless binding on key replacement, rename, permission loss and recovery without leaving settings', async () => {
    const video = { ...sampleConnections[1]!, kind: 'video' as const, format: 'volcengine-ark', vendor: 'volcengine' }
    const adapter: import('@hua/media-review/types').ReviewSettings['adapters'][number] = {
      id: 'studio', name: 'Studio', source: 'file', credential: 'connection', reviews: ['image'], supports: ['video/test/demo'],
      helpUrl: 'https://example.invalid/guide', limits: {}, settings: [],
    }
    const ready = { adapters: [adapter], adapterId: adapter.id, available: true, canRecheck: true }
    const changed = { ...ready, canRecheck: false, available: false }
    const settings = vi.fn().mockResolvedValueOnce(ready).mockResolvedValueOnce(changed).mockResolvedValueOnce(changed)
      .mockResolvedValueOnce({ ...ready, available: false, failure: 'permission_denied' }).mockResolvedValue(ready)
    const configure = vi.fn().mockResolvedValue(ready)
    const review = { settings, configure, language: () => 'en' as const }
    const list = (connection: typeof video, revision = 0) => <ConnectionList
      connections={[connection]} vendors={[]} vendorRevision={0} review={review} reviewRevision={revision}
      busyId={null} tests={{}} shares={new Map()} t={translateEn} onManage={vi.fn()} onDelete={vi.fn()}
      onTest={vi.fn()} onToggle={vi.fn()} />
    const view = render(list(video))
    fireEvent.click(await screen.findByRole('button', { name: /^Asset review For reference images/ }))
    expect(screen.getByText(en.reviewAgain)).toBeTruthy()
    // The replacement key can have the same last four characters.
    const replaced = { ...video }
    const renamed = { ...video, upstream: 'Other studio' }
    for (const connection of [replaced, renamed]) {
      view.rerender(list(connection))
      const summary = await screen.findByRole('button', { name: 'Asset review Not configured' })
      expect(within(summary).queryByRole('img')).toBeNull()
      if (summary.getAttribute('aria-expanded') === 'false') fireEvent.click(summary)
      fireEvent.click(screen.getByText(en.reviewSave))
      expect(await screen.findByText(en.reviewAgain)).toBeTruthy()
      expect(configure).toHaveBeenLastCalledWith({ id: video.id, adapterId: 'studio', values: {} })
    }
    view.rerender(list(renamed, 1))
    const failed = await screen.findByRole('button', { name: /^Asset review Unavailable. Check service/ })
    expect(within(failed).queryByRole('img')).toBeNull()
    view.rerender(list(renamed, 2))
    expect(await within(failed).findByRole('img', { name: en.reviewReady })).toBeTruthy()
  })

  it('opens on the saved connections, with provider, use, key tail, and an untested status', async () => {
    const connections = sampleConnections.map((item, index) => (index === 1
      ? { ...item, vendor: 'openai', channel: 'official' as const }
      : item))
    renderSection('generation', createActions({ listConnections: vi.fn(async () => connections) }))
    expect(screen.getByRole('status').textContent).toBe(en.loading)

    const card = await row('OpenAI Images')
    expect(card.textContent).toMatch(/OpenAI · Official · Image generation · ••••/u)
    expect(card.textContent).not.toContain('%')
    expect(within(card).getByRole('status').textContent).toBe(en.statusUntested)
    // Neither a base address, a format, a weight, nor a health label belongs to the row.
    expect(card.textContent).not.toContain('https://')
    expect(card.textContent).not.toContain('openai-images')
    expect(screen.getAllByRole('heading', { level: 3 }).map(item => item.textContent))
      .toEqual(['OpenAI Images'])
    expect(screen.queryByRole('heading', { name: en.sectionSourcesTitle })).toBeNull()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.queryByText(en.priceSectionTitle)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.generationNav }))
    expect(screen.getByRole('button', { name: new RegExp(en.sectionCatalogTitle, 'u') }).getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps a built-in unsupported result when the vendor has no plugin capability flag', async () => {
    const connection = sampleConnections[1]!
    const tests = createConnectionTests()
    await tests.run(connection.id, async () => ({ status: 'info', messageKey: 'testUnsupported' }))
    renderSection('generation', createActions(), { tests })
    const card = within(await row(connection.upstream))
    expect(card.getByRole('status').textContent).toBe(en.testUnsupported)
    expect(card.queryByRole('button', { name: en.actionTest })).toBeNull()
  })

  it.each(['official', 'relay'] as const)('tracks River test support across plugin changes for a saved %s connection', async channel => {
    const connection = { ...sampleConnections[1]!, channel, vendor: 'river', pluginVendor: true as const, models: ['river-image'] }
    const offer = {
      kind: connection.kind, families: 'River', models: [],
      format: channel === 'official' ? connection.format : 'river-images',
      relayFormat: channel === 'relay' ? connection.format : 'river-relay',
    }
    const river = { id: 'river', name: 'River', offers: [offer], canTest: true }
    const { billing, refresh } = vendorUpdates()
    const tests = createConnectionTests()
    const testConnection = vi.fn<ModelsSettingsActions['testConnection']>(async () => ({
      ok: false, outcome: 'unsupported', latencyMs: 0, message: '',
    }))
    let directory = [river]
    renderSection('generation', createActions({
      listConnections: vi.fn(async () => [connection]),
      listVendors: async () => directory,
      upsertConnection: async () => connection,
      testConnection,
    }), { billing, tests })
    const card = within(await row(connection.upstream))
    const button = () => card.queryByRole('button', { name: en.actionTest })
    fireEvent.click(card.getByRole('button', { name: en.actionTest }))
    await card.findByText(en.testUnsupported)
    expect(card.getAllByText(en.testUnsupported)).toHaveLength(1)
    expect(button()).toBeNull()
    await refresh()
    expect(button()).toBeTruthy()

    let finish!: (result: ConnectionTestResult) => void
    testConnection.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    fireEvent.click(card.getByRole('button', { name: en.actionTest }))
    await refresh()
    await act(async () => { finish({ ok: false, outcome: 'unsupported', latencyMs: 0, message: '' }) })
    expect(card.getByRole('status').textContent).toBe(en.statusUntested)
    expect(button()).toBeTruthy()

    fireEvent.click(card.getByRole('button', { name: en.actionManage }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect((await dialog.findByTestId('connection-test-result')).textContent).toBe(en.testUnsupported)
    fireEvent.click(dialog.getByRole('button', { name: en.dialogDone }))
    expect(testConnection).toHaveBeenCalledTimes(3)
    expect(card.getAllByText(en.testUnsupported)).toHaveLength(1)
    expect(button()).toBeNull()
    directory = []
    await refresh()
    expect(card.getByRole('status').textContent).toBe(en.statusPluginOff)
    expect(button()).toBeNull()
    expect(card.queryByRole('button', { name: en.actionManage })).toBeNull()
    for (const next of [
      [{ ...river, offers: [{ ...offer, kind: 'video' as const }] }],
      [{ ...river, offers: [{ ...offer, format: 'new', relayFormat: 'new-relay' }] }],
      [{ ...river, canTest: false }],
    ]) {
      directory = next
      await refresh()
      expect(card.getAllByText(en.testUnsupported)).toHaveLength(1)
      expect(button()).toBeNull()
      expect(card.getByRole('button', { name: en.actionManage })).toBeTruthy()
    }
    await act(async () => {
      await tests.run(connection.id, async () => ({ status: 'info', messageKey: 'testUnsupported' }))
    })
    directory = [river]
    await refresh()
    expect(card.getByRole('status').textContent).toBe(en.statusUntested)
    expect(button()).toBeTruthy()
  })

  it('loads only chat sources and prices for the assistant, independently of the generation catalog', async () => {
    const actions = createActions()
    renderSection('assistant', actions)
    await row('OpenAI Gateway')
    expect(screen.queryByRole('heading', { name: 'OpenAI Images', level: 3 })).toBeNull()
    expect(actions.listModels).not.toHaveBeenCalled()
    expect(actions.getCapabilitySource).toHaveBeenCalledExactlyOnceWith('llm')
    expect(screen.getByRole('button', { name: new RegExp(en.priceSectionTitle, 'u') }).getAttribute('aria-expanded')).toBe('false')
  })

  it.each([
    ['HUA_KEYCHAIN_RECOVERY_REQUIRED', en.errorCredentialRecovery],
    ['HUA_KEYCHAIN_WEB_DIRECTORY', en.errorWebDirectory],
    ['HUA_KEYCHAIN_DESKTOP_DIRECTORY', en.errorDesktopDirectory],
  ])('shows recovery guidance when the original credential store cannot be opened (%s)', async (code, message) => {
    renderSection('assistant', createActions({
      listConnections: vi.fn().mockRejectedValue({ code }),
    }))
    expect((await screen.findByRole('alert')).textContent).toContain(message)
  })

  it('renders error state on load failure and recovers on retry', async () => {
    const listModels = vi.fn()
      .mockRejectedValueOnce(new Error('host offline'))
      .mockResolvedValueOnce(sampleModels)
    renderSection('generation', createActions({ listModels }))
    expect((await screen.findByRole('alert')).textContent).toContain(en.loadError)

    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    await row('OpenAI Images')
    expect(listModels).toHaveBeenCalledTimes(2)
  })

  it('shows only the add button when nothing is connected', async () => {
    renderSection('generation', createActions({ listConnections: vi.fn(async () => []) }))
    await waitFor(() => { expect(screen.getByText(en.addService).closest('button')?.disabled).toBe(false) })
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual([en.addService])
    expect(screen.queryByText(en.sectionConnectionsSubtitle)).toBeNull()
  })

  it('opens the price list for a linked model even when nothing is connected, and counts missing prices', async () => {
    const priceFocus = createPriceFocus()
    priceFocus.request('openai/unlisted')
    Element.prototype.scrollIntoView = vi.fn()
    renderSection('assistant', createActions({
      listConnections: vi.fn(async () => []),
      getModelPrice: vi.fn<ModelsSettingsActions['getModelPrice']>(async (provider, model) =>
        ({ provider, model, modelKey: `${provider}/${model}` })),
    }), { priceFocus })

    await screen.findByRole('form', { name: `${en.priceFormLabel} unlisted` })
    const fold = screen.getByRole('button', { name: new RegExp(`^${en.priceSectionTitle}`, 'u') })
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => { expect(fold.textContent).toContain('1 without a price') })
    expect(priceFocus.getSnapshot()).toBeUndefined()
  })

  it.each([['en', translateEn], ['zh', translateZh]] as const)('localizes unpriced models and refreshes the open %s catalog', async (_, t) => {
    const { billing, refresh, listeners } = vendorUpdates()
    const actions = createActions({
      listModels: async () => billing.get().vendorRevision === 1 ? sampleModels : sampleModels.map(model => ({
        ...model, pricing: { ...model.pricing, currency: 'UNPRICED' },
      })),
    })
    const { unmount } = renderSection('generation', actions, {
      t, billing,
    })
    await screen.findByText('OpenAI Images')
    openFold(t('sectionCatalogTitle'))
    for (const model of sampleModels) {
      const item = await row(model.displayName)
      expect(item.textContent).toContain(t('priceSourceUnknown'))
      expect(item.textContent).not.toContain('UNPRICED')
    }
    await refresh()
    expect((await row('GPT Image 1')).textContent).toContain('USD')
    expect((await row('Seedance 1 Pro')).textContent).toContain('CNY')
    expect(actions.listVendors).toHaveBeenCalledTimes(2)
    unmount()
    expect(listeners.size).toBe(0)
  })

  it('keeps the connection of a removed plugin with its key and offers only deletion, even as the last one', async () => {
    const plugin = {
      ...sampleConnections[1]!, id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00009', upstream: 'River', vendor: 'river',
      pluginVendor: true as const, format: 'river-v1', channel: 'relay' as const, health: 'open' as const,
    }
    const removeConnection = vi.fn(async () => {})
    renderSection('generation', createActions({
      listConnections: vi.fn(async () => [plugin, cloudConnection('image')]), removeConnection,
    }), { t: translateZh })
    const card = await row('River')
    expect(card.textContent).toContain(zh.statusPluginOff)
    expect(card.textContent).toContain(zh.pluginOffHint)
    expect(card.textContent).toContain('9876')
    expect(card.textContent).not.toContain(zh.healthPaused)
    expect(card.textContent).not.toContain('%')
    for (const name of [zh.actionTest, zh.actionManage]) expect(within(card).queryByRole('button', { name })).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: zh.actionMore.replace('{name}', 'River') }))
    expect(screen.getAllByRole('menuitem')).toHaveLength(1)
    fireEvent.click(screen.getByRole('menuitem', { name: zh.actionDelete }))
    fireEvent.click(screen.getByRole('button', { name: zh.deleteDialogConfirm }))
    await waitFor(() => { expect(removeConnection).toHaveBeenCalledExactlyOnceWith(plugin.id) })
  })

  it('filters the model list by use and name once it is opened', async () => {
    renderSection('generation', createActions())
    await screen.findByText('OpenAI Images')
    openFold(en.sectionCatalogTitle)
    expect(screen.getByRole('heading', { name: 'GPT Image 1' })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: /^Video/u }))
    expect(screen.getByRole('heading', { name: 'Seedance 1 Pro' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'GPT Image 1' })).toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: /^All/u }))
    fireEvent.change(screen.getByRole('searchbox', { name: en.searchModelsPlaceholder }), { target: { value: 'nonexistent' } })
    expect(screen.getByText(en.catalogNoMatch)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: en.clearSearch }))
    expect(screen.getByRole('heading', { name: 'GPT Image 1' })).toBeTruthy()
  })

  async function openNew(actions: ModelsSettingsActions, vendor = 'OpenAI') {
    renderSection('generation', actions)
    await screen.findByText('OpenAI Images')
    fireEvent.click(screen.getByRole('button', { name: en.addService }))
    const dialog = within(screen.getByRole('dialog', { name: en.serviceOrigin }))
    expect(document.activeElement).toBe(dialog.getAllByRole('radio')[0])
    fireEvent.click(dialog.getByRole('radio', { name: new RegExp(`^${vendor}`, 'u') }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogContinue }))
    return dialog
  }
  const type = (field: HTMLElement, value: string) => { fireEvent.change(field, { target: { value } }) }

  it.each(['zh', 'en'] as const)('uses the declared service group, label and tone in %s even with duplicate names', async language => {
    const copy = language === 'zh' ? zh : en
    const label = { zh: '新服务', en: 'New service' }
    const actions = createActions({
      listConnections: async () => [],
      review: { language: () => language, settings: async () => ({ adapters: [] }), configure: vi.fn() },
      listVendors: async () => [
        { ...vendors[0]!, id: 'new', service: { group: 'official', label, tone: 'success' } },
        { ...vendors[1]!, name: label[language], service: { group: 'relay' } },
      ],
    })
    renderSection('generation', actions, { t: language === 'zh' ? translateZh : translateEn })
    fireEvent.click(await screen.findByRole('button', { name: copy.addService }))
    const official = within(screen.getByRole('radiogroup', { name: copy.channelOfficial }))
    const relays = within(screen.getByRole('radiogroup', { name: copy.serviceRelays }))
    const choice = official.getByRole('radio', { name: new RegExp(label[language]) })
    expect(choice.querySelector('[data-tone="success"]')).toBeTruthy()
    expect(relays.getByRole('radio', { name: new RegExp(label[language]) })).toBeTruthy()
    fireEvent.click(choice)
    fireEvent.click(screen.getByRole('button', { name: copy.dialogContinue }))
    expect(screen.getByRole('dialog', { name: label[language] })).toBeTruthy()
  })

  it.each(['zh', 'en'] as const)('renders plugin fields in %s and saves credentials separately', async language => {
    const name = language === 'zh' ? '团队' : 'Team'
    const client = language === 'zh' ? '客户密钥' : 'Client key'
    const token = language === 'zh' ? '令牌' : 'Token'
    const actions = createActions({
      review: { language: () => language, settings: async () => ({ adapters: [] }), configure: vi.fn() },
      listVendors: async () => [...vendors, { id: 'bridge', name: 'Bridge', offers: [{
        kind: 'image', families: 'GPT', format: 'bridge', relayFormat: 'bridge', baseUrl: 'https://bridge.test',
        models: [{ id: 'image/openai/gpt-image-1', name: 'GPT Image 1' }],
        settings: [
          { key: 'team', type: 'text', label: { zh: '团队', en: 'Team' } },
          { key: 'zone', type: 'select', label: { zh: '区域', en: 'Region' }, default: 'west',
            options: [{ value: 'west', label: { zh: '西区', en: 'West' } }] },
          { key: 'client', type: 'secret', label: { zh: '客户密钥', en: 'Client key' } },
          { key: 'token', type: 'secret', label: { zh: '令牌', en: 'Token' } },
        ],
      }] }],
    })
    const dialog = await openNew(actions, 'OpenAI')
    type(dialog.getByLabelText(en.fieldSecret), 'official-only')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogBack }))
    fireEvent.click(dialog.getByRole('radio', { name: /^Bridge/ }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogContinue }))
    expect(dialog.queryByLabelText(en.fieldSecret)).toBeNull()
    expect(dialog.getByText(language === 'zh' ? '西区' : 'West')).toBeTruthy()
    expect(dialog.getByLabelText<HTMLInputElement>(client).value).toBe('')
    expect(dialog.getByLabelText(token).getAttribute('type')).toBe('password')
    type(dialog.getByLabelText(client), 'private-key')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect(dialog.getByText(en.errorPluginSecrets)).toBeTruthy()
    expect(dialog.getByText(en.errorPluginSettings)).toBeTruthy()
    expect(actions.upsertConnection).not.toHaveBeenCalled()
    type(dialog.getByLabelText(token), 'private-token')
    type(dialog.getByLabelText(name), 'film')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenCalledWith(expect.objectContaining({
      settings: { team: 'film', zone: 'west' }, secrets: { client: 'private-key', token: 'private-token' },
    }))
  })

  it.each(['create', 'edit'])('isolates both plugin keys when changing addresses during %s', async mode => {
    const saved = { ...sampleConnections[1]!, vendor: 'river', pluginVendor: true as const, format: 'river',
      channel: 'relay' as const, baseUrl: 'https://••••' }
    const actions = createActions({
      listConnections: async () => [saved],
      listVendors: async () => [{ id: 'river', name: 'River', offers: [{
        kind: 'image', families: 'GPT', format: 'river', relayFormat: 'river',
        models: [{ id: 'image/openai/gpt-image-1', name: 'GPT Image 1' }],
        settings: [
          { key: 'client', type: 'secret', label: { zh: '客户密钥', en: 'Client key' } },
          { key: 'token', type: 'secret', label: { zh: '令牌', en: 'Token' } },
        ],
      }] }],
    })
    const edit = async () => {
      renderSection('generation', actions)
      fireEvent.click(within(await row(saved.upstream)).getByRole('button', { name: en.actionManage }))
      return within(screen.getByRole('dialog', { name: en.dialogEditTitle }))
    }
    const dialog = mode === 'edit' ? await edit() : await openNew(actions, 'River')
    const keys = () => ['Client key', 'Token'].map(label => dialog.getByLabelText<HTMLInputElement>(label).value)
    type(dialog.getByLabelText('Client key'), 'client-a')
    type(dialog.getByLabelText('Token'), 'token-a')
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://b.test/v1')
    expect(keys()).toEqual(['', ''])
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect(actions.upsertConnection).not.toHaveBeenCalled()
    type(dialog.getByLabelText('Client key'), 'client-b')
    type(dialog.getByLabelText('Token'), 'token-b')
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://b.test/v2')
    expect(keys()).toEqual(['client-b', 'token-b'])
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await waitFor(() => { expect(actions.upsertConnection).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      baseUrl: 'https://b.test/v2', secrets: { client: 'client-b', token: 'token-b' },
    })) })
  })

  it('limits the assistant draft to a documentation link without the key', () => {
    for (const url of ['http://docs.test', 'https://key@docs.test', 'https://docs.test/?token=x',
      'https://docs.test/#token', 'https://docs.test/secret%252dkey', 'https://docs.test/secret-key',
      'https://docs.test/path%xx', 'https://docs.test/ secret-key']) {
      expect(documentationLink(url, 'secret-key')).toBeUndefined()
    }
    expect(documentationLink(' https://docs.test/guide ', 'secret-key')).toBe('https://docs.test/guide')
  })

  it('does not save a duplicate service name or lose the draft after validation', async () => {
    const actions = createActions()
    const dialog = await openNew(actions)
    type(dialog.getByLabelText(en.fieldSecret), 'private')
    fireEvent.click(dialog.getByRole('button', { name: en.kitAdvanced }))
    type(dialog.getByLabelText(en.fieldName), ' OpenAI Images ')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect(dialog.getByText(en.serviceDuplicate)).toBeTruthy()
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldSecret).value).toBe('private')
    expect(actions.upsertConnection).not.toHaveBeenCalled()
  })

  it('ignores a stale match after changing origin, retries auth and adds both capabilities once', async () => {
    const pending = Promise.withResolvers<import('@hua/connections/types').RelayProbeResult>()
    const probeRelay = vi.fn<NonNullable<ModelsSettingsActions['probeRelay']>>()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ outcome: 'auth' })
      .mockResolvedValueOnce({ outcome: 'compatible', matches: [{
        vendor: 'volcengine', format: 'volcengine-ark', image: { status: 'available', models: [seedream] },
        video: { status: 'first_generation' }, review: 'available',
      }] })
    const actions = createActions({ probeRelay })
    const dialog = await openNew(actions, en.otherRelay)
    const key = dialog.getByLabelText<HTMLInputElement>(en.fieldSecret)
    const address = dialog.getByLabelText(en.fieldBaseUrl)
    const add = dialog.getByRole<HTMLButtonElement>('button', { name: en.serviceAdd })
    expect(add.disabled).toBe(true)
    type(address, 'https://first.test')
    type(key, 'private')
    await waitFor(() => { expect(probeRelay).toHaveBeenCalledOnce() })
    type(address, 'https://second.test')
    expect(key.value).toBe('')
    type(key, 'new-key')
    await dialog.findByText(en.testAuth)
    await act(async () => { pending.resolve({ outcome: 'mismatch' }) })
    expect(dialog.queryByLabelText(en.relayDocs)).toBeNull()
    expect(add.disabled).toBe(true)
    fireEvent.click(dialog.getByRole('button', { name: en.retry }))
    await dialog.findByText(en.relayFirst)
    expect(dialog.getByText(en.relaySameKey)).toBeTruthy()
    expect(dialog.getByRole('status').textContent).toContain('Seedream 5.5')
    expect(actions.upsertConnection).not.toHaveBeenCalled()
    fireEvent.click(add)
    await waitFor(() => { expect(actions.upsertConnection).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      upstream: 'second.test', baseUrl: 'https://second.test', secret: 'new-key', models: [seedream],
      companion: { kind: 'video', format: 'volcengine-ark', models: [] },
    })) })
  })

  it('adds an official connection with only the key, tests it once, and says that it works', async () => {
    const actions = createActions()
    const dialog = await openNew(actions, 'Volcengine')
    expect(dialog.queryByLabelText(en.fieldBaseUrl)).toBeNull()
    expect(dialog.getByRole('link', { name: en.getKey }).getAttribute('href')).toBe('https://console.volcengine.com/ark/apiKey')
    expect(document.activeElement).toBe(dialog.getByLabelText(en.fieldSecret))

    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect(dialog.getByText(en.errorSecretRequired)).toBeTruthy()
    expect(actions.upsertConnection).not.toHaveBeenCalled()

    type(dialog.getByLabelText(en.fieldSecret), 'sk-super-secret')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect((await dialog.findByTestId('connection-test-result')).textContent).toBe(en.testOk)
    expect(actions.upsertConnection).toHaveBeenCalledExactlyOnceWith({
      kind: 'image', source: 'byok', upstream: 'Volcengine', companion: { kind: 'video', format: 'volcengine-ark', models: [] }, format: 'volcengine-ark', vendor: 'volcengine',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: [], weight: 1, enabled: true, secret: 'sk-super-secret',
    })
    expect(actions.testConnection).toHaveBeenCalledExactlyOnceWith('018f2f4e-7a50-7cc0-8a12-0d8d4ef00099')
    expect(document.activeElement).toBe(dialog.getByRole('button', { name: en.dialogDone }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogDone }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(actions.listConnections).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).not.toContain('sk-super-secret')
  })

  async function editRelay(actions: ModelsSettingsActions) {
    const saved = { ...sampleConnections[1]!, id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00099', upstream: 'relay.example.test',
      channel: 'relay' as const, baseUrl: 'https://relay.test/v1' }
    renderSection('generation', { ...actions, listConnections: async () => [saved] })
    fireEvent.click(within(await row(saved.upstream)).getByRole('button', { name: en.actionManage }))
    return within(screen.getByRole('dialog', { name: en.dialogEditTitle }))
  }

  it('previews both OpenAI relay paths and shows the failed request without the key', async () => {
    const actions = createActions({ testConnection: async () => ({
      ok: false, outcome: 'endpoint', message: '', status: 404, path: '/custom/draw', latencyMs: 5,
    }) })
    const dialog = await editRelay(actions)
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://relay.test/v2')
    const toggle = dialog.getByRole('button', { name: en.endpointSettings })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    type(dialog.getByLabelText(en.imageGeneration), '/custom/draw')
    expect(dialog.getByText('https://relay.test/custom/draw')).toBeTruthy()
    expect(dialog.getByText('https://relay.test/v2/images/edits')).toBeTruthy()
    type(dialog.getByLabelText(en.imageEdit), '/custom/edit')
    type(dialog.getByLabelText(en.fieldSecret), 'sk-test-only')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    const result = await dialog.findByTestId('connection-test-result')
    expect(result.textContent).toContain('/custom/draw · HTTP 404')
    expect(result.textContent).not.toContain('sk-test-only')
    expect(actions.upsertConnection).toHaveBeenCalledWith(expect.objectContaining({
      endpoints: { imageGeneration: '/custom/draw', imageEdit: '/custom/edit' },
    }))
  })

  it('keeps the edited service and its saved key when editing the prefix after a failed test', async () => {
    const testConnection = vi.fn<ModelsSettingsActions['testConnection']>()
      .mockResolvedValueOnce({ ok: false, outcome: 'unreachable', latencyMs: 5, message: '' })
      .mockResolvedValueOnce({ ok: true, outcome: 'unverified', latencyMs: 5, message: '' })
    const actions = createActions({ testConnection })
    const dialog = await editRelay(actions)
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://relay.example.test/v1')
    type(dialog.getByLabelText(en.fieldSecret), 'sk-relay')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect((await dialog.findByTestId('connection-test-result')).textContent).toBe(en.testUnreachable)

    fireEvent.click(dialog.getByRole('button', { name: en.dialogReturn }))
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldBaseUrl).value).toBe('https://relay.example.test/v1')
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldSecret).value).toBe('')
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldSecret).placeholder).toBe('••••newk')
    expect(dialog.getByText(en.fieldSecretSavedHint)).toBeTruthy()
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://relay.example.test/v2')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect((await dialog.findByTestId('connection-test-result')).textContent).toBe(en.testUnverified)
    expect(actions.upsertConnection).toHaveBeenLastCalledWith(expect.objectContaining({
      id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00099', upstream: 'relay.example.test', baseUrl: 'https://relay.example.test/v2',
    }))
  })

  it('clears a previously saved key on cross-origin changes after a failed relay test', async () => {
    const actions = createActions({ testConnection: async () => ({ ok: false, outcome: 'auth', latencyMs: 5, message: '' }) })
    const dialog = await editRelay(actions)
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://relay.test/v2')
    type(dialog.getByLabelText(en.fieldSecret), 'sk-test-only')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    fireEvent.click(await dialog.findByRole('button', { name: en.dialogReturn }))
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://other.test/v2')
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldSecret).value).toBe('')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect(actions.upsertConnection).toHaveBeenCalledOnce()
    expect(dialog.getByText(en.errorSecretForNewAddress)).toBeTruthy()
    expect(dialog.queryByText(en.fieldSecretSavedHint)).toBeNull()
    type(dialog.getByLabelText(en.fieldSecret), 'next-key')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenLastCalledWith(expect.objectContaining({
      id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00099', baseUrl: 'https://other.test/v2', secret: 'next-key',
    }))
  })

  it.each([
    ['openai', 'openai-images', 'image'],
    ['volcengine', 'volcengine-ark', 'image'],
    ['volcengine', 'volcengine-ark', 'video'],
    ['google', 'google-genai', 'image'],
    ['google', 'google-genai', 'video'],
  ] as const)('uses the last saved origin and prefix after failed tests for %s %s %s', async (vendor, format, kind) => {
    const baseUrl = 'https://a.test/first'
    const model = kind + '/' + vendor + '/example'
    const saved = {
      ...sampleConnections[1]!, vendor, format, kind, baseUrl, channel: 'relay' as const, models: [model],
      modelAliases: { [model]: 'team/model' },
    }
    const actions = createActions({
      listVendors: async () => [...vendors, { id: 'google', name: 'Google AI Studio', offers: [{
        kind, format: 'google-genai', relayFormat: 'google-genai', families: 'Image · Video',
        models: [{ id: model, name: model }], endpoints: kind === 'video' ? videoOperations : imageOperations,
      }] }],
      listConnections: async () => [saved],
      testConnection: async () => ({ ok: false, outcome: 'auth', latencyMs: 5, message: '' }),
    })
    renderSection('generation', actions)
    fireEvent.click(within(await row(saved.upstream)).getByRole('button', { name: en.actionManage }))
    const dialog = within(screen.getByRole('dialog', { name: en.dialogEditTitle }))
    const address = () => dialog.getByLabelText(en.fieldBaseUrl)
    const key = () => dialog.getByLabelText<HTMLInputElement>(en.fieldSecret)
    const save = () => fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    const retry = async () => {
      save()
      fireEvent.click(await dialog.findByRole('button', { name: en.dialogReturn }))
    }

    if (vendor === 'google') {
      fireEvent.click(dialog.getByRole('button', { name: en.endpointSettings }))
      const suffix = kind === 'image' ? '/models/team%2Fmodel:generateContent' : '/v1beta/models/team%2Fmodel:predictLongRunning'
      expect(dialog.getByText(baseUrl + suffix)).toBeTruthy()
      const path = dialog.getByLabelText(kind === 'image' ? en.imageGeneration : en.videoCreate)
      type(path, '/custom/{model}')
      expect(dialog.getByText('https://a.test/custom/team/model')).toBeTruthy()
      type(path, '')
    }

    type(key(), 'replacement-for-a')
    type(address(), 'https://b.test/next')
    expect(key().value).toBe('')
    type(key(), 'key-b')
    await retry()
    expect(key().placeholder).toBe('••••newk')
    type(address(), baseUrl)
    expect(key().value).toBe('')
    save()
    expect(dialog.getByText(en.errorSecretForNewAddress)).toBeTruthy()
    expect(actions.upsertConnection).toHaveBeenCalledOnce()
    type(key(), 'key-a')
    await retry()
    expect(actions.upsertConnection).toHaveBeenLastCalledWith(expect.objectContaining({ id: saved.id, baseUrl, secret: 'key-a' }))

    for (const prefix of ['https://a.test/second', baseUrl]) {
      type(address(), prefix)
      await retry()
      expect(actions.upsertConnection).toHaveBeenLastCalledWith(expect.objectContaining({ id: saved.id, baseUrl: prefix }))
      expect(vi.mocked(actions.upsertConnection).mock.lastCall?.[0]).not.toHaveProperty('secret')
    }
  })

  it('reveals a custom name error even after advanced settings have been closed', async () => {
    const dialog = await openNew(createActions(), 'Volcengine')
    const toggle = dialog.getByRole('button', { name: en.kitAdvanced })
    fireEvent.click(toggle)
    const name = dialog.getByLabelText(en.fieldName)
    type(name, 'x'.repeat(201))
    fireEvent.click(toggle)
    expect(toggle.textContent).toContain(en.kitCustomized)
    type(dialog.getByLabelText(en.fieldSecret), 'sk-1')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    await waitFor(() => { expect(document.activeElement).toBe(name) })
  })

  it('limits models with the searchable picker and marks the collapsed advanced settings', async () => {
    const actions = createActions()
    const dialog = await openNew(actions, 'Volcengine')
    const advanced = dialog.getByRole('button', { name: en.kitAdvanced })
    expect(advanced.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(advanced)
    expect(dialog.queryByLabelText(en.fieldWeight)).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: new RegExp(`^${en.fieldModels}`, 'u') }))
    type(screen.getByRole('searchbox', { name: en.modelsSearch }), '5.5')
    expect(screen.getAllByRole('menuitem')).toHaveLength(1)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Seedream 5.5' }))
    fireEvent.keyDown(screen.getByRole('searchbox', { name: en.modelsSearch }), { key: 'Escape' })
    expect(screen.queryByRole('menuitem')).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
    // Only the allowed model can be renamed.
    expect(dialog.queryByLabelText('Seedream 5.0 Pro', { selector: 'input' })).toBeNull()
    type(dialog.getByLabelText('Seedream 5.5', { selector: 'input' }), 'my-seedream')
    fireEvent.click(advanced)
    expect(advanced.textContent).toContain(en.kitCustomized)

    type(dialog.getByLabelText(en.fieldSecret), 'sk-1')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenCalledWith(expect.objectContaining({
      models: [seedream], modelAliases: { [seedream]: 'my-seedream' },
    }))
  })

  it('adds an official chat model without replacing the catalog or automatically making a paid request', async () => {
    const actions = createActions()
    renderSection('assistant', actions)
    await row('OpenAI Gateway')
    fireEvent.click(screen.getByRole('button', { name: en.addConnection }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('radio', { name: /^OpenAI\s*GPT/u }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogContinue }))
    type(dialog.getByLabelText(en.fieldSecret), 'local')
    expect(dialog.getByRole('checkbox', { name: en.allCatalog, checked: true })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.addChatModel }))
    const id = dialog.getByLabelText(en.modelIdLabel)
    const confirm = dialog.getByRole('button', { name: en.confirmModel })
    for (const invalid of ['', '  ', '../hello', 'invalid name']) {
      type(id, invalid)
      fireEvent.click(confirm)
      expect(dialog.getByText(en.invalidModel)).toBeTruthy()
    }
    type(id, ' gpt-4o ')
    fireEvent.click(confirm)
    expect(dialog.getByText(en.duplicateModel)).toBeTruthy()
    type(id, ' studio/chat-v1 ')
    type(dialog.getByLabelText(en.displayLabel), 'Studio')
    fireEvent.click(confirm)
    expect(dialog.getByRole('checkbox', { name: /^Studio/u, checked: true })).toBeTruthy()
    expect(dialog.getByRole('checkbox', { name: /^GPT-4o/u, checked: true })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenCalledWith(expect.objectContaining({
      vendor: 'openai', includeCatalog: true, models: ['studio/chat-v1'], chatModelNames: { 'studio/chat-v1': 'Studio' },
    }))
    expect(actions.probeChat).not.toHaveBeenCalled()
  })

  it('updates relay defaults only on success and preserves manual choices across refreshes', async () => {
    const saved = { ...sampleConnections[0]!, vendor: 'openai', models: ['custom'], includeCatalog: true }
    let ids = ['local', 'gpt-4o']
    const actions = createActions({
      listConnections: async () => [saved],
      probeChat: async () => ids.length ? { outcome: 'ok', models: ids } : { outcome: 'unsupported' },
    })
    renderSection('assistant', actions)
    fireEvent.click(within(await row(saved.upstream)).getByRole('button', { name: en.actionManage }))
    const dialog = within(screen.getByRole('dialog'))
    const fetchModels = dialog.getByRole('button', { name: en.listChatModels })
    fireEvent.click(fetchModels)
    fireEvent.click(await dialog.findByRole('checkbox', { name: 'local', checked: true }))
    expect(dialog.getByRole('checkbox', { name: en.allCatalog, checked: false })).toBeTruthy()
    fireEvent.click(dialog.getByRole('checkbox', { name: /^GPT-4.1/u, checked: false }))
    ids = ['local', 'updated']
    fireEvent.click(fetchModels)
    await dialog.findByRole('checkbox', { name: 'updated', checked: true })
    ids = []
    fireEvent.click(fetchModels)
    await dialog.findByText(en.listUnsupported)
    expect(dialog.getByRole('checkbox', { name: 'local', checked: false })).toBeTruthy()
    expect(dialog.getByRole('checkbox', { name: /^GPT-4o/u, checked: false })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenCalledWith(expect.objectContaining({
      models: ['updated', 'custom', 'gpt-4.1-mini'],
    }))
  })

  async function openChatRelay(actions: ModelsSettingsActions) {
    renderSection('assistant', actions)
    await row('OpenAI Gateway')
    fireEvent.click(screen.getByRole('button', { name: en.addConnection }))
    const dialog = within(screen.getByRole('dialog'))
    const click = (name: string) => { fireEvent.click(dialog.getByRole('button', { name })) }
    fireEvent.click(dialog.getByRole('radio', { name: /^OpenAI\s*GPT/u }))
    click(en.dialogContinue)
    fireEvent.click(dialog.getByRole('radio', { name: /^Relay/u }))
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://relay.example.test/v1')
    type(dialog.getByLabelText(en.fieldSecret), 'sk-relay')
    return { dialog, click }
  }

  it('never probes a different chat service with the previous draft key', async () => {
    const probeChat = vi.fn<ModelsSettingsActions['probeChat']>()
    const { dialog, click } = await openChatRelay(createActions({ probeChat }))
    fireEvent.click(dialog.getByRole('radio', { name: /^Official/ }))
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldSecret).value).toBe('')
    fireEvent.click(dialog.getByRole('radio', { name: /^Relay/ }))
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldSecret).value).toBe('sk-relay')
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://elsewhere.test/v1')
    click(en.listChatModels)
    expect(probeChat).not.toHaveBeenCalled()
    expect(dialog.getByText(en.errorSecretRequired)).toBeTruthy()
  })

  it.each(['failed connection test', 'previous step'])('refreshes relay defaults but keeps manual choices after returning from the %s', async path => {
    const probeChat = vi.fn<ModelsSettingsActions['probeChat']>()
      .mockResolvedValueOnce({ outcome: 'ok', models: ['old-relay-model', 'excluded'] })
      .mockResolvedValueOnce({ outcome: 'ok', models: ['new-relay-model', 'excluded'] })
    const actions = createActions({
      probeChat,
      testConnection: async () => ({ ok: false, outcome: 'unreachable', latencyMs: 5, message: '' }),
    })
    const { dialog, click } = await openChatRelay(actions)
    click(en.listChatModels)
    await dialog.findByRole('checkbox', { name: 'old-relay-model', checked: true })
    fireEvent.click(dialog.getByRole('checkbox', { name: 'excluded', checked: true }))
    fireEvent.click(dialog.getByRole('checkbox', { name: /^GPT-4o/u, checked: false }))
    click(en.addChatModel)
    type(dialog.getByLabelText(en.modelIdLabel), 'manual-chat')
    click(en.confirmModel)

    if (path === 'failed connection test') {
      click(en.dialogSave)
      expect((await dialog.findByTestId('connection-test-result')).textContent).toBe(en.testUnreachable)
      click(en.dialogReturn)
      expect(dialog.getByText(en.fieldSecretSavedHint)).toBeTruthy()
      expect(dialog.getByLabelText<HTMLInputElement>(en.fieldSecret).value).toBe('')
    } else {
      click(en.dialogBack)
      click(en.dialogContinue)
    }
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://other.example.test/v1')
    type(dialog.getByLabelText(en.fieldSecret), 'other-key')
    click(en.listChatModels)
    await dialog.findByRole('checkbox', { name: 'new-relay-model', checked: true })
    expect(dialog.queryByRole('checkbox', { name: 'old-relay-model', checked: true })).toBeNull()
    expect(dialog.getByRole('checkbox', { name: 'excluded', checked: false })).toBeTruthy()
    click(en.dialogSave)
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenLastCalledWith(expect.objectContaining({
      models: ['new-relay-model', 'gpt-4o', 'manual-chat'],
    }))
    expect(probeChat).toHaveBeenCalledTimes(2)
  })

  it('clears manual choices when switching to another vendor in the same dialog', async () => {
    const { dialog, click } = await openChatRelay(createActions({
      probeChat: async () => ({ outcome: 'ok', models: ['gpt-4o'] }),
    }))
    fireEvent.click(dialog.getByRole('checkbox', { name: /^GPT-4o/u, checked: true }))
    click(en.dialogBack)
    fireEvent.click(dialog.getByRole('radio', { name: /^OpenAI compatible/u }))
    click(en.dialogContinue)
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://other.example.test/v1')
    type(dialog.getByLabelText(en.fieldSecret), 'other')
    click(en.listChatModels)
    await dialog.findByRole('checkbox', { name: 'gpt-4o', checked: true })
  })

  it('preserves a fixed official selection when a listing is fetched and a second model is enabled', async () => {
    const saved = { ...sampleConnections[0]!, vendor: 'openai', channel: 'official' as const, models: ['gpt-4o'] }
    const actions = createActions({
      listConnections: async () => [saved],
      probeChat: async () => ({ outcome: 'ok', models: ['gpt-4o', 'local'] }),
    })
    renderSection('assistant', actions)
    fireEvent.click(within(await row(saved.upstream)).getByRole('button', { name: en.actionManage }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('button', { name: en.listChatModels }))
    fireEvent.click(await dialog.findByRole('checkbox', { name: 'local', checked: false }))
    expect(dialog.getByRole('checkbox', { name: /^GPT-4.1/u, checked: false })).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenCalledWith(expect.objectContaining({ models: ['gpt-4o', 'local'] }))
    expect(actions.upsertConnection).not.toHaveBeenCalledWith(expect.objectContaining({ includeCatalog: true }))
  })

  it('accepts typed model names for a chat service whose models are unknown', async () => {
    const actions = createActions()
    renderSection('assistant', actions)
    await row('OpenAI Gateway')
    fireEvent.click(screen.getByRole('button', { name: en.addConnection }))
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.queryByRole('radio', { name: /^Images/u })).toBeNull()
    fireEvent.click(dialog.getByRole('radio', { name: /^OpenAI compatible/u }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogContinue }))
    expect(document.activeElement).toBe(dialog.getByLabelText(en.fieldBaseUrl))
    type(dialog.getByLabelText(en.fieldBaseUrl), 'http://127.0.0.1:11434/v1')
    type(dialog.getByLabelText(en.fieldSecret), 'local')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect(dialog.getByText(en.errorModelsRequired)).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.addChatModel }))
    type(dialog.getByLabelText(en.modelIdLabel), 'qwen3:8b')
    const vision = dialog.getByRole('checkbox', { name: en.fieldVision })
    fireEvent.click(vision)
    fireEvent.click(dialog.getByRole('button', { name: en.confirmModel }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenCalledWith(expect.objectContaining({ vendor: 'compatible', models: ['qwen3:8b'], visionModels: ['qwen3:8b'] }))
  })

  it('goes back through the steps and asks before discarding a typed key', async () => {
    const dialog = await openNew(createActions(), 'Volcengine')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogBack }))
    expect(dialog.getByRole('radio', { name: /^Volcengine/u }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogContinue }))
    type(dialog.getByLabelText(en.fieldSecret), 'sk-1')
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    expect(dialog.getByText(en.kitDiscardQuestion)).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: en.kitDiscardConfirm }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('offers to switch a use that still takes its models from the cloud', async () => {
    const actions = createActions({ getCapabilitySource: vi.fn(async () => 'cloud' as const) })
    const dialog = await openNew(actions)
    type(dialog.getByLabelText(en.fieldSecret), 'sk-1')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    fireEvent.click(await dialog.findByRole('button', { name: en.dialogUseOwn }))
    await waitFor(() => { expect(dialog.queryByRole('button', { name: en.dialogUseOwn })).toBeNull() })
    expect(actions.setCapabilitySource).toHaveBeenCalledExactlyOnceWith('image', 'byok')
  })

  it('asks the person to allow keychain access during a slow key save and explains a denied keychain', async () => {
    let finish: (error: Error) => void = () => {}
    const upsertConnection = vi.fn<ModelsSettingsActions['upsertConnection']>(() => new Promise((_resolve, reject) => { finish = reject }))
    const dialog = await openNew(createActions({ upsertConnection }))
    const protection = dialog.getByRole('link', { name: en.credentialProtection })
    expect(protection.getAttribute('href')).toBe('/auth')
    expect(protection.getAttribute('target')).toBe('_blank')
    type(dialog.getByLabelText(en.fieldSecret), 'sk-keychain')
    vi.useFakeTimers()
    try {
      fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
      expect(dialog.queryByText(en.formKeychainPending)).toBeNull()
      act(() => { vi.advanceTimersByTime(600) })
      expect(dialog.getByRole('status').textContent).toBe(en.formKeychainPending)
      await act(async () => { finish(Object.assign(new Error('System secure storage is unavailable.'), { code: 'HUA_KEYCHAIN_STORAGE_UNAVAILABLE' })) })
    } finally {
      vi.useRealTimers()
    }
    expect(dialog.getByRole('alert').textContent).toBe(en.errorSubmitKeychainUnavailable)
    expect(dialog.queryByText(en.formKeychainPending)).toBeNull()
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldSecret).value).toBe('sk-keychain')
  })

  it('keeps a failed test visible on the row, also after the page is reopened, until the connection changes', async () => {
    let resolveFirst!: (value: ConnectionTestResult) => void
    const testConnection = vi.fn<ModelsSettingsActions['testConnection']>()
      .mockImplementationOnce(() => new Promise<ConnectionTestResult>(resolve => { resolveFirst = resolve }))
      .mockResolvedValueOnce({ ok: false, outcome: 'auth', latencyMs: 245, status: 401, message: 'HTTP 401' })
      .mockRejectedValueOnce(new Error(''))
      .mockResolvedValueOnce({ ok: false, outcome: 'skipped', latencyMs: 0, message: '' })
    const actions = createActions({ testConnection })
    const tests = createConnectionTests()
    const first = renderSection('assistant', actions, { tests })
    const gateway = await row('OpenAI Gateway')

    fireEvent.click(within(gateway).getByRole('button', { name: en.actionTest }))
    expect(within(gateway).getByRole('button', { name: en.actionTest }).hasAttribute('disabled')).toBe(true)
    expect(within(gateway).getByRole('status').textContent).toBe(en.actionTesting)
    expect(testConnection).toHaveBeenCalledWith(sampleConnections[0]!.id)
    await act(async () => { resolveFirst({ ok: true, outcome: 'ok', latencyMs: 128, status: 200, message: '' }) })
    expect(within(gateway).getByRole('status').textContent).toBe(en.statusVerified)

    fireEvent.click(within(gateway).getByRole('button', { name: en.actionTest }))
    await waitFor(() => { expect(within(gateway).getByRole('alert').textContent).toBe(en.testAuth) })
    expect(within(gateway).getByRole('status').textContent).toBe(en.statusTestFailed)

    first.unmount()
    renderSection('assistant', actions, { tests })
    const reopened = await row('OpenAI Gateway')
    expect(within(reopened).getByRole('status').textContent).toBe(en.statusTestFailed)

    fireEvent.click(within(reopened).getByRole('button', { name: en.actionTest }))
    await waitFor(() => { expect(within(reopened).getByRole('alert').textContent).toBe(en.errorTestGeneric) })
    fireEvent.click(within(reopened).getByRole('button', { name: en.actionTest }))
    await waitFor(() => { expect(within(reopened).getByRole('status').textContent).toBe(en.statusUnchecked) })
    expect(within(reopened).getByText(en.testSkipped)).toBeTruthy()

    chooseFromMenu(reopened, 'OpenAI Gateway', en.actionDisable)
    await waitFor(() => { expect(screen.queryByRole('heading', { name: 'OpenAI Gateway' })).toBeNull() })
  })

  it('disables a connection from its menu into a folded group and enables it again, without address or key', async () => {
    const upsertConnection = vi.fn<ModelsSettingsActions['upsertConnection']>(async input => ({
      ...sampleConnections[1]!, enabled: input.enabled,
    }))
    renderSection('generation', createActions({ upsertConnection }))
    chooseFromMenu(await row('OpenAI Images'), 'OpenAI Images', en.actionDisable)
    const group = await screen.findByRole('button', { name: `${en.connectionsDisabled} · 1` })
    expect(upsertConnection).toHaveBeenCalledExactlyOnceWith({
      id: sampleConnections[1]!.id, kind: 'image', source: 'byok', upstream: 'OpenAI Images', format: 'openai-images', vendor: 'openai',
      models: [], weight: 1, enabled: false,
    })
    expect(screen.queryByRole('heading', { name: 'OpenAI Images', level: 3 })).toBeNull()

    fireEvent.click(group)
    const card = await row('OpenAI Images')
    expect(within(card).queryByRole('button', { name: en.actionTest })).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: en.actionEnable }))
    await waitFor(() => { expect(screen.queryByRole('button', { name: `${en.connectionsDisabled} · 1` })).toBeNull() })
    expect(upsertConnection).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true }))
  })

  it.each(['image', 'video'] as const)('refreshes both rows before toggling the sibling of an edited %s connection', async kind => {
    const tests = createConnectionTests()
    const common = { ...sampleConnections[1]!, vendor: 'volcengine', format: 'volcengine-ark', serviceId: 'shared', upstream: 'Studio' }
    const other = kind === 'image' ? 'video' : 'image'
    const sibling = { ...common, kind: other, id: 'sibling' } as const
    let rows: readonly ConnectionSettingsView[] = [{ ...common, kind }, sibling, { ...common, id: 'separate', serviceId: 'separate' }]
    for (const id of [sibling.id, 'separate']) await tests.run(id, async () => ({ status: 'error', messageKey: 'errorTestGeneric' }))
    const upsertConnection = vi.fn<ModelsSettingsActions['upsertConnection']>(async input => {
      rows = rows.map(row => row.serviceId !== common.serviceId ? row : {
        ...row, upstream: input.upstream, maskedSecret: '••••4321', enabled: row.id === input.id ? input.enabled : row.enabled,
      })
      return rows.find(row => row.id === input.id)!
    })
    renderSection('generation', createActions({ listConnections: async () => rows, upsertConnection }), { tests })
    const services = await screen.findAllByRole('button', { name: /^Studio/ })
    expect(services).toHaveLength(2)
    fireEvent.click(services[0]!)
    fireEvent.click(screen.getByRole('button', { name: en.kitAdvanced }))
    const cards = await screen.findAllByRole('heading', { name: 'Studio' })
    const card = cards.find(item => item.closest('li')?.textContent?.includes(kind === 'image' ? 'Image generation' : 'Video generation'))!
    fireEvent.click(within(card.closest('li')!).getByRole('button', { name: en.actionManage }))
    const dialog = within(screen.getByRole('dialog', { name: en.dialogEditTitle }))
    type(dialog.getByLabelText(en.fieldSecret), 'new-secret')
    fireEvent.click(dialog.getByRole('button', { name: new RegExp(en.kitAdvanced, 'u') }))
    type(dialog.getByLabelText(en.fieldName), 'Renamed')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    fireEvent.click(await dialog.findByRole('button', { name: en.dialogDone }))
    const renamed = await screen.findAllByRole('heading', { name: 'Renamed', level: 3 })
    expect(renamed).toHaveLength(2)
    expect(tests.getSnapshot()[sibling.id]).toBeUndefined()
    expect(tests.getSnapshot().separate?.status).toBe('error')
    const peer = renamed.map(item => item.closest('li')!).find(item => within(item).getByRole('status').textContent === en.statusUntested)!
    expect(peer.textContent).toContain('4321')
    chooseFromMenu(peer, 'Renamed', en.actionDisable)
    await screen.findByRole('button', { name: `${en.connectionsDisabled} · 1` })
    expect(upsertConnection).toHaveBeenLastCalledWith(expect.objectContaining({ id: sibling.id, upstream: 'Renamed', enabled: false }))
  })

  it('reports a failed enable change', async () => {
    renderSection('generation', createActions({ upsertConnection: vi.fn(async () => { throw new Error('write failed') }) }))
    chooseFromMenu(await row('OpenAI Images'), 'OpenAI Images', en.actionDisable)
    expect((await screen.findByRole('alert')).textContent).toBe(en.errorToggleGeneric)
  })

  it('deletes a connection after confirming, and keeps it when the Host refuses', async () => {
    const removeConnection = vi.fn<ModelsSettingsActions['removeConnection']>()
      .mockRejectedValueOnce(new Error('keychain'))
      .mockResolvedValue(undefined)
    renderSection('assistant', createActions({ removeConnection }))
    chooseFromMenu(await row('OpenAI Gateway'), 'OpenAI Gateway', en.actionDelete)

    const dialog = within(screen.getByRole('dialog', { name: en.deleteDialogTitle.replace('{name}', 'OpenAI Gateway') }))
    expect(document.activeElement).toBe(dialog.getByRole('button', { name: en.kitCancel }))
    fireEvent.click(dialog.getByRole('button', { name: en.deleteDialogConfirm }))
    expect((await dialog.findByRole('alert')).textContent).toBe(en.errorDeleteGeneric)

    fireEvent.click(dialog.getByRole('button', { name: en.deleteDialogConfirm }))
    await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    expect(removeConnection).toHaveBeenLastCalledWith(sampleConnections[0]!.id)
    expect(screen.queryByRole('heading', { name: 'OpenAI Gateway' })).toBeNull()
  })

  it('refuses to delete the only connection of a use that can switch to the platform AI first', async () => {
    renderSection('assistant', createActions({ listConnections: vi.fn(async () => [...sampleConnections, cloudConnection('llm')]) }))
    chooseFromMenu(await row('OpenAI Gateway'), 'OpenAI Gateway', en.actionDelete)
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText(en.deleteDialogLastInUse)).toBeTruthy()
    expect(dialog.getByRole('button', { name: en.deleteDialogConfirm }).hasAttribute('disabled')).toBe(true)
  })

  it('only offers image input for custom chat models and clears the last mark on save', async () => {
    const saved = { ...sampleConnections[0]!, vendor: 'openai', models: ['gpt-4o', 'local-vl'], visionModels: ['local-vl'] }
    const actions = createActions({
      listConnections: async () => [saved],
      customChatModels: async () => ['local-vl'],
    })
    renderSection('assistant', actions)
    fireEvent.click(within(await row(saved.upstream)).getByRole('button', { name: en.actionManage }))
    const dialog = within(screen.getByRole('dialog'))
    const group = within(await dialog.findByRole('group', { name: en.fieldVision }))
    expect(group.queryByRole('checkbox', { name: 'gpt-4o' })).toBeNull()
    fireEvent.click(group.getByRole('checkbox', { name: 'local-vl', checked: true }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenCalledOnce()
    expect(actions.upsertConnection).not.toHaveBeenCalledWith(expect.objectContaining({ visionModels: ['local-vl'] }))
  })

  it('marks a saved official connection only while its name differs from the saved name', async () => {
    renderSection('generation', createActions())
    fireEvent.click(within(await row('OpenAI Images')).getByRole('button', { name: en.actionManage }))
    const dialog = within(screen.getByRole('dialog', { name: en.dialogEditTitle }))
    const toggle = dialog.getByRole('button', { name: new RegExp(en.kitAdvanced, 'u') })
    expect(toggle.textContent).not.toContain(en.kitCustomized)
    fireEvent.click(toggle)
    type(dialog.getByLabelText(en.fieldName), 'My images')
    fireEvent.click(toggle)
    expect(toggle.textContent).toContain(en.kitCustomized)
    fireEvent.click(toggle)
    type(dialog.getByLabelText(en.fieldName), '')
    fireEvent.click(toggle)
    expect(toggle.textContent).not.toContain(en.kitCustomized)
  })

  it('opens a saved connection at its details, renames it without the key, and needs the key for a new address', async () => {
    const actions = createActions()
    renderSection('assistant', actions)
    fireEvent.click(within(await row('OpenAI Gateway')).getByRole('button', { name: en.actionManage }))
    const dialog = within(screen.getByRole('dialog', { name: en.dialogEditTitle }))
    expect(dialog.queryByRole('button', { name: en.dialogContinue })).toBeNull()
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldSecret).placeholder).toBe('••••abcd')

    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://new.example.test/v1')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect(dialog.getByText(en.errorSecretForNewAddress)).toBeTruthy()
    expect(actions.upsertConnection).not.toHaveBeenCalled()

    type(dialog.getByLabelText(en.fieldBaseUrl), '')
    expect(dialog.queryByText(en.errorSecretForNewAddress)).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: new RegExp(en.kitAdvanced, 'u') }))
    type(dialog.getByLabelText(en.fieldName), 'OpenAI Primary')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenCalledExactlyOnceWith({
      id: sampleConnections[0]!.id, kind: 'llm', source: 'byok', upstream: 'OpenAI Primary', format: 'openai-compatible',
      models: ['gpt-4o', 'gpt-4.1-mini'], weight: 2, enabled: true,
    })
  })

  it('shows the balance and omits unavailable audio without changing the saved source', async () => {
    const view = { sources: {}, failed: false, cloud: { summary: 'Pro · 0 credits available', blocked: undefined, revision: 1 } }
    const billing = { DraftNotice: () => null, get: () => view, subscribe: () => () => {}, openModels: vi.fn(), openAccount: vi.fn() }
    const actions = createActions({ listConnections: vi.fn(async () => [
      ...sampleConnections, cloudConnection('image'), { ...cloudConnection('video'), models: [] },
    ]) })
    renderSection('generation', actions, { billing })
    fireEvent.click(await screen.findByText(en.serviceCloud))
    expect(await screen.findByText(/Pro · 0 credits available/u)).toBeTruthy()
    const video = screen.getByRole('group', { name: en.purposeVideo })
    expect(within(video).getByRole('button', { name: en.sourceCloud }).hasAttribute('disabled')).toBe(true)
    expect(screen.queryByRole('group', { name: en.useAudio })).toBeNull()
    expect(screen.queryByRole('group', { name: en.useLlm })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: en.accountSettings }))
    expect(billing.openAccount).toHaveBeenCalledOnce()
    expect(actions.setCapabilitySource).not.toHaveBeenCalled()
  })

  it('updates cloud availability in the open settings page without switching the saved source', async () => {
    const channel = createHealthChannel()
    const connection = cloudConnection('image')
    const view = { sources: {}, failed: false, cloud: { summary: 'Pro', blocked: undefined, revision: 1 } }
    const billing = { DraftNotice: () => null, get: () => view, subscribe: () => () => {}, openModels: vi.fn(), openAccount: vi.fn() }
    const actions = createActions({ followHealth: channel.followHealth, listConnections: async () => [connection] })
    renderSection('generation', actions, { billing })
    fireEvent.click(await screen.findByText(en.serviceCloud))
    const image = await screen.findByRole('group', { name: en.purposeImage })
    const button = within(image).getByRole('button', { name: en.sourceCloud })
    const update = (cloudModels: readonly string[]) => {
      channel.emit({ connectionId: connection.id, state: 'healthy', cloudModels })
    }
    expect(button.hasAttribute('disabled')).toBe(false)
    await act(async () => { update([]) })
    expect(button.hasAttribute('disabled')).toBe(true)
    expect(button.title).toBe(en.cloudCatalogUnavailable)
    await act(async () => { update(connection.models) })
    expect(button.hasAttribute('disabled')).toBe(false)
    expect(actions.setCapabilitySource).not.toHaveBeenCalled()
  })

  it('offers the platform AI only where it exists, and keeps the choice when saving it fails', async () => {
    const setCapabilitySource = vi.fn<ModelsSettingsActions['setCapabilitySource']>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('host write failed'))
    renderSection('generation', createActions({
      setCapabilitySource,
      listConnections: vi.fn(async () => [...sampleConnections, cloudConnection('image'), cloudConnection('video')]),
    }))
    fireEvent.click(await screen.findByText(en.serviceCloud))
    expect(screen.queryByRole('heading', { name: en.sectionSourcesTitle })).toBeNull()
    // Cloud connections are not the person's rows.
    expect(screen.queryByRole('heading', { name: 'hua-cloud' })).toBeNull()
    expect(screen.queryByRole('group', { name: en.useLlm })).toBeNull()

    const image = within(screen.getByRole('group', { name: en.purposeImage }))
    const pressed = (name: string, group = image) => group.getByRole('button', { name }).getAttribute('aria-pressed')
    expect(pressed(en.sourceByok)).toBe('true')
    expect(screen.getByText('Using “OpenAI Images”')).toBeTruthy()
    fireEvent.click(image.getByRole('button', { name: en.sourceCloud }))
    await waitFor(() => { expect(pressed(en.sourceCloud)).toBe('true') })
    expect(setCapabilitySource).toHaveBeenCalledWith('image', 'cloud')

    const video = within(screen.getByRole('group', { name: en.purposeVideo }))
    expect(screen.getByText(en.sourceOwnEmpty)).toBeTruthy()
    fireEvent.click(video.getByRole('button', { name: en.sourceCloud }))
    expect(await screen.findByText(en.errorSourceUpdateGeneric)).toBeTruthy()
    expect(pressed(en.sourceByok, video)).toBe('true')
  })

  it('says that a chosen platform AI which is gone is not replaced by the own connections', async () => {
    renderSection('generation', createActions({ getCapabilitySource: vi.fn(async kind => (kind === 'image' ? 'cloud' : 'byok')) }))
    fireEvent.click(await screen.findByText(en.serviceCloud))
    expect((await screen.findByRole('alert')).textContent).toBe(en.sourcePlatformUnavailable)
    const image = within(screen.getByRole('group', { name: en.purposeImage }))
    expect(image.getByRole('button', { name: en.sourceByok }).hasAttribute('disabled')).toBe(false)
  })

  it('follows connection health with a warning instead of a health badge', async () => {
    const channel = createHealthChannel()
    const { unmount } = renderSection('assistant', createActions({ followHealth: channel.followHealth }))
    const gateway = await row('OpenAI Gateway')
    expect(gateway.textContent).not.toContain(en.healthPaused)

    await act(async () => {
      channel.emit({ connectionId: sampleConnections[0]!.id, state: 'open', errorCode: 'HUA_GEN_PROVIDER_RETRYABLE' })
    })
    await waitFor(() => { expect(gateway.textContent).toContain(en.healthPaused) })
    expect(gateway.textContent).not.toContain('HUA_GEN_PROVIDER_RETRYABLE')

    await act(async () => { channel.emit({ connectionId: sampleConnections[0]!.id, state: 'degraded' }) })
    await waitFor(() => { expect(gateway.textContent).toContain(en.healthRecentFailure) })

    await act(async () => { channel.emit({ connectionId: sampleConnections[0]!.id, state: 'healthy' }) })
    await waitFor(() => { expect(gateway.getAttribute('data-health')).toBe('healthy') })
    expect(gateway.textContent).not.toContain(en.healthRecentFailure)

    unmount()
    expect(channel.isAborted()).toBe(true)
  })

  it('provides complete zh/en locale dictionaries without internal terms in the Chinese copy', async () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    expect(JSON.stringify(zh)).not.toMatch(/BYOK|模型 Key|能力来源|回退/u)
    renderSection('assistant', createActions(), { t: translateZh })
    expect(await screen.findByRole('heading', { level: 1, name: zh.title })).toBeTruthy()
    expect(screen.getByRole('heading', { name: new RegExp(`^${zh.sectionConnectionsTitle}`, 'u') })).toBeTruthy()
  })
})

describe('plugin apply', () => {
  it.each(['web-preview', 'desktop'])('blocks sending until the assistant is routable in %s', async profile => {
    const ctx = new Context()
    const first = Promise.withResolvers<undefined>()
    const cloud = Promise.withResolvers<undefined>()
    const set = vi.fn()
    let block: { reason: string } | undefined
    const empty = {
      status: 'ready', groups: [], failures: [], routable: false as boolean | null,
      current: { provider: 'deepseek-official', model: 'default' },
    }
    const available = { ...empty, groups: [
      { id: 'hua-other', models: [{ id: 'other' }] },
      { id: 'hua-new', models: [{ id: 'gpt' }, { id: 'second' }] },
    ] }
    const select = vi.fn().mockResolvedValue({ ok: true })
    let directory: typeof empty | typeof available = empty
    let changed: () => void
    function update(next: typeof directory) {
      act(() => { directory = next; changed() })
    }
    const controller = {
      usingDefault: profile === 'desktop', select,
      store: { subscribe: (notify: () => void) => { changed = notify; return vi.fn() }, getSnapshot: () => directory },
    }
    const refreshCatalog = vi.fn(() => { update(available) })
    ctx.provide('sessions', { subagentAddress: () => undefined } as never)
    ctx.provide('modelDirectories', { directoryFor: () => controller, refreshCatalog } as never)
    ctx.provide('conversation', { blocks: {
      storeFor: () => ({ getSnapshot: () => block }),
      set: (_id: string, next: typeof block) => { block = next; set(next) },
    } } as never)
    ctx.provide('locale', { register: () => vi.fn(), bind: () => translateEn } as never)
    if (profile === 'desktop') ctx.provide('huaCloudStatus', {
      get: () => ({ summary: 'Pro · 123', blocked: undefined, revision: 1 }), subscribe: () => vi.fn(),
    })
    ctx.provide('remote.connections', {} as never)
    ctx.provide('remote.mediaReview', {} as never)
    ctx.provide('remote.generation', {} as never)
    ctx.provide('remote', {
      $mount: async () => vi.fn(),
      $on: () => vi.fn(),
      connections: { upsert: async () => ({ ok: true, value: sampleConnections[0] }) },
      $stream: () => ({
        async *[Symbol.asyncIterator]() {
          yield { value: { kind: 'image', source: 'byok' }, accept: vi.fn() }
          await first.promise
          yield { value: { kind: 'vendors' }, accept: vi.fn() }
          yield { value: { kind: 'llm', source: 'byok' }, accept: vi.fn() }
          await cloud.promise
          yield { value: { kind: 'llm', source: 'cloud' }, accept: vi.fn() }
        },
        dispose: vi.fn(),
      }),
    } as never)
    let dock: React.ReactNode
    let settings: () => React.ComponentProps<typeof ModelsSettingsSection>
    const openSection = vi.fn()
    ctx.on('settings/open-section', openSection)
    ctx.provide('slots', {
      inject: (_name: string, fn: () => () => void) => fn(),
      register: (entry: { name: string; id: string; inject: (id: string) => object }, Dock: ComponentType) => {
        if (entry.name === 'settings.section' && entry.id === HUA_MODELS_SETTINGS_SECTION_ID) {
          settings = () => entry.inject('') as React.ComponentProps<typeof ModelsSettingsSection>
        }
        if (entry.id === 'hua-chat-billing') dock = <Dock {...entry.inject('bound')} />
        return vi.fn()
      },
    } as never)
    const dispose = await apply(ctx)
    try {
      await waitFor(() => { expect(dock).toBeTruthy() })
      render(dock)
      expect(await screen.findByText(en.sourceLoading)).toBeTruthy()
      const editing = profile === 'web-preview' ? { allowDraftEditing: true } : {}
      expect(set).toHaveBeenLastCalledWith({ reason: en.sourceLoading, ...editing })
      await act(async () => { first.resolve(undefined) })
      fireEvent.click(await screen.findByRole('button', { name: en.setupAssistant }))
      expect(openSection).toHaveBeenLastCalledWith(HUA_MODELS_SETTINGS_SECTION_ID)
      expect(block).toEqual({ reason: en.noAssistantModel, ...editing })
      const { tests, actions, billing } = settings!()
      if (billing === undefined) throw new Error('Expected model billing in the settings section')
      expect(billing.get().vendorRevision).toBe(1)
      expect(billing.get().sources).toEqual({ image: 'byok', llm: 'byok' })
      if (profile === 'web-preview') {
        const section = renderSection('assistant', createActions(), { billing, tests })
        await screen.findByRole('heading', { name: sampleConnections[0]!.upstream })
        expect(screen.queryByText(en.sectionSourcesTitle)).toBeNull()
        section.unmount()
        renderSection('assistant', createActions({ getCapabilitySource: async () => 'cloud' }), { billing, tests })
        expect(await screen.findByRole('button', { name: en.sourceByok })).toBeTruthy()
        expect(screen.queryByRole('button', { name: en.sourceCloud })).toBeNull()
        await actions.upsertConnection({
          kind: 'llm', source: 'byok', upstream: 'Preview', format: 'openai-compatible',
          models: ['other'], weight: 1, enabled: true,
        })
        expect(refreshCatalog).toHaveBeenCalledOnce()
        expect(select).toHaveBeenCalledWith({ provider: 'hua-other', model: 'other' })
        expect(block?.reason).toBe(en.selectAssistantModel)
        update({ ...available, routable: true })
        expect(block).toBeUndefined()
        return
      }
      update(available)
      expect(screen.getByRole('status').textContent).toBe(en.selectAssistantModel)
      expect(block).toEqual({ reason: en.selectAssistantModel, allowDraftEditing: true })
      await act(async () => { await tests.run('new', async () => ({ status: 'error', messageKey: 'testAuth' })) })
      expect(select).not.toHaveBeenCalled()
      await act(async () => { await tests.run('new', async () => ({ status: 'success', messageKey: 'testOk' })) })
      expect(select).toHaveBeenCalledWith({ provider: 'hua-new', model: 'gpt' })
      update({ ...available, status: 'selecting' })
      expect(block?.reason).toBe(en.selectAssistantModel)
      update(available)
      expect(select).toHaveBeenCalledTimes(1)
      controller.usingDefault = false
      update({ ...available, status: 'loading', routable: null })
      expect(block).toEqual({ reason: en.sourceLoading, allowDraftEditing: true })
      update({ ...available, routable: true })
      expect(block).toBeUndefined()
      expect(screen.queryByText(en.selectAssistantModel)).toBeNull()
      update(available)
      await act(async () => { await tests.run('other', async () => ({ status: 'success', messageKey: 'testOk' })) })
      expect(select).toHaveBeenCalledTimes(1)
      expect(block).toEqual({ reason: en.selectAssistantModel, allowDraftEditing: true })
      await act(async () => { cloud.resolve(undefined) })
      expect(await screen.findByText(en.tokenBilling)).toBeTruthy()
      expect(screen.getByText(/Pro · 123/u)).toBeTruthy()
      expect(set).toHaveBeenLastCalledWith(undefined)
      fireEvent.click(screen.getByRole('button', { name: en.changeSource }))
      expect(openSection).toHaveBeenLastCalledWith(HUA_MODELS_SETTINGS_SECTION_ID)
      ctx.huaModelBilling.openModels()
      expect(openSection).toHaveBeenLastCalledWith('hua-generation-models')
    } finally {
      cleanup()
      await dispose()
      await ctx.fiber.dispose()
    }
  })

  it('only reopens the new relay for the matching installation in this window', async () => {
    const ctx = new Context()
    let installed!: (event: { reason: string }) => void
    let actions!: ModelsSettingsActions
    let focus!: PriceFocus<{ vendorId: string }>
    const startSession = vi.fn<(workspaceId: undefined, options: { prompt: string }) => void>()
    const open = vi.fn()
    const list = vi.fn(async () => ({ ok: true, value: vendors }))
    ctx.on('settings/open-section', open)
    ctx.provide('uiWorkspace', { startSession } as never)
    ctx.provide('locale', { register: () => vi.fn(), bind: () => translateEn } as never)
    ctx.provide('remote', {
      $mount: async () => vi.fn(),
      $stream: () => ({ async *[Symbol.asyncIterator]() {}, dispose: vi.fn() }),
      $on: (event: string, callback: typeof installed) => {
        if (event === 'plugin-manager/changed') installed = callback
        return vi.fn()
      },
      connections: { vendors: list },
    } as never)
    ctx.provide('remote.connections', {} as never)
    ctx.provide('remote.mediaReview', {} as never)
    ctx.provide('remote.generation', {} as never)
    ctx.provide('slots', {
      inject: (_name: string, fn: () => () => void) => fn(),
      register: (entry: { name: string; id: string; inject: () => { actions: ModelsSettingsActions; vendorFocus: typeof focus } }) => {
        if (entry.name === 'settings.section' && entry.id === 'hua-generation-models') ({ actions, vendorFocus: focus } = entry.inject())
        return vi.fn()
      },
    } as never)
    const dispose = await apply(ctx)
    try {
      const docs = 'https://docs.test/guide'
      expect(actions.assist?.(docs)).toBe(true)
      const prompt = startSession.mock.calls[0]![1].prompt
      expect(prompt).toContain(docs)
      const id = /vendor ID (relay[a-f0-9]+)/u.exec(prompt)![1]!
      installed({ reason: 'install' })
      await waitFor(() => { expect(list).toHaveBeenCalledOnce() })
      expect(open).not.toHaveBeenCalled()
      list.mockResolvedValue({ ok: true, value: [{ ...vendors[0]!, id, service: { group: 'relay' } }] })
      installed({ reason: 'bundle' })
      expect(open).not.toHaveBeenCalled()
      installed({ reason: 'install' })
      installed({ reason: 'install' })
      await waitFor(() => { expect(open).toHaveBeenCalledExactlyOnceWith('hua-generation-models') })
      expect(focus.getSnapshot()).toEqual({ vendorId: id })
    } finally {
      await dispose()
      await ctx.fiber.dispose()
    }
  })

  it('mounts connections, generation, usage, and prompt-packs remotes and registers all settings sections', async () => {
    const ctx = new Context()
    const mount = vi.fn(async () => vi.fn(async () => {}))
    const registerLocale = vi.fn(() => () => {})
    const registerSlot = vi.fn((_entry: { name: string; id: string; inject: () => { actions: unknown } }, _component: unknown) => () => {})
    const refreshCatalog = vi.fn()
    ctx.provide('modelDirectories', { refreshCatalog } as never)
    const listModels = vi.fn(async () => ({ ok: true, value: sampleModels }))
    const listConnections = vi.fn(async () => ({ ok: true, value: sampleConnections }))
    const listVendors = vi.fn(async () => ({ ok: true, value: vendors }))
    const removeConnection = vi.fn(async () => ({ ok: true, value: undefined }))
    const setModelShare = vi.fn(async () => ({ ok: true, value: undefined }))
    const listChatModelPrices = vi.fn(async () => ({ ok: true, value: [] }))
    const getModelPrice = vi.fn(async () => ({ ok: true, value: {} }))
    const saveModelPrice = vi.fn(async () => ({ ok: true, value: {} }))
    const removeModelPrice = vi.fn(async () => ({ ok: true, value: {} }))
    const catalog = vi.fn(async () => ({ ok: true, value: { activeRev: 1, packages: [] } }))
    const readPackage = vi.fn(async () => ({ ok: true, value: { modules: [] } }))
    ctx.provide('remote', {
      $mount: mount,
      $on: () => vi.fn(),
      $stream: () => ({ async *[Symbol.asyncIterator]() {}, dispose: vi.fn() }),
      connections: {
        list: listConnections,
        vendors: listVendors,
        upsert: vi.fn(async () => ({ ok: true, value: sampleConnections[0] })),
        setModelShare, removeConnection,
        test: vi.fn(async () => ({ ok: true, value: { ok: true, outcome: 'ok', latencyMs: 50, message: 'ok' } })),
        sourceFor: vi.fn(async () => ({ ok: true, value: 'byok' as const })),
        setSourceFor: vi.fn(async () => ({ ok: true, value: undefined })),
        followHealth: vi.fn(async function* () {}),
        listChatModelPrices,
        getModelPrice,
        saveModelPrice,
        removeModelPrice,
      },
      generation: {
        models: listModels,
      },
      huaUsage: {
        breakdown: vi.fn(async () => ({
          ok: true,
          value: {
            totals: { calls: 0, succeeded: 0, failed: 0, cancelled: 0, unknown: 0 },
            bySource: [],
            byokCostRef: [],
            rows: [],
          },
        })),
      },
      promptPacks: { catalog, readPackage },
    } as never)
    ctx.provide('remote.huaExtensions', {} as never)
    ctx.provide('remote.mcpManager', {} as never)
    ctx.provide('remote.connections', {} as never)
    ctx.provide('remote.mediaReview', {} as never)
    ctx.provide('remote.generation', {} as never)
    ctx.provide('remote.huaUsage', {} as never)
    ctx.provide('remote.promptPacks', {} as never)
    ctx.provide('locale', {
      register: registerLocale,
      getLocale: () => ({ active: 'zh' }),
      bind: () => (key: ModelsSettingsLocaleKey) => en[key],
    } as never)
    ctx.provide('slots', {
      inject: (_name: string, fn: () => () => void) => fn(),
      register: registerSlot,
    } as never)

    const dispose = await apply(ctx)
    expect(mount).toHaveBeenCalledTimes(6)
    expect(registerLocale).toHaveBeenCalledWith('settings.huaModels', { en, zh })
    expect(registerSlot).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'settings.section',
        id: HUA_MODELS_SETTINGS_SECTION_ID,
        order: 15,
      }),
      ModelsSettingsSection,
    )
    expect(registerSlot).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'settings.section',
        id: HUA_USAGE_SETTINGS_SECTION_ID,
        order: 16,
      }),
      UsageSettingsSection,
    )
    expect(registerSlot).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'hua.canvas.prompts' }),
      PromptModulesSettingsSection,
    )

    const section = (id: string) => registerSlot.mock.calls
      .find(([slot]) => slot.name === 'settings.section' && slot.id === id)![0]
    // In a browser the baseline "open configuration file" action is shadowed by an empty one.
    expect(registerSlot).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'settings.action', id: 'open-document', priority: -1 }),
      expect.any(Function),
    )
    const icons = registerSlot.mock.calls.filter(([slot]) => slot.name === 'settings.section.icon')
    expect(icons.map(([slot]) => slot.id)).toEqual([
      HUA_MODELS_SETTINGS_SECTION_ID, 'hua-generation-models', HUA_USAGE_SETTINGS_SECTION_ID, 'hua-extensions',
    ])

    expect(section('hua-extensions')).toMatchObject({ order: 18 })
    expect(section('hua-generation-models').inject()).toMatchObject({ page: 'generation' })
    const entry = section(HUA_MODELS_SETTINGS_SECTION_ID)
    expect(entry.inject()).toMatchObject({ page: 'assistant' })
    const { actions } = entry.inject() as { actions: ModelsSettingsActions }
    await actions.listModels()
    const changed = vi.fn()
    ctx.on('hua/models/connections-changed', changed)
    expect(await ctx.bail('hua/models/has-key')).toBe(true)
    listConnections.mockResolvedValueOnce({ ok: true, value: [] })
    expect(await ctx.bail('hua/models/has-key')).toBe(false)
    expect(await actions.listVendors()).toBe(vendors)
    await actions.upsertConnection({
      id: sampleConnections[0]!.id, kind: 'llm', source: 'byok', upstream: 'OpenAI Gateway',
      format: 'openai-compatible', models: ['gpt-4o'], weight: 2, enabled: true,
    })
    expect(refreshCatalog).toHaveBeenCalledOnce()
    await actions.removeConnection(sampleConnections[0]!.id)
    expect(listModels).toHaveBeenCalledWith(undefined)
    expect(listConnections).toHaveBeenCalledWith(undefined)
    await actions.setModelShare('id', 'image/openai/gpt-image-1', 30)
    expect(setModelShare).toHaveBeenCalledWith('id', 'image/openai/gpt-image-1', 30)
    expect(changed).toHaveBeenCalledTimes(3)
    expect(removeConnection).toHaveBeenCalledWith(sampleConnections[0]!.id)

    const priceInput = { provider: 'p', model: 'm', currency: 'CNY' as const, input: 1, output: 2 }
    await actions.listChatModelPrices()
    await actions.getModelPrice('p', 'm')
    await actions.saveModelPrice(priceInput)
    await actions.removeModelPrice('p', 'm')
    expect(listChatModelPrices).toHaveBeenCalledOnce()
    expect(getModelPrice).toHaveBeenCalledWith('p', 'm')
    expect(saveModelPrice).toHaveBeenCalledWith(priceInput)
    expect(removeModelPrice).toHaveBeenCalledWith('p', 'm')

    const openSection = vi.fn()
    ctx.on('settings/open-section', openSection)
    const { priceFocus } = entry.inject() as unknown as { priceFocus: PriceFocus }
    ctx.emit('hua/models/open-price', 'p/m')
    expect(openSection).toHaveBeenCalledWith('hua-models')
    expect(priceFocus.getSnapshot()).toBe('p/m')

    expect(registerSlot.mock.calls.some(([slot]) => slot.name === 'settings.section' && slot.id === 'hua-prompts')).toBe(false)
    const promptsEntry = registerSlot.mock.calls.find(([slot]) => slot.name === 'shell.overlay' && slot.id === 'hua.prompt.shortcut')![0]
    ctx.emit('hua/prompts/open', 'storyboard')
    expect(openSection).toHaveBeenCalledTimes(1)
    const { focus } = promptsEntry.inject() as { actions: unknown; focus: PriceFocus<PromptFocus> }
    expect(focus.getSnapshot()).toEqual({ ability: 'storyboard', locale: 'zh-Hans' })
    ctx.emit('hua/prompts/open', 'storyboard', 'en')
    expect(focus.getSnapshot()).toEqual({ ability: 'storyboard', locale: 'en' })
    const { actions: promptActions } = promptsEntry.inject() as { actions: PromptModulesSettingsActions }
    expect(await promptActions.catalog()).toEqual({ activeRev: 1, packages: [] })
    await promptActions.readPackage('builtin', 'writing.storyboard', 'zh-Hans')
    expect(readPackage).toHaveBeenCalledWith('builtin', 'writing.storyboard', 'zh-Hans')

    await dispose()
    await ctx.fiber.dispose()
  })
})
