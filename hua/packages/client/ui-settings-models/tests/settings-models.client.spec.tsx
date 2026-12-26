// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { ModelKeySchema } from '@hua/contracts'
import type {
  ConnectionHealthUpdate,
  ConnectionKind,
  ConnectionSettingsView,
  ConnectionTestResult,
} from '@hua/connections/types'
import type { ModelInfo } from '@hua/generation/types'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HUA_MODELS_SETTINGS_SECTION_ID,
  HUA_PROMPTS_SETTINGS_SECTION_ID,
  HUA_USAGE_SETTINGS_SECTION_ID,
  ModelsSettingsSection,
  PromptModulesSettingsSection,
  UsageSettingsSection,
  apply,
  createPriceFocus,
  en,
  zh,
  type ModelsSettingsActions,
  type ModelsSettingsLocaleKey,
  type PriceFocus,
  type PromptModulesSettingsActions,
} from '../src/client/index.ts'

import { seedream, vendors } from './fixtures.client.ts'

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
    listVendors: vi.fn(async () => vendors),
    upsertConnection: vi.fn<ModelsSettingsActions['upsertConnection']>(async input => ({
      id: input.id ?? '018f2f4e-7a50-7cc0-8a12-0d8d4ef00099',
      kind: input.kind,
      source: input.source,
      upstream: input.upstream,
      format: input.format,
      ...(input.vendor === undefined ? {} : { vendor: input.vendor }),
      baseUrl: 'https://••••',
      models: [...input.models],
      weight: input.weight,
      enabled: input.enabled,
      health: 'healthy' as const,
      healthScore: 1,
      credentialConfigured: true,
      maskedSecret: '••••newk',
    })),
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

