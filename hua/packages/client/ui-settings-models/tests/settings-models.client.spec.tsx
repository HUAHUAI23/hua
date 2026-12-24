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
    baseUrl: 'https://api.openai.com/v1',
    models: ['image/openai/gpt-image-1'],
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
    upsertConnection: vi.fn<ModelsSettingsActions['upsertConnection']>(async input => ({
      id: input.id ?? '018f2f4e-7a50-7cc0-8a12-0d8d4ef00099',
      kind: input.kind,
      source: input.source,
      upstream: input.upstream,
      format: input.format,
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

  it('shows form validation errors and creates a BYOK connection with quick-picked models', async () => {
    const actions = createActions()
    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('GPT Image 1')

    fireEvent.click(screen.getByRole('button', { name: en.addConnection }))
    const dialog = screen.getByRole('dialog')

    // Submitting with empty required fields shows validation errors.
    fireEvent.change(within(dialog).getByLabelText(en.fieldBaseUrl), { target: { value: 'ftp://bad-url' } })
    fireEvent.change(within(dialog).getByLabelText(en.fieldWeight), { target: { value: '0' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.actionSave }))

    expect(within(dialog).getByText(en.errorUpstreamRequired)).toBeTruthy()
    expect(within(dialog).getByText(en.errorBaseUrlInvalid)).toBeTruthy()
    expect(within(dialog).getByText(en.errorSecretRequired)).toBeTruthy()
    expect(within(dialog).getByText(en.errorModelsRequired)).toBeTruthy()
    expect(within(dialog).getByText(en.errorWeightInvalid)).toBeTruthy()
    expect(actions.upsertConnection).not.toHaveBeenCalled()

    // Fill valid fields and pick a registered model chip.
    fireEvent.change(within(dialog).getByLabelText(en.fieldUpstream), { target: { value: 'Volcengine Ark' } })
    fireEvent.change(within(dialog).getByLabelText(en.fieldKind), { target: { value: 'video' } })
    fireEvent.change(within(dialog).getByLabelText(en.fieldBaseUrl), { target: { value: 'https://ark.cn-beijing.volces.com/api/v3' } })
    fireEvent.change(within(dialog).getByLabelText(en.fieldSecret), { target: { value: 'sk-super-secret' } })
    fireEvent.change(within(dialog).getByLabelText(en.fieldWeight), { target: { value: '4' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'video/volcengine/seedance-1-pro' }))
    fireEvent.click(within(dialog).getByRole('button', { name: en.actionSave }))

    await waitFor(() => {
      expect(actions.upsertConnection).toHaveBeenCalledWith({
        kind: 'video',
        source: 'byok',
        upstream: 'Volcengine Ark',
        format: 'volcengine-ark',
        baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
        secret: 'sk-super-secret',
        models: ['video/volcengine/seedance-1-pro'],
        weight: 4,
        enabled: true,
      })
    })
    expect(await screen.findByText('Volcengine Ark')).toBeTruthy()
    // Ensure raw secret is never rendered in DOM.
    expect(document.body.textContent).not.toContain('sk-super-secret')
  })

  it('asks the person to allow keychain access during a slow key save and explains a denied keychain', async () => {
    let finish: (error: Error) => void = () => {}
    const upsertConnection = vi.fn<ModelsSettingsActions['upsertConnection']>(() => new Promise((_resolve, reject) => { finish = reject }))
    const actions = createActions({ upsertConnection })
    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('GPT Image 1')
    fireEvent.click(screen.getByRole('button', { name: en.addConnection }))
    const dialog = screen.getByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(en.fieldUpstream), { target: { value: 'Keychain' } })
    fireEvent.change(within(dialog).getByLabelText(en.fieldBaseUrl), { target: { value: 'https://api.example.com/v1' } })
    fireEvent.change(within(dialog).getByLabelText(en.fieldSecret), { target: { value: 'sk-keychain' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'image/openai/gpt-image-1' }))
    vi.useFakeTimers()
    try {
      fireEvent.click(within(dialog).getByRole('button', { name: en.actionSave }))
      expect(within(dialog).queryByText(en.formKeychainPending)).toBeNull()
      act(() => { vi.advanceTimersByTime(600) })
      expect(within(dialog).getByRole('status').textContent).toBe(en.formKeychainPending)
      await act(async () => { finish(Object.assign(new Error('System secure storage is unavailable.'), { code: 'HUA_KEYCHAIN_STORAGE_UNAVAILABLE' })) })
    } finally {
      vi.useRealTimers()
    }
    expect(within(dialog).getByRole('alert').textContent).toBe(en.errorSubmitKeychainUnavailable)
    expect(within(dialog).queryByText(en.formKeychainPending)).toBeNull()
  })

  it('toggles unmasked connections directly and prompts for Base URL on masked connections', async () => {
    const actions = createActions()
    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('OpenAI Images')

    const disableButtons = screen.getAllByRole('button', { name: en.actionDisable })
    // First card is OpenAI Gateway (masked Base URL) -> opens edit modal with confirmation notice.
    fireEvent.click(disableButtons[0]!)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText(en.formConfirmBaseUrlNotice)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: en.actionCancel }))

    // Second card is OpenAI Images (unmasked Base URL) -> toggles directly.
    fireEvent.click(disableButtons[1]!)
    await waitFor(() => {
      expect(actions.upsertConnection).toHaveBeenCalledWith(expect.objectContaining({
        id: sampleConnections[1]!.id,
        enabled: false,
      }))
    })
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

  it('edits an existing connection and displays host upsert errors', async () => {
    const upsertConnection = vi.fn<ModelsSettingsActions['upsertConnection']>()
      .mockRejectedValueOnce(new Error('Enter a new API key when changing the connection origin'))
      .mockResolvedValueOnce({
        ...sampleConnections[0]!,
        upstream: 'OpenAI Primary',
        weight: 5,
      })
    const actions = createActions({ upsertConnection })
    render(<ModelsSettingsSection actions={actions} priceFocus={createPriceFocus()} t={translateEn} />)
    await screen.findByText('OpenAI Gateway')

    fireEvent.click(screen.getAllByRole('button', { name: en.actionEdit })[0]!)
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: en.formEditTitle })).toBeTruthy()
    expect(within(dialog).getByText(en.fieldBaseUrlMaskedHint)).toBeTruthy()

    fireEvent.change(within(dialog).getByLabelText(en.fieldUpstream), { target: { value: 'OpenAI Primary' } })
    fireEvent.change(within(dialog).getByLabelText(en.fieldBaseUrl), { target: { value: 'https://api.openai.com/v1' } })
    fireEvent.change(within(dialog).getByLabelText(en.fieldWeight), { target: { value: '5' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.actionSave }))

    expect(await within(dialog).findByText(en.errorSubmitOriginKeyRequired)).toBeTruthy()

    fireEvent.change(within(dialog).getByLabelText(/API key/u), { target: { value: 'sk-rotated-key' } })
    fireEvent.click(within(dialog).getByRole('button', { name: en.actionSave }))

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(await screen.findByText('OpenAI Primary')).toBeTruthy()
    expect(document.body.textContent).not.toContain('sk-rotated-key')
  })

  it('tests a connection through testing, success, and actionable failure states', async () => {
    let resolveFirst!: (value: ConnectionTestResult) => void
    const testConnection = vi.fn<ModelsSettingsActions['testConnection']>()
      .mockImplementationOnce(() => new Promise<ConnectionTestResult>(resolve => { resolveFirst = resolve }))
      .mockResolvedValueOnce({
        ok: false,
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
      latencyMs: 128,
      status: 200,
      message: '连接成功，已获取模型列表',
    })
    await waitFor(() => {
      expect(within(firstCard).getByRole('status').textContent).toContain(en.testSuccessLabel)
    })
    expect(within(firstCard).getByRole('status').textContent).toContain('128 ms')
    expect(within(firstCard).getByRole('status').textContent).toContain('连接成功，已获取模型列表')

    // Test second connection -> actionable HTTP error with latency.
    fireEvent.click(within(secondCard).getByRole('button', { name: en.actionTest }))
    await waitFor(() => {
      expect(within(secondCard).getByRole('alert').textContent).toContain(en.testErrorLabel)
    })
    expect(within(secondCard).getByRole('alert').textContent).toContain('HTTP 401，认证失败，请检查 API 密钥及权限')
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
        upsert: vi.fn(),
        removeConnection,
        test: vi.fn(async () => ({ ok: true, value: { ok: true, latencyMs: 50, message: 'ok' } })),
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
