/** Pure domain logic for model catalog grouping and BYOK connection form validation. */

import type { ConnectionKind, ConnectionSettingsView } from '@hua/connections/types'
import type { ModelInfo } from '@hua/generation/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'

/** Filter tab values for the model catalog and connection lists. */
export type CapabilityFilter = 'all' | ConnectionKind

/** All supported connection capability kinds in display order. */
export const CONNECTION_KINDS: readonly ConnectionKind[] = ['llm', 'image', 'video', 'audio']

/** Format option displayed in the connection form. */
export interface FormatPreset {
  readonly value: string
  readonly label: string
  readonly defaultBaseUrl: string
}

/** Built-in provider format presets per capability kind. */
export const FORMAT_PRESETS: Readonly<Record<ConnectionKind, readonly FormatPreset[]>> = {
  llm: [
    { value: 'openai-compatible', label: 'OpenAI Compatible (Chat Completions)', defaultBaseUrl: 'https://api.openai.com/v1' },
    { value: 'openai-responses', label: 'OpenAI Responses', defaultBaseUrl: 'https://api.openai.com/v1' },
    { value: 'anthropic', label: 'Anthropic Messages', defaultBaseUrl: 'https://api.anthropic.com' },
    { value: 'google', label: 'Google Generative AI', defaultBaseUrl: 'https://generativelanguage.googleapis.com' },
  ],
  image: [
    { value: 'openai-images', label: 'OpenAI Images', defaultBaseUrl: 'https://api.openai.com/v1' },
    { value: 'volcengine-ark', label: 'Volcengine Ark (Seedream)', defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
    { value: 'google-genai', label: 'Google GenAI (Imagen / Gemini)', defaultBaseUrl: 'https://generativelanguage.googleapis.com' },
  ],
  video: [
    { value: 'volcengine-ark', label: 'Volcengine Ark (Seedance)', defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
    { value: 'google-genai', label: 'Google GenAI (Veo)', defaultBaseUrl: 'https://generativelanguage.googleapis.com' },
  ],
  audio: [
    { value: 'openai-compatible', label: 'OpenAI Compatible', defaultBaseUrl: 'https://api.openai.com/v1' },
  ],
}

/** Unified model row combining registered media catalog specs and BYOK LLM models. */
export interface CatalogModelEntry {
  readonly id: string
  readonly kind: ConnectionKind
  readonly displayName: string
  readonly description?: string
  readonly apiFormats: readonly string[]
  readonly pricing?: ModelInfo['pricing']
  readonly capabilities?: ModelInfo['capabilities']
  readonly enabledByokConnections: number
  readonly totalByokConnections: number
  readonly upstreams: readonly string[]
}

/** Raw controlled values held by the connection CRUD form. */
export interface ConnectionFormValues {
  readonly id?: string
  readonly kind: ConnectionKind
  readonly upstream: string
  readonly format: string
  readonly baseUrl: string
  readonly secret: string
  readonly modelsText: string
  readonly weight: string
  readonly enabled: boolean
}

/** Field-level localized validation error keys. */
export interface ConnectionFormErrors {
  readonly upstream?: ModelsSettingsLocaleKey
  readonly format?: ModelsSettingsLocaleKey
  readonly baseUrl?: ModelsSettingsLocaleKey
  readonly secret?: ModelsSettingsLocaleKey
  readonly models?: ModelsSettingsLocaleKey
  readonly weight?: ModelsSettingsLocaleKey
}

/** Payload sent to the Host `connections.upsert` Remote endpoint. */
export interface ConnectionUpsertPayload {
  readonly id?: string
  readonly kind: ConnectionKind
  readonly source: 'byok'
  readonly upstream: string
  readonly format: string
  readonly baseUrl: string
  readonly models: readonly string[]
  readonly weight: number
  readonly enabled: boolean
  readonly secret?: string
}

/** Result of validating {@link ConnectionFormValues}. */
export type ConnectionFormValidationResult =
  | { readonly ok: true; readonly payload: ConnectionUpsertPayload }
  | { readonly ok: false; readonly errors: ConnectionFormErrors }

const MASKED_BASE_URL_RE = /^https?:\/\/•+$/u
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Detect whether a Base URL string is a Host-masked placeholder such as `https://••••`.
 * @param value - Base URL string from a connection view or input field.
 * @returns True when the string matches the masked placeholder pattern.
 */
export function isMaskedBaseUrl(value: string): boolean {
  return MASKED_BASE_URL_RE.test(value.trim())
}

/**
 * Parse a comma- or newline-delimited list of model identifiers into deduplicated trimmed strings.
 * @param text - Raw user text input.
 * @returns Ordered unique non-empty model identifiers.
 */
export function parseModelsText(text: string): readonly string[] {
  const seen = new Set<string>()
  const models: string[] = []
  for (const part of text.split(/[\n,]/u)) {
    const trimmed = part.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    models.push(trimmed)
  }
  return models
}

/**
 * Toggle one model identifier inside a comma/newline-separated textarea value.
 * @param text - Current raw models text.
 * @param modelId - Model identifier to add or remove.
 * @returns Updated newline-separated models text.
 */
export function toggleModelInText(text: string, modelId: string): string {
  const current = parseModelsText(text)
  if (current.includes(modelId)) {
    return current.filter(item => item !== modelId).join('\n')
  }
  return [...current, modelId].join('\n')
}

/**
 * Create initial form values for creating a new connection or editing an existing one.
 * @param connection - Existing connection view when editing; omitted when creating.
 * @param defaultKind - Initial capability kind for new connections.
 * @param rememberedBaseUrl - Optional session-local unmasked Base URL if previously entered.
 * @param enabledOverride - Optional enabled state override (e.g., when toggling a masked connection).
 * @returns Controlled initial form values.
 */
export function createInitialFormValues(
  connection?: ConnectionSettingsView,
  defaultKind: ConnectionKind = 'image',
  rememberedBaseUrl?: string,
  enabledOverride?: boolean,
): ConnectionFormValues {
  if (!connection) {
    const firstPreset = FORMAT_PRESETS[defaultKind][0]
    return {
      kind: defaultKind,
      upstream: '',
      format: firstPreset?.value ?? 'openai-compatible',
      baseUrl: firstPreset?.defaultBaseUrl ?? '',
      secret: '',
      modelsText: '',
      weight: '1',
      enabled: true,
    }
  }
  const baseUrl = rememberedBaseUrl ?? (isMaskedBaseUrl(connection.baseUrl) ? '' : connection.baseUrl)
  return {
    id: connection.id,
    kind: connection.kind,
    upstream: connection.upstream,
    format: connection.format,
    baseUrl,
    secret: '',
    modelsText: connection.models.join('\n'),
    weight: String(connection.weight),
    enabled: enabledOverride ?? connection.enabled,
  }
}

/**
 * Validate BYOK connection form inputs against the Host `ConnectionSettingsInputSchema` rules.
 * @param values - Current controlled form values.
 * @param options - Editing context (whether creating or editing an existing connection).
 * @returns Either a validated upsert payload or field-level localized error keys.
 */
export function validateConnectionForm(
  values: ConnectionFormValues,
  options: { readonly isEditing: boolean; readonly hasSavedCredential: boolean },
): ConnectionFormValidationResult {
  const errors: {
    upstream?: ModelsSettingsLocaleKey
    format?: ModelsSettingsLocaleKey
    baseUrl?: ModelsSettingsLocaleKey
    secret?: ModelsSettingsLocaleKey
    models?: ModelsSettingsLocaleKey
    weight?: ModelsSettingsLocaleKey
  } = {}

  const upstream = values.upstream.trim()
  if (!upstream) errors.upstream = 'errorUpstreamRequired'
  else if (upstream.length > 200) errors.upstream = 'errorUpstreamTooLong'

  const format = values.format.trim()
  if (!format) errors.format = 'errorFormatRequired'
  else if (format.length > 100) errors.format = 'errorFormatTooLong'

  const baseUrl = values.baseUrl.trim()
  if (!baseUrl) {
    errors.baseUrl = 'errorBaseUrlRequired'
  } else if (isMaskedBaseUrl(baseUrl)) {
    errors.baseUrl = 'errorBaseUrlMasked'
  } else {
    const parsed = URL.parse(baseUrl)
    const validScheme = parsed !== null && (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    const cleanUrl = parsed !== null && !/[?#]/u.test(baseUrl) && !parsed.username && !parsed.password
    if (!validScheme || !cleanUrl) {
      errors.baseUrl = 'errorBaseUrlInvalid'
    } else if (values.kind === 'llm' && parsed.protocol !== 'https:' && !LOOPBACK_HOSTS.has(parsed.hostname)) {
      errors.baseUrl = 'errorBaseUrlHttpsRequired'
    }
  }

  const secret = values.secret.trim()
  if (!options.isEditing && !secret) {
    errors.secret = 'errorSecretRequired'
  } else if (options.isEditing && values.kind === 'llm' && values.enabled && !options.hasSavedCredential && !secret) {
    errors.secret = 'errorSecretRequired'
  }

  const models = parseModelsText(values.modelsText)
  if (models.length === 0) {
    errors.models = 'errorModelsRequired'
  } else if (models.length > 1_000) {
    errors.models = 'errorModelsTooMany'
  } else if (models.some(entry => entry.length > 200)) {
    errors.models = 'errorModelEntryTooLong'
  }

  const weightText = values.weight.trim()
  const weight = Number(weightText)
  if (!weightText || !Number.isInteger(weight) || weight < 1 || weight > 1_000) {
    errors.weight = 'errorWeightInvalid'
  }

  if (Object.keys(errors).length > 0) {
    return { ok: false, errors }
  }

  return {
    ok: true,
    payload: {
      ...(values.id === undefined ? {} : { id: values.id }),
      kind: values.kind,
      source: 'byok',
      upstream,
      format,
      baseUrl,
      models,
      weight,
      enabled: values.enabled,
      ...(secret ? { secret } : {}),
    },
  }
}

/**
 * Build the combined model catalog from registered generation models and BYOK LLM connections.
 * @param generationModels - Registered image, video, and audio models from `generation.models`.
 * @param connections - Saved user connections from `connections.list`.
 * @returns Sorted unified catalog entries with BYOK connection coverage counts.
 */
export function buildCatalogEntries(
  generationModels: readonly ModelInfo[],
  connections: readonly ConnectionSettingsView[],
): readonly CatalogModelEntry[] {
  const byokConnections = connections.filter(connection => connection.source === 'byok')
  const entries: CatalogModelEntry[] = []

  // Derive LLM catalog entries from registered LLM connections.
  const llmMap = new Map<string, {
    formats: Set<string>
    upstreams: Set<string>
    enabled: number
    total: number
  }>()
  for (const connection of byokConnections) {
    if (connection.kind !== 'llm') continue
    for (const modelId of connection.models) {
      const bucket = llmMap.get(modelId) ?? {
        formats: new Set<string>(),
        upstreams: new Set<string>(),
        enabled: 0,
        total: 0,
      }
      bucket.formats.add(connection.format)
      bucket.upstreams.add(connection.upstream)
      bucket.total += 1
      if (connection.enabled) bucket.enabled += 1
      llmMap.set(modelId, bucket)
    }
  }
  for (const [modelId, bucket] of [...llmMap.entries()].sort(([left], [right]) => left.localeCompare(right))) {
    entries.push({
      id: modelId,
      kind: 'llm',
      displayName: modelId,
      apiFormats: [...bucket.formats].sort((left, right) => left.localeCompare(right)),
      enabledByokConnections: bucket.enabled,
      totalByokConnections: bucket.total,
      upstreams: [...bucket.upstreams].sort((left, right) => left.localeCompare(right)),
    })
  }

  // Append registered image / video / audio models with BYOK coverage counts.
  const sortedMedia = [...generationModels].sort((left, right) => {
    const kindDelta = CONNECTION_KINDS.indexOf(left.kind) - CONNECTION_KINDS.indexOf(right.kind)
    if (kindDelta !== 0) return kindDelta
    return String(left.key).localeCompare(String(right.key))
  })
  for (const model of sortedMedia) {
    const key = String(model.key)
    const matching = byokConnections.filter(
      connection => connection.kind === model.kind && connection.models.includes(key),
    )
    const upstreams = [...new Set(matching.map(connection => connection.upstream))].sort((left, right) => left.localeCompare(right))
    entries.push({
      id: key,
      kind: model.kind,
      displayName: model.displayName,
      ...(model.description === undefined ? {} : { description: model.description }),
      apiFormats: model.apiFormats,
      pricing: model.pricing,
      capabilities: model.capabilities,
      enabledByokConnections: matching.filter(connection => connection.enabled).length,
      totalByokConnections: matching.length,
      upstreams,
    })
  }

  return entries
}

/**
 * Filter catalog entries by capability tab and case-insensitive search query.
 * @param entries - Unified catalog entries.
 * @param filter - Selected capability tab.
 * @param query - User search input.
 * @returns Matching catalog entries.
 */
export function filterCatalogEntries(
  entries: readonly CatalogModelEntry[],
  filter: CapabilityFilter,
  query: string,
): readonly CatalogModelEntry[] {
  const normalizedQuery = query.trim().toLowerCase()
  return entries.filter(entry => {
    if (filter !== 'all' && entry.kind !== filter) return false
    if (!normalizedQuery) return true
    return entry.displayName.toLowerCase().includes(normalizedQuery)
      || entry.id.toLowerCase().includes(normalizedQuery)
      || entry.apiFormats.some(format => format.toLowerCase().includes(normalizedQuery))
      || entry.upstreams.some(upstream => upstream.toLowerCase().includes(normalizedQuery))
  })
}

/**
 * Filter connections by capability tab.
 * @param connections - Saved connection views.
 * @param filter - Selected capability tab.
 * @returns Matching connections sorted by kind, upstream, and id.
 */
export function filterConnections(
  connections: readonly ConnectionSettingsView[],
  filter: CapabilityFilter,
): readonly ConnectionSettingsView[] {
  return connections
    .filter(connection => filter === 'all' || connection.kind === filter)
    .sort((left, right) => {
      const kindDelta = CONNECTION_KINDS.indexOf(left.kind) - CONNECTION_KINDS.indexOf(right.kind)
      if (kindDelta !== 0) return kindDelta
      const upstreamDelta = left.upstream.localeCompare(right.upstream)
      if (upstreamDelta !== 0) return upstreamDelta
      return left.id.localeCompare(right.id)
    })
}

/**
 * Map a Host error from `connections.upsert` to a localized message key.
 * @param error - Caught error value.
 * @returns Localized message key suitable for display in the form banner.
 */
export function mapUpsertErrorKey(error: unknown): ModelsSettingsLocaleKey {
  const message = error instanceof Error ? error.message : String(error)
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
  if (/changing the connection origin/i.test(message)) return 'errorSubmitOriginKeyRequired'
  if (code === 'HUA_GEN_UNSUPPORTED' || /Unsupported LLM protocol/i.test(message)) return 'errorSubmitUnsupportedFormat'
  if (code === 'HUA_GEN_INVALID_CONFIG') return 'errorSubmitInvalidConfig'
  if (code === 'HUA_KEYCHAIN_STORAGE_UNAVAILABLE' || code === 'HUA_KEYCHAIN_OPERATION_FAILED') return 'errorSubmitKeychainUnavailable'
  return 'errorSubmitGeneric'
}

/**
 * Return the localized label key for a connection capability kind.
 * @param kind - Connection capability kind.
 * @returns Locale key for the kind badge.
 */
export function kindLocaleKey(kind: ConnectionKind): ModelsSettingsLocaleKey {
  switch (kind) {
    case 'llm': return 'kindLlm'
    case 'image': return 'kindImage'
    case 'video': return 'kindVideo'
    case 'audio': return 'kindAudio'
  }
}