describe('ModelsSettingsSection', () => {
  it('renders loading state before data resolves and transitions to ready', async () => {
    let resolveModels!: (value: readonly ModelInfo[]) => void
    const listModels = vi.fn(() => new Promise<readonly ModelInfo[]>(resolve => { resolveModels = resolve }))
    const actions = createActions({ listModels })

    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    expect(screen.getByRole('status').textContent).toContain(en.loadingTitle)

    resolveModels(sampleModels)
    expect(await screen.findByText('GPT Image 1')).toBeTruthy()
    expect(screen.getByText('Seedance 1 Pro')).toBeTruthy()
    expect(screen.getByText('OpenAI Gateway')).toBeTruthy()
    expect(screen.getByText('••••abcd')).toBeTruthy()
  })

  it('renders error state on load failure and recovers on retry', async () => {
    const listModels = vi.fn()
      .mockRejectedValueOnce(new Error('host offline'))
      .mockResolvedValueOnce(sampleModels)
    const actions = createActions({ listModels })

    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText(en.loadErrorTitle)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en.retry }))
    expect(await screen.findByText('GPT Image 1')).toBeTruthy()
    expect(listModels).toHaveBeenCalledTimes(2)
  })

  it('renders empty states when no models or connections exist', async () => {
    const actions = createActions({
      listModels: vi.fn(async () => []),
      listConnections: vi.fn(async () => []),
    })

    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    expect(await screen.findByText(en.connectionsEmptyTitle)).toBeTruthy()
    expect(screen.getByText(en.catalogEmptyTitle)).toBeTruthy()
  })

  it('filters catalog and connections by capability tab and search query', async () => {
    const actions = createActions()
    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('GPT Image 1')

    fireEvent.click(screen.getByRole('tab', { name: /Video/u }))
    expect(screen.getByText('Seedance 1 Pro')).toBeTruthy()
    expect(screen.queryByText('GPT Image 1')).toBeNull()
    expect(screen.getByText(en.connectionsFilteredEmptyTitle)).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: /All/u }))
    fireEvent.change(screen.getByPlaceholderText(en.searchModelsPlaceholder), { target: { value: 'nonexistent' } })
    expect(screen.getByText(en.catalogFilteredEmptyTitle)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en.clearSearch }))
    expect(screen.getByText('GPT Image 1')).toBeTruthy()
  })

  async function openNew(actions: ModelsSettingsActions, vendor = 'OpenAI') {
    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('GPT Image 1')
    fireEvent.click(screen.getByRole('button', { name: en.addConnection }))
    const dialog = within(screen.getByRole('dialog'))
    expect(document.activeElement).toBe(dialog.getByRole('radio', { name: /^Images/u }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogContinue }))
    fireEvent.click(dialog.getByRole('radio', { name: new RegExp(`^${vendor}`, 'u') }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogContinue }))
    return dialog
  }
  const type = (field: HTMLElement, value: string) => { fireEvent.change(field, { target: { value } }) }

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
      kind: 'image', source: 'byok', upstream: 'Volcengine · 火山方舟 · Official · Images', format: 'volcengine-ark', vendor: 'volcengine',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: [], weight: 1, enabled: true, secret: 'sk-super-secret',
    })
    expect(actions.testConnection).toHaveBeenCalledExactlyOnceWith('018f2f4e-7a50-7cc0-8a12-0d8d4ef00099')
    expect(document.activeElement).toBe(dialog.getByRole('button', { name: en.dialogDone }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogDone }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Volcengine · 火山方舟 · Official · Images' })).toBeTruthy()
    expect(document.body.textContent).not.toContain('sk-super-secret')
  })

  it('returns from a failed test with the input kept and saves the same connection again', async () => {
    const testConnection = vi.fn<ModelsSettingsActions['testConnection']>()
      .mockResolvedValueOnce({ ok: false, outcome: 'unreachable', latencyMs: 5, message: '' })
      .mockResolvedValueOnce({ ok: true, outcome: 'unverified', latencyMs: 5, message: '' })
    const actions = createActions({ testConnection })
    const dialog = await openNew(actions)
    fireEvent.click(dialog.getByRole('radio', { name: /^Relay/u }))
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://relay.example.test/v1')
    type(dialog.getByLabelText(en.fieldSecret), 'sk-relay')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect((await dialog.findByTestId('connection-test-result')).textContent).toBe(en.testUnreachable)

    fireEvent.click(dialog.getByRole('button', { name: en.dialogReturn }))
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldBaseUrl).value).toBe('https://relay.example.test/v1')
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldSecret).value).toBe('sk-relay')
    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://relay.example.test/v2')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect((await dialog.findByTestId('connection-test-result')).textContent).toBe(en.testUnverified)
    expect(actions.upsertConnection).toHaveBeenLastCalledWith(expect.objectContaining({
      id: '018f2f4e-7a50-7cc0-8a12-0d8d4ef00099', upstream: 'Relay · relay.example.test · Images', baseUrl: 'https://relay.example.test/v2',
    }))
  })

  it('limits models with the searchable picker and marks the collapsed advanced settings', async () => {
    const actions = createActions()
    const dialog = await openNew(actions, 'Volcengine')
    const advanced = dialog.getByRole('button', { name: en.kitAdvanced })
    expect(advanced.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(advanced)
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

  it('accepts typed model names for a chat service whose models are unknown', async () => {
    const actions = createActions()
    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('GPT Image 1')
    fireEvent.click(screen.getByRole('button', { name: en.addConnection }))
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByRole('radio', { name: /^Chat/u }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogContinue }))
    fireEvent.click(dialog.getByRole('radio', { name: /^OpenAI compatible/u }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogContinue }))
    expect(document.activeElement).toBe(dialog.getByLabelText(en.fieldBaseUrl))
    type(dialog.getByLabelText(en.fieldBaseUrl), 'http://127.0.0.1:11434/v1')
    type(dialog.getByLabelText(en.fieldSecret), 'local')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect(dialog.getByText(en.errorModelsRequired)).toBeTruthy()
    fireEvent.click(dialog.getByRole('button', { name: new RegExp(`^${en.fieldModels}`, 'u') }))
    type(screen.getByRole('searchbox', { name: en.modelsSearchOrType }), 'qwen3:8b')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add “qwen3:8b”' }))
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenCalledWith(expect.objectContaining({ vendor: 'compatible', models: ['qwen3:8b'] }))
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

  it('enables and disables a connection in one click without its address or key', async () => {
    const actions = createActions()
    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('OpenAI Images')
    expect(screen.getByText(en.modelsAll)).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: en.actionDisable })[1]!)
    await waitFor(() => {
      expect(actions.upsertConnection).toHaveBeenCalledExactlyOnceWith({
        id: sampleConnections[1]!.id, kind: 'image', source: 'byok', upstream: 'OpenAI Images', format: 'openai-images', vendor: 'openai',
        models: [], weight: 1, enabled: false,
      })
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('confirms and deletes a connection', async () => {
    const actions = createActions()
    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('OpenAI Gateway')

    const deleteButtons = screen.getAllByRole('button', { name: en.actionDelete })
    fireEvent.click(deleteButtons[0]!)

    const alertDialog = screen.getByRole('alertdialog')
    expect(within(alertDialog).getByRole('heading', { name: en.deleteDialogTitle })).toBeTruthy()
    fireEvent.click(within(alertDialog).getByRole('button', { name: en.deleteDialogConfirm }))

    await waitFor(() => {
      expect(actions.removeConnection).toHaveBeenCalledWith(sampleConnections[0]!.id)
    })
    await waitFor(() => {
      expect(screen.queryByText('OpenAI Gateway')).toBeNull()
    })
  })

  it('opens a saved connection at its details, renames it without the key, and needs the key for a new address', async () => {
    const actions = createActions()
    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('OpenAI Gateway')
    fireEvent.click(screen.getAllByRole('button', { name: en.actionEdit })[0]!)
    const dialog = within(screen.getByRole('dialog', { name: en.dialogEditTitle }))
    expect(dialog.queryByRole('button', { name: en.dialogContinue })).toBeNull()
    expect(dialog.getByLabelText<HTMLInputElement>(en.fieldSecret).placeholder).toBe('••••abcd')

    type(dialog.getByLabelText(en.fieldBaseUrl), 'https://new.example.test/v1')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    expect(dialog.getByText(en.errorSecretForNewAddress)).toBeTruthy()
    expect(actions.upsertConnection).not.toHaveBeenCalled()

    type(dialog.getByLabelText(en.fieldBaseUrl), '')
    expect(dialog.queryByText(en.errorSecretForNewAddress)).toBeNull()
    type(dialog.getByLabelText(en.fieldName), 'OpenAI Primary')
    fireEvent.click(dialog.getByRole('button', { name: en.dialogSave }))
    await dialog.findByTestId('connection-test-result')
    expect(actions.upsertConnection).toHaveBeenCalledExactlyOnceWith({
      id: sampleConnections[0]!.id, kind: 'llm', source: 'byok', upstream: 'OpenAI Primary', format: 'openai-compatible',
      models: ['gpt-4o', 'gpt-4.1-mini'], weight: 2, enabled: true,
    })
  })

  it('tests a connection through testing, success, and actionable failure states', async () => {
    let resolveFirst!: (value: ConnectionTestResult) => void
    const testConnection = vi.fn<ModelsSettingsActions['testConnection']>()
      .mockImplementationOnce(() => new Promise<ConnectionTestResult>(resolve => { resolveFirst = resolve }))
      .mockResolvedValueOnce({
        ok: false,
        outcome: 'auth',
        latencyMs: 245,
        status: 401,
        message: 'HTTP 401，认证失败，请检查 API 密钥及权限',
      })
      .mockRejectedValueOnce(new Error(''))
    const actions = createActions({ testConnection })

    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('OpenAI Gateway')

    const cards = screen.getAllByRole('listitem').filter(el => el.getAttribute('data-health') !== null)
    const firstCard = cards[0]!
    const secondCard = cards[1]!

    // Start testing first connection -> disabled button + testing status banner.
    const firstTestBtn = within(firstCard).getByRole('button', { name: en.actionTest })
    fireEvent.click(firstTestBtn)
    expect(within(firstCard).getByRole('button', { name: en.actionTesting }).hasAttribute('disabled')).toBe(true)
    expect(within(firstCard).getByRole('status').textContent).toContain(en.actionTesting)
    expect(testConnection).toHaveBeenCalledWith(sampleConnections[0]!.id)

    // Resolve with success + latency.
    resolveFirst({
      ok: true,
      outcome: 'ok',
      latencyMs: 128,
      status: 200,
      message: '连接成功，已获取模型列表',
    })
    await waitFor(() => {
      expect(within(firstCard).getByRole('status').textContent).toContain(en.testOk)
    })
    expect(within(firstCard).getByRole('status').textContent).toContain('128 ms')

    // Test second connection -> actionable HTTP error with latency.
    fireEvent.click(within(secondCard).getByRole('button', { name: en.actionTest }))
    await waitFor(() => {
      expect(within(secondCard).getByRole('alert').textContent).toContain(en.testAuth)
    })
    expect(within(secondCard).getByRole('alert').textContent).toContain('245 ms')

    // Unexpected RPC rejection falls back to localized generic test error.
    fireEvent.click(within(secondCard).getByRole('button', { name: en.actionTest }))
    await waitFor(() => {
      expect(within(secondCard).getByRole('alert').textContent).toContain(en.errorTestGeneric)
    })
  })

  it('switches mutually exclusive capability sources and rolls back on failure', async () => {
    const setCapabilitySource = vi.fn<ModelsSettingsActions['setCapabilitySource']>()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('host write failed'))
    const actions = createActions({ setCapabilitySource })

    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText(en.sectionSourcesTitle)
    expect(screen.getByText(en.sourceNoFallbackNotice)).toBeTruthy()

    const imageGroup = screen.getByRole('radiogroup', { name: `${en.kindImage} ${en.sectionSourcesTitle}` })
    const imageRadios = within(imageGroup).getAllByRole('radio')
    expect(imageRadios).toHaveLength(2)
    expect(within(imageGroup).getByRole('radio', { name: en.sourceByok }).getAttribute('aria-checked')).toBe('true')
    expect(within(imageGroup).getByRole('radio', { name: en.sourceCloud }).getAttribute('aria-checked')).toBe('false')

    // Switch Image from BYOK to Cloud.
    fireEvent.click(within(imageGroup).getByRole('radio', { name: en.sourceCloud }))
    await waitFor(() => {
      expect(setCapabilitySource).toHaveBeenCalledWith('image', 'cloud')
    })
    await waitFor(() => {
      expect(within(imageGroup).getByRole('radio', { name: en.sourceCloud }).getAttribute('aria-checked')).toBe('true')
      expect(within(imageGroup).getByRole('radio', { name: en.sourceByok }).getAttribute('aria-checked')).toBe('false')
    })

    // Attempt to switch Video to Cloud -> Host rejects, keeps BYOK selected and shows error banner.
    const videoGroup = screen.getByRole('radiogroup', { name: `${en.kindVideo} ${en.sectionSourcesTitle}` })
    fireEvent.click(within(videoGroup).getByRole('radio', { name: en.sourceCloud }))
    expect(await screen.findByText(en.errorSourceUpdateGeneric)).toBeTruthy()
    expect(within(videoGroup).getByRole('radio', { name: en.sourceByok }).getAttribute('aria-checked')).toBe('true')
    expect(within(videoGroup).getByRole('radio', { name: en.sourceCloud }).getAttribute('aria-checked')).toBe('false')
  })

  it('subscribes to live connection health events and updates badges and error codes', async () => {
    const channel = createHealthChannel()
    const actions = createActions({ followHealth: channel.followHealth })

    const { unmount } = render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('OpenAI Gateway')

    const cards = screen.getAllByRole('listitem').filter(el => el.getAttribute('data-health') !== null)
    const firstCard = cards[0]!
    expect(firstCard.getAttribute('data-health')).toBe('healthy')
    expect(within(firstCard).getByText(en.healthHealthy)).toBeTruthy()
    expect(within(firstCard).getByText('2')).toBeTruthy()

    await act(async () => {
      channel.emit({
        connectionId: sampleConnections[0]!.id,
        state: 'open',
        errorCode: 'HUA_GEN_PROVIDER_RETRYABLE',
      })
    })
    await waitFor(() => {
      expect(firstCard.getAttribute('data-health')).toBe('open')
    })
    expect(within(firstCard).getByText(en.healthOpen)).toBeTruthy()
    expect(within(firstCard).getByText('HUA_GEN_PROVIDER_RETRYABLE')).toBeTruthy()

    await act(async () => {
      channel.emit({
        connectionId: sampleConnections[0]!.id,
        state: 'half_open',
      })
    })
    await waitFor(() => {
      expect(firstCard.getAttribute('data-health')).toBe('half_open')
    })
    expect(within(firstCard).getByText(en.healthHalfOpen)).toBeTruthy()

    await act(async () => {
      channel.emit({
        connectionId: sampleConnections[0]!.id,
        state: 'healthy',
      })
    })
    await waitFor(() => {
      expect(firstCard.getAttribute('data-health')).toBe('healthy')
    })
    expect(within(firstCard).queryByText('HUA_GEN_PROVIDER_RETRYABLE')).toBeNull()

    unmount()
    expect(channel.isAborted()).toBe(true)
  })

  it('provides complete zh/en locale dictionaries and renders Chinese copy', async () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    const actions = createActions()
    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateZh} />)
    expect(await screen.findByText(zh.title)).toBeTruthy()
    expect(screen.getByText(zh.sectionSourcesTitle)).toBeTruthy()
    expect(screen.getByText(zh.sectionConnectionsTitle)).toBeTruthy()
    expect(screen.getByText(zh.sectionCatalogTitle)).toBeTruthy()
  })
})

