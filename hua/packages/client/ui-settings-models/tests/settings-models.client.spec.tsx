// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { ModelKeySchema } from '@hua/contracts'
import type { ConnectionSettingsView } from '@hua/connections/types'
import type { ModelInfo } from '@hua/generation/types'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HUA_MODELS_SETTINGS_SECTION_ID,
  ModelsSettingsSection,
  apply,
  en,
  zh,
  type ModelsSettingsActions,
  type ModelsSettingsLocaleKey,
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

function createActions(overrides: Partial<ModelsSettingsActions> = {}): ModelsSettingsActions {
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
    ...overrides,
  }
}

describe('ModelsSettingsSection', () => {
  it('renders loading state before data resolves and transitions to ready', async () => {
    let resolveModels!: (value: readonly ModelInfo[]) => void
    const listModels = vi.fn(() => new Promise<readonly ModelInfo[]>(resolve => { resolveModels = resolve }))
    const actions = createActions({ listModels })

    render(<ModelsSettingsSection actions={actions} t={translateEn} />)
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

    render(<ModelsSettingsSection actions={actions} t={translateEn} />)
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

    render(<ModelsSettingsSection actions={actions} t={translateEn} />)
    expect(await screen.findByText(en.connectionsEmptyTitle)).toBeTruthy()
    expect(screen.getByText(en.catalogEmptyTitle)).toBeTruthy()
  })

  it('filters catalog and connections by capability tab and search query', async () => {
    const actions = createActions()
    render(<ModelsSettingsSection actions={actions} t={translateEn} />)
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
    render(<ModelsSettingsSection actions={actions} t={translateEn} />)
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

  it('toggles unmasked connections directly and prompts for Base URL on masked connections', async () => {
    const actions = createActions()
    render(<ModelsSettingsSection actions={actions} t={translateEn} />)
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
    render(<ModelsSettingsSection actions={actions} t={translateEn} />)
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
    render(<ModelsSettingsSection actions={actions} t={translateEn} />)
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

  it('provides complete zh/en locale dictionaries and renders Chinese copy', async () => {
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    const actions = createActions()
    render(<ModelsSettingsSection actions={actions} t={translateZh} />)
    expect(await screen.findByText(zh.title)).toBeTruthy()
    expect(screen.getByText(zh.sectionConnectionsTitle)).toBeTruthy()
    expect(screen.getByText(zh.sectionCatalogTitle)).toBeTruthy()
  })
})

describe('plugin apply', () => {
  it('mounts connections and generation remotes and registers the hua-models settings section', async () => {
    const ctx = new Context()
    const mount = vi.fn(async () => vi.fn(async () => {}))
    const registerLocale = vi.fn(() => () => {})
    const registerSlot = vi.fn(() => () => {})

    ctx.provide('remote', {
      $mount: mount,
      connections: {
        list: vi.fn(async () => ({ ok: true, value: sampleConnections })),
        upsert: vi.fn(),
        remove: vi.fn(),
      },
      generation: {
        models: vi.fn(async () => ({ ok: true, value: sampleModels })),
      },
    } as never)
    ctx.provide('remote.connections', {} as never)
    ctx.provide('remote.generation', {} as never)
    ctx.provide('locale', {
      register: registerLocale,
      bind: () => (key: ModelsSettingsLocaleKey) => en[key],
    } as never)
    ctx.provide('slots', {
      inject: (_name: string, fn: () => () => void) => fn(),
      register: registerSlot,
    } as never)

    const dispose = await apply(ctx)
    expect(mount).toHaveBeenCalledTimes(2)
    expect(registerLocale).toHaveBeenCalledWith('settings.huaModels', { en, zh })
    expect(registerSlot).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'settings.section',
        id: HUA_MODELS_SETTINGS_SECTION_ID,
      }),
      ModelsSettingsSection,
    )

    await dispose()
    await ctx.fiber.dispose()
  })
})
