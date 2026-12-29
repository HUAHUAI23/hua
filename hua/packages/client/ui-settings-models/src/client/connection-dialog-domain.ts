/** Draft, defaults, and validation of the connection dialog. Vendors, addresses, and models come from the Host's vendor list. */

import type {
  ConnectionChannel, ConnectionKind, ConnectionSettingsView, ConnectionVendorView, VendorModelView, VendorOfferView,
} from '@hua/connections/types'
import type { ConnectionUpsertPayload } from './connection-form-domain.ts'
import type { ModelsSettingsLocaleKey } from './locales.ts'

/** Uses a new connection can be added for, in picker order. */
export const NEW_CONNECTION_KINDS = ['llm', 'image', 'video'] as const satisfies readonly ConnectionKind[]

/** Format choice that follows the vendor and channel. */
export const AUTO_FORMAT = 'auto'
/** Format choice that takes the identifier from {@link ConnectionDraft.customFormat}. */
export const CUSTOM_FORMAT = 'custom'

/** Display names of API formats; an unlisted format shows its identifier. */
const FORMAT_NAMES: Readonly<Record<string, string>> = {
  'openai-compatible': 'OpenAI Chat Completions',
  'openai-responses': 'OpenAI Responses',
  'openai-images': 'OpenAI Images',
  anthropic: 'Anthropic Messages',
  google: 'Google Gemini',
  'google-genai': 'Google GenAI',
  'volcengine-ark': 'Volcengine Ark',
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Everything the dialog can change. Blank fields fall back to the vendor's defaults or, when editing, to the saved values. */
export interface ConnectionDraft {
  readonly kind: ConnectionKind
  /** Vendor id; empty until chosen or when a saved connection matches no vendor. */
  readonly vendor: string
  readonly channel: ConnectionChannel
  readonly secret: string
  /** Relay address. */
  readonly baseUrl: string
  readonly name: string
  /** {@link AUTO_FORMAT}, {@link CUSTOM_FORMAT}, or a format identifier. */
  readonly format: string
  readonly customFormat: string
  /** Allowed models; empty for every model of the vendor. */
  readonly models: readonly string[]
  readonly includeCatalog: boolean
  readonly chatModelNames: Readonly<Record<string, string>>
  readonly addition?: { id: string, name: string, vision: boolean } | undefined
  readonly visionModels: readonly string[]
  readonly aliases: Readonly<Record<string, string>>
  readonly weight: string
}

/** Localized problem per field; model names are keyed by model. */
export interface ConnectionDraftErrors {
  readonly secret?: ModelsSettingsLocaleKey
  readonly baseUrl?: ModelsSettingsLocaleKey
  readonly name?: ModelsSettingsLocaleKey
  readonly format?: ModelsSettingsLocaleKey
  readonly models?: ModelsSettingsLocaleKey
  readonly weight?: ModelsSettingsLocaleKey
  readonly aliases?: Readonly<Record<string, ModelsSettingsLocaleKey>>
}

/** What the dialog works on besides the draft. */
export interface ConnectionDraftContext {
  readonly vendors: readonly ConnectionVendorView[]
  /** The connection being edited; absent for a new one, also after its first save. */
  readonly connection?: ConnectionSettingsView | undefined
  /** Id given to a new connection by its first save. */
  readonly savedId?: string | undefined
  /** Name used when the field is blank. */
  readonly defaultName: string
}

/**
 * List the vendors that offer one use.
 * @param vendors - Vendor list from the Host.
 * @param kind - Connection use.
 * @returns Vendors in registry order.
 */
export function vendorsFor(vendors: readonly ConnectionVendorView[], kind: ConnectionKind): readonly ConnectionVendorView[] {
  return vendors.filter(vendor => vendor.offers.some(offer => offer.kind === kind))
}

/**
 * Find what the chosen vendor offers for the chosen use.
 * @param vendors - Vendor list from the Host.
 * @param draft - Use and vendor.
 * @returns The offer, or `undefined` when the vendor is unknown.
 */
export function draftOffer(
  vendors: readonly ConnectionVendorView[],
  draft: Pick<ConnectionDraft, 'kind' | 'vendor'>,
): VendorOfferView | undefined {
  return vendors.find(vendor => vendor.id === draft.vendor)?.offers.find(offer => offer.kind === draft.kind)
}

/**
 * Start a new connection for one use, with its first vendor and that vendor's own address when it has one.
 * @param vendors - Vendor list from the Host.
 * @param kind - Connection use.
 * @param vendor - Chosen vendor; defaults to the first one.
 * @returns Draft with every other field at its default.
 */
export function createDraft(
  vendors: readonly ConnectionVendorView[],
  kind: ConnectionKind,
  vendor = vendorsFor(vendors, kind)[0]?.id ?? '',
): ConnectionDraft {
  return {
    kind,
    vendor,
    channel: draftOffer(vendors, { kind, vendor })?.baseUrl === undefined ? 'relay' : 'official',
    secret: '',
    baseUrl: '',
    name: '',
    format: AUTO_FORMAT,
    customFormat: '',
    models: [],
    includeCatalog: kind === 'llm' && knowsModels(draftOffer(vendors, { kind, vendor })),
    chatModelNames: {},
    visionModels: [],
    aliases: {},
    weight: '1',
  }
}

/**
 * Load a saved connection for editing. The address and key stay blank because the Host never returns them.
 * @param vendors - Vendor list from the Host.
 * @param connection - Saved connection view.
 * @returns Draft holding the saved values.
 */
export function editDraft(vendors: readonly ConnectionVendorView[], connection: ConnectionSettingsView): ConnectionDraft {
  const vendor = connection.vendor ?? ''
  const channel = connection.channel ?? 'relay'
  const automatic = automaticFormat(draftOffer(vendors, { kind: connection.kind, vendor }), channel)
  const listed = formatChoices(vendors, connection.kind).includes(connection.format)
  return {
    kind: connection.kind,
    vendor,
    channel,
    secret: '',
    baseUrl: '',
    name: connection.upstream,
    format: connection.format === automatic ? AUTO_FORMAT : listed ? connection.format : CUSTOM_FORMAT,
    customFormat: connection.format === automatic || listed ? '' : connection.format,
    models: connection.models,
    includeCatalog: connection.kind === 'llm' && (connection.includeCatalog === true || connection.models.length === 0),
    chatModelNames: connection.chatModelNames ?? {},
    visionModels: connection.visionModels ?? [],
    aliases: connection.modelAliases ?? {},
    weight: String(connection.weight),
  }
}

function automaticFormat(offer: VendorOfferView | undefined, channel: ConnectionChannel): string {
  return (channel === 'relay' ? offer?.relayFormat : offer?.format) ?? ''
}

/**
 * List the API formats the vendors of one use speak.
 * @param vendors - Vendor list from the Host.
 * @param kind - Connection use.
 * @returns Distinct format identifiers.
 */
export function formatChoices(vendors: readonly ConnectionVendorView[], kind: ConnectionKind): readonly string[] {
  return [...new Set(vendors.flatMap(vendor => vendor.offers)
    .filter(offer => offer.kind === kind)
    .flatMap(offer => [offer.format, offer.relayFormat]))]
}

/**
 * Name an API format for display.
 * @param format - Format identifier.
 * @returns Product name of the format, or the identifier itself.
 */
export function formatName(format: string): string {
  return FORMAT_NAMES[format] ?? format
}

/**
 * Resolve the API format a draft uses.
 * @param offer - Offer of the chosen vendor.
 * @param draft - Channel and format choice.
 * @returns Format identifier; empty when none is known.
 */
export function draftFormat(
  offer: VendorOfferView | undefined,
  draft: Pick<ConnectionDraft, 'channel' | 'format' | 'customFormat'>,
): string {
  if (draft.format === CUSTOM_FORMAT) return draft.customFormat.trim()
  return draft.format === AUTO_FORMAT ? automaticFormat(offer, draft.channel) : draft.format
}

/**
 * List the models the picker offers, including saved ones the vendor list does not know.
 * @param offer - Offer of the chosen vendor.
 * @param models - Models chosen so far.
 * @returns Models in registry order, then the others.
 */
export function modelChoices(offer: VendorOfferView | undefined, models: readonly string[]): readonly VendorModelView[] {
  const known = offer?.models ?? []
  return [...known, ...models.filter(id => !known.some(model => model.id === id)).map(id => ({ id, name: id }))]
}

/**
 * Tell whether a value in the advanced settings differs from its default.
 * @param draft - Current draft.
 * @param offer - Offer of the chosen vendor.
 * @param savedName - Existing name retained when the name field is cleared during editing.
 * @returns Whether the collapsed section should be marked.
 */
export function isCustomized(draft: ConnectionDraft, offer: VendorOfferView | undefined, savedName?: string): boolean {
  const name = draft.name.trim()
  return (name !== '' && name !== savedName)
    || (draft.kind !== 'llm' && draft.models.length > 0 && knowsModels(offer))
    || Object.values(draft.aliases).some(name => name.trim() !== '')
    || draft.weight.trim() !== '1'
    || draft.format !== AUTO_FORMAT
}

/**
 * Tell whether the app knows the vendor's models, so that a connection may allow all of them.
 * @param offer - Offer of the chosen vendor.
 * @returns Whether the model list may stay empty.
 */
export function knowsModels(offer: VendorOfferView | undefined): boolean {
  return offer !== undefined && offer.models.length > 0
}

/**
 * Tell whether closing the dialog would lose input. The use, vendor, and channel alone are quick to choose again.
 * @param draft - Current draft.
 * @param saved - Draft as it was opened or last saved.
 * @returns Whether any typed or picked value differs.
 */
export function isDraftDirty(draft: ConnectionDraft, saved: ConnectionDraft): boolean {
  const input = ({ kind: _kind, vendor: _vendor, channel: _channel, ...fields }: ConnectionDraft): string => JSON.stringify(fields)
  return input(draft) !== input(saved)
}

/**
 * Pick a name no other connection has.
 * @param name - Preferred name.
 * @param taken - Names of the other connections.
 * @returns The name, numbered when it is taken.
 */
export function uniqueName(name: string, taken: readonly string[]): string {
  let next = name
  for (let count = 2; taken.includes(next); count++) next = `${name} ${count}`
  return next
}

/**
 * Read the host of an address while it is being typed.
 * @param address - Address field value.
 * @returns Host name, or an empty string while the address is incomplete.
 */
export function addressHost(address: string): string {
  return URL.parse(address.trim())?.hostname ?? ''
}

function addressError(address: string): ModelsSettingsLocaleKey | undefined {
  const url = URL.parse(address)
  if (!url || !['http:', 'https:'].includes(url.protocol) || /[?#\s]/u.test(address) || url.username || url.password) {
    return 'errorBaseUrlInvalid'
  }
  if (url.protocol === 'https:') return undefined
  return LOOPBACK_HOSTS.has(url.hostname) ? undefined : 'errorBaseUrlHttpsOrLocal'
}

/**
 * Check a draft and build the request that saves it.
 * @param draft - Current draft.
 * @param context - Vendor list, edited connection, and default name.
 * @returns The upsert payload, or the problems by field.
 */
export function validateDraft(draft: ConnectionDraft, context: ConnectionDraftContext):
  | { readonly ok: true; readonly payload: ConnectionUpsertPayload }
  | { readonly ok: false; readonly errors: ConnectionDraftErrors } {
  const { connection } = context
  const offer = draftOffer(context.vendors, draft)
  const secret = draft.secret.trim()
  const address = draft.channel === 'relay' ? draft.baseUrl.trim() : ''
  const name = draft.name.trim() || context.defaultName
  const format = draftFormat(offer, draft)
  const weight = Number(draft.weight.trim() || Number.NaN)

  const secretError = ((): ModelsSettingsLocaleKey | undefined => {
    if (secret) return /^[!-~]+$/u.test(secret) ? undefined : 'errorSecretInvalid'
    if (!connection) return 'errorSecretRequired'
    if (address) return 'errorSecretForNewAddress'
    return connection.credentialConfigured || !connection.enabled ? undefined : 'errorSecretRequired'
  })()
  const baseUrlError = address
    ? addressError(address)
    : draft.channel === 'relay' && !connection ? 'errorBaseUrlRequired' : undefined
  const modelsError: ModelsSettingsLocaleKey | undefined = draft.models.length === 0 && (!knowsModels(offer) || (draft.kind === 'llm' && !draft.includeCatalog)) ? 'errorModelsRequired'
    : draft.models.length > 1_000 ? 'errorModelsTooMany' : undefined

  const aliasErrors: Record<string, ModelsSettingsLocaleKey> = {}
  const aliases: Record<string, string> = {}
  if (draft.kind !== 'llm') {
    for (const [model, value] of Object.entries(draft.aliases)) {
      const alias = value.trim()
      if (!alias || (draft.models.length > 0 && !draft.models.includes(model))) continue
      if (/\s/u.test(alias) || alias.length > 200) aliasErrors[model] = 'errorAliasInvalid'
      else aliases[model] = alias
    }
  }

  const errors: ConnectionDraftErrors = {
    ...(secretError ? { secret: secretError } : {}),
    ...(baseUrlError ? { baseUrl: baseUrlError } : {}),
    ...(name.length > 200 ? { name: 'errorNameTooLong' as const } : {}),
    ...(!format ? { format: 'errorFormatRequired' as const } : format.length > 100 ? { format: 'errorFormatTooLong' as const } : {}),
    ...(modelsError ? { models: modelsError } : {}),
    ...(Number.isInteger(weight) && weight >= 1 && weight <= 1_000 ? {} : { weight: 'errorWeightInvalid' as const }),
    ...(Object.keys(aliasErrors).length > 0 ? { aliases: aliasErrors } : {}),
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors }

  // A saved connection keeps its address unless another one is typed.
  const baseUrl = address || (connection ? undefined : offer?.baseUrl)
  const id = connection?.id ?? context.savedId
  return {
    ok: true,
    payload: {
      ...(id === undefined ? {} : { id }),
      kind: draft.kind,
      source: 'byok',
      upstream: name,
      format,
      ...(baseUrl === undefined ? {} : { baseUrl }),
      ...(draft.vendor ? { vendor: draft.vendor } : {}),
      models: draft.models,
      ...(draft.includeCatalog && draft.models.length > 0 && { includeCatalog: true }),
      ...(Object.keys(draft.chatModelNames).length > 0 && { chatModelNames: draft.chatModelNames }),
      ...(draft.visionModels.length > 0 && { visionModels: draft.visionModels }),
      ...(Object.keys(aliases).length > 0 ? { modelAliases: aliases } : {}),
      weight,
      enabled: connection?.enabled ?? true,
      ...(secret ? { secret } : {}),
    },
  }
}

/**
 * Tell whether a problem sits inside the collapsed advanced settings.
 * @param errors - Problems by field.
 * @param offer - Offer of the chosen vendor; without known models the model list is outside.
 * @returns Whether the section must open.
 */
export function hasAdvancedError(errors: ConnectionDraftErrors, offer: VendorOfferView | undefined): boolean {
  return Boolean(errors.name ?? errors.weight ?? errors.format ?? errors.aliases ?? (offer?.kind !== 'llm' && knowsModels(offer) ? errors.models : undefined))
}