describe('plugin apply', () => {
  it('mounts connections, generation, usage, and prompt-packs remotes and registers all settings sections', async () => {
    const ctx = new Context()
    const mount = vi.fn(async () => vi.fn(async () => {}))
    const registerLocale = vi.fn(() => () => {})
    const registerSlot = vi.fn((_entry: { id: string; inject: () => { actions: unknown } }) => () => {})
    const listModels = vi.fn(async () => ({ ok: true, value: sampleModels }))
    const listConnections = vi.fn(async () => ({ ok: true, value: sampleConnections }))
    const listVendors = vi.fn(async () => ({ ok: true, value: vendors }))
    const removeConnection = vi.fn(async () => ({ ok: true, value: undefined }))
    const listChatModelPrices = vi.fn(async () => ({ ok: true, value: [] }))
    const getModelPrice = vi.fn(async () => ({ ok: true, value: {} }))
    const saveModelPrice = vi.fn(async () => ({ ok: true, value: {} }))
    const removeModelPrice = vi.fn(async () => ({ ok: true, value: {} }))
    const listPromptModules = vi.fn(async () => ({ ok: true, value: [] }))
    const savePromptModule = vi.fn(async () => ({
      ok: true,
      value: {
        key: 'role',
        name: 'Role',
        content: 'Updated',
        isEnabled: true,
        digest: 'd1',
        source: 'override' as const,
        rev: 1,
      },
    }))
    const resetPromptModule = vi.fn(async () => ({
      ok: true,
      value: {
        key: 'role',
        name: 'Role',
        content: 'Default',
        isEnabled: true,
        digest: 'd0',
        source: 'default' as const,
        rev: 2,
      },
    }))

    ctx.provide('remote', {
      $mount: mount,
      connections: {
        list: listConnections,
        vendors: listVendors,
        upsert: vi.fn(),
        removeConnection,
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
      promptPacks: {
        list: listPromptModules,
        save: savePromptModule,
        reset: resetPromptModule,
        watch: vi.fn(async function* () {}),
      },
    } as never)
    ctx.provide('remote.connections', {} as never)
    ctx.provide('remote.generation', {} as never)
    ctx.provide('remote.huaUsage', {} as never)
    ctx.provide('remote.promptPacks', {} as never)
    ctx.provide('locale', {
      register: registerLocale,
      bind: () => (key: ModelsSettingsLocaleKey) => en[key],
    } as never)
    ctx.provide('slots', {
      inject: (_name: string, fn: () => () => void) => fn(),
      register: registerSlot,
    } as never)

    const dispose = await apply(ctx)
    expect(mount).toHaveBeenCalledTimes(4)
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
      expect.objectContaining({
        name: 'settings.section',
        id: HUA_PROMPTS_SETTINGS_SECTION_ID,
        order: 17,
      }),
      PromptModulesSettingsSection,
    )

    const entry = registerSlot.mock.calls.find(([slot]) => slot.id === HUA_MODELS_SETTINGS_SECTION_ID)![0]
    const { actions } = entry.inject() as { actions: ModelsSettingsActions }
    await actions.listModels()
    await actions.listConnections()
    expect(await actions.listVendors()).toBe(vendors)
    await actions.removeConnection(sampleConnections[0]!.id)
    expect(listModels).toHaveBeenCalledWith(undefined)
    expect(listConnections).toHaveBeenCalledWith(undefined)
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

    const promptsEntry = registerSlot.mock.calls.find(([slot]) => slot.id === HUA_PROMPTS_SETTINGS_SECTION_ID)![0]
    const { actions: promptActions } = promptsEntry.inject() as { actions: PromptModulesSettingsActions }
    await promptActions.list('writing.screenplay', 'zh-Hans')
    await promptActions.save('writing.screenplay', 'zh-Hans', 'role', { content: 'Updated', isEnabled: true }, null)
    await promptActions.reset('writing.screenplay', 'zh-Hans', 'role', 1)
    expect(listPromptModules).toHaveBeenCalledWith('writing.screenplay', 'zh-Hans')
    expect(savePromptModule).toHaveBeenCalledWith(
      'writing.screenplay',
      'zh-Hans',
      'role',
      { content: 'Updated', isEnabled: true },
      null,
    )
    expect(resetPromptModule).toHaveBeenCalledWith('writing.screenplay', 'zh-Hans', 'role', 1)

    await dispose()
    await ctx.fiber.dispose()
  })
})
