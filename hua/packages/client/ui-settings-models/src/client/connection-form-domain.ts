/** Pure domain logic for model catalog grouping, connection lists, and saving connections. */

import type { ConnectionKind, ConnectionSettingsView, ConnectionVendorView } from '@hua/connections/types'
import type { ModelInfo } from '@hua/generation/types'
import type { ModelsSettingsLocaleKey } from './locales.ts'

/** Filter tab values for the model catalog and connection lists. */
export type CapabilityFilter = 'all' | ConnectionKind

/** All supported connection capability kinds in display order. */
export const CONNECTION_KINDS: readonly ConnectionKind[] = ['image', 'video', 'llm', 'audio']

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

/** Payload sent to the Host `connections.upsert` Remote endpoint. */
export interface ConnectionUpsertPayload {
  readonly id?: string
  readonly kind: ConnectionKind
  readonly source: 'byok'
  readonly upstream: string
  readonly format: string
  /** Omitted to keep the saved address. */
  readonly baseUrl?: string
  readonly endpoints?: NonNullable<ConnectionSettingsView['endpoints']>
  readonly vendor?: string
  /** Empty for every model of the vendor. */
  readonly models: readonly string[]
  readonly includeCatalog?: boolean
  readonly chatModelNames?: Readonly<Record<string, string>>
  readonly visionModels?: readonly string[]
  /** The relay's own model names by model key. */
  readonly modelAliases?: Readonly<Record<string, string>>
  readonly weight: number
  readonly enabled: boolean
  /** 与主能力共用服务、地址和密钥，在同一次保存中写入。 */
  readonly companion?: {
    readonly kind: 'image' | 'video'
    readonly enabled?: boolean
    readonly weight?: number
    readonly endpoints?: NonNullable<ConnectionSettingsView['endpoints']>
    readonly modelAliases?: Readonly<Record<string, string>>
    readonly format: string
    readonly models: readonly string[]
  }
  readonly secret?: string
  readonly settings?: Readonly<Record<string, string>>
  readonly secrets?: Readonly<Record<string, string>>
}

/**
 * List the models a saved connection serves.
 * @param connection - Saved connection view.
 * @param vendors - Vendor list from `connections.vendors`.
 * @returns Its own model list, or every model of its vendor when it lists none.
 */
export function connectionModels(
  connection: ConnectionSettingsView,
  vendors: readonly ConnectionVendorView[],
): readonly string[] {
  if (connection.models.length > 0 && !connection.includeCatalog) return connection.models
  const catalog = vendors.find(vendor => vendor.id === connection.vendor)?.offers
    .find(offer => offer.kind === connection.kind)?.models.map(model => model.id) ?? []
  return [...new Set([...catalog, ...connection.models])]
}

/**
 * Build the payload that enables or disables a saved connection and changes nothing else.
 * @param connection - Saved connection view.
 * @param enabled - New state.
 * @returns Upsert payload without an address or key, so the Host keeps both.
 */
export function toggleConnectionPayload(connection: ConnectionSettingsView, enabled: boolean): ConnectionUpsertPayload {
  return {
    id: connection.id,
    kind: connection.kind,
    source: 'byok',
    upstream: connection.upstream,
    format: connection.format,
    ...(connection.vendor === undefined ? {} : { vendor: connection.vendor }),
    models: connection.models,
    ...(connection.includeCatalog && { includeCatalog: true }),
    ...(connection.chatModelNames && { chatModelNames: connection.chatModelNames }),
    ...(connection.visionModels && { visionModels: connection.visionModels }),
    ...(connection.modelAliases === undefined ? {} : { modelAliases: connection.modelAliases }),
    weight: connection.weight,
    enabled,
  }
}

/**
 * Build the combined model catalog from registered generation models and BYOK LLM connections.
 * @param generationModels - Registered image, video, and audio models from `generation.models`.
 * @param connections - Saved user connections from `connections.list`.
 * @param vendors - Vendor list from `connections.vendors`.
 * @returns Sorted unified catalog entries with BYOK connection coverage counts.
 */
export function buildCatalogEntries(
  generationModels: readonly ModelInfo[],
  connections: readonly ConnectionSettingsView[],
  vendors: readonly ConnectionVendorView[],
): readonly CatalogModelEntry[] {
  const byokConnections = connections
    .filter(connection => connection.source === 'byok')
    .map(connection => ({ ...connection, models: connectionModels(connection, vendors) }))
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
 * @param error - 凭据操作或连接查询返回的 Host 错误。
 * @returns 可操作的凭据提示，其他错误由操作入口处理。
 */
export function credentialErrorKey(error: unknown): ModelsSettingsLocaleKey | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return
  switch (error.code) {
    case 'HUA_KEYCHAIN_DESKTOP_DIRECTORY': return 'errorDesktopDirectory'
    case 'HUA_KEYCHAIN_WEB_DIRECTORY': return 'errorWebDirectory'
    case 'HUA_KEYCHAIN_SETUP_REQUIRED': return 'errorCredentialSetup'
    case 'HUA_KEYCHAIN_DOCUMENT_INVALID':
    case 'HUA_KEYCHAIN_CIPHERTEXT_INVALID':
    case 'HUA_KEYCHAIN_RECOVERY_REQUIRED': return 'errorCredentialRecovery'
    case 'HUA_KEYCHAIN_STORAGE_UNAVAILABLE':
    case 'HUA_KEYCHAIN_OPERATION_FAILED': return 'errorSubmitKeychainUnavailable'
  }
}

/**
 * Map a Host error from `connections.upsert` to a localized message key.
 * @param error - Caught error value.
 * @returns Localized message key suitable for display in the connection dialog.
 */
export function mapUpsertErrorKey(error: unknown): ModelsSettingsLocaleKey {
  const message = error instanceof Error ? error.message : String(error)
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : undefined
  if (/changing the connection origin/i.test(message)) return 'errorSubmitOriginKeyRequired'
  if (code === 'HUA_GEN_UNSUPPORTED' || /Unsupported LLM protocol/i.test(message)) return 'errorSubmitUnsupportedFormat'
  if (code === 'HUA_CONNECTION_KEY_IN_PATH') return 'errorSubmitKeyInPath'
  if (code === 'HUA_GEN_INVALID_CONFIG') return 'errorSubmitInvalidConfig'
  return credentialErrorKey(error) ?? 'errorSubmitGeneric'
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

/**
 * Return the localized name of a use, as rows of the connection page call it.
 * @param kind - Connection capability kind.
 * @returns Locale key for the use.
 */
export function purposeLocaleKey(kind: ConnectionKind): ModelsSettingsLocaleKey {
  switch (kind) {
    case 'llm': return 'useLlm'
    case 'image': return 'purposeImage'
    case 'video': return 'purposeVideo'
    case 'audio': return 'useAudio'
  }
}

/**
 * Return the localized sentence saying what a use covers.
 * @param kind - Connection capability kind.
 * @returns Locale key for the sentence.
 */
export function purposeHintLocaleKey(kind: ConnectionKind): ModelsSettingsLocaleKey {
  switch (kind) {
    case 'llm': return 'useLlmDescription'
    case 'image': return 'useImageDescription'
    case 'video': return 'useVideoDescription'
    case 'audio': return 'useAudioDescription'
  }
}
