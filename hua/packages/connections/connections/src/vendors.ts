/** Vendor facts for connections: official addresses, the models a connection serves, and the Remote view of the vendor registry. */

import { CONNECTION_VENDORS, COMPATIBLE_VENDOR_ID, findConnectionVendor, type VendorOffer } from '@hua/model-catalog'
import type { PluginSetting } from './plugin-settings.ts'
import type { EndpointRules } from './endpoints.ts'
import type { GenerationVendors } from './generation-vendors.ts'
import type { ModelInfo } from '@hua/generation'
import type { ConnectionKind, ConnectionRecord } from './index.ts'
import { builtInChatProvider } from './llm-pricing.ts'

/** Where a connection's key comes from: the vendor itself, or a relay reselling it. */
export type ConnectionChannel = 'official' | 'relay'

/** One model a vendor offers for one use. */
export interface VendorModelView {
  /** Model id as stored on a connection. */
  readonly id: string
  readonly name: string
}

/** What a new connection of one vendor and use needs. */
export interface VendorOfferView {
  readonly settings?: readonly PluginSetting[]
  readonly endpoints?: EndpointRules
  readonly formatName?: string
  readonly kind: ConnectionKind
  readonly format: string
  /** API format most relays of this vendor speak. */
  readonly relayFormat: string
  /** Model families, shown under the vendor name. */
  readonly families: string
  /** Official address. Absent when the vendor can only be reached through an address the person enters. */
  readonly baseUrl?: string
  /** Every model of this offer. Empty when only the person knows which models the address serves. */
  readonly models: readonly VendorModelView[]
}

/** Remote view of one vendor. */
export interface ConnectionVendorView {
  readonly id: string
  readonly name: string
  readonly keyUrl?: string
  readonly icon?: string
  /** 生成服务的来源按宿主配置条目分组，插件只提供显示名和图标底色。 */
  readonly service?: {
    readonly group: ConnectionChannel
    readonly label?: { readonly zh: string; readonly en: string }
    readonly tone?: 'info' | 'success'
  }
  readonly canTest?: boolean
  readonly offers: readonly VendorOfferView[]
}

type VendorFields = Pick<ConnectionRecord, 'kind' | 'format' | 'baseUrl' | 'vendor'>

function officialBaseUrl(offer: VendorOffer): string | undefined {
  return offer.baseUrl ?? (offer.chatCatalog === undefined ? undefined : builtInChatProvider(offer.chatCatalog)?.baseUrl)
}

function chatModels(offer: VendorOffer | undefined): readonly VendorModelView[] {
  return offer?.chatCatalog === undefined ? [] : builtInChatProvider(offer.chatCatalog)?.models ?? []
}

function hostname(url: string | undefined): string | undefined {
  return url === undefined ? undefined : URL.parse(url)?.hostname.toLowerCase()
}

/**
 * Resolve the vendor of a connection. Records saved without one are matched by official host, then by API format.
 * @param record - Connection fields that identify the vendor.
 * @returns Registered vendor id, or `undefined` when nothing matches.
 */
export function connectionVendorId(record: VendorFields): string | undefined {
  if (record.vendor !== undefined) return record.vendor
  const host = hostname(record.baseUrl)
  const candidates = CONNECTION_VENDORS.filter(vendor => vendor.offers[record.kind] !== undefined)
  const offerOf = (vendor: typeof candidates[number]): VendorOffer | undefined => vendor.offers[record.kind]
  const official = candidates.find(vendor => {
    const offer = offerOf(vendor)
    return offer !== undefined && host !== undefined && hostname(officialBaseUrl(offer)) === host
  })
  if (official) return official.id
  // Many chat services share the same format, so the format alone does not name their vendor.
  const byFormat = candidates.find(vendor => vendor.id === COMPATIBLE_VENDOR_ID && offerOf(vendor)?.format === record.format)
    ?? candidates.find(vendor => offerOf(vendor)?.format === record.format)
  return byFormat?.id
}

/**
 * Tell whether a connection goes to its vendor's own address.
 * @param record - Connection fields that identify the vendor and address.
 * @param plugins - Current Host's generation vendors.
 * @returns `official` when the host is the vendor's, otherwise `relay`.
 */
export function connectionChannel(record: VendorFields, plugins?: GenerationVendors): ConnectionChannel {
  const registration = plugins?.resolve(record)
  if (registration?.protocol) return 'relay'
  const offer = (registration?.vendor ?? findConnectionVendor(connectionVendorId(record)))?.offers[record.kind]
  const official = offer && hostname(officialBaseUrl(offer))
  return official !== undefined && official === hostname(record.baseUrl) ? 'official' : 'relay'
}

/**
 * Tell whether a connection of this vendor may omit its model list.
 * @param kind - Connection use.
 * @param vendor - Vendor id, when known.
 * @returns Whether an empty list means every model of the vendor.
 */
export function vendorHasModels(kind: ConnectionKind, vendor: string | undefined): boolean {
  const offer = findConnectionVendor(vendor)?.offers[kind]
  if (!offer || vendor === COMPATIBLE_VENDOR_ID) return false
  return kind !== 'llm' || chatModels(offer).length > 0
}

/**
 * List the chat models of a connection.
 * @param record - Chat connection; an empty model list means every model of its vendor.
 * @returns Distinct model ids.
 */
export function chatConnectionModels(record: Pick<ConnectionRecord, 'models' | 'vendor' | 'includeCatalog'>): readonly string[] {
  if (record.models.length > 0 && !record.includeCatalog) return [...new Set(record.models)]
  const catalog = chatModels(findConnectionVendor(record.vendor)?.offers.llm).map(model => model.id)
  return [...new Set([...catalog, ...record.models])]
}

/**
 * Tell whether a connection serves a model.
 * @param record - Connection; an empty model list means every model of its vendor.
 * @param model - Chat model id, or generation model key.
 * @returns Whether requests for the model may use this connection.
 */
export function connectionServes(record: Pick<ConnectionRecord, 'kind' | 'models' | 'vendor' | 'includeCatalog'>, model: string): boolean {
  if (record.models.length > 0 && !record.includeCatalog) return record.models.includes(model)
  if (record.kind === 'llm') return chatConnectionModels(record).includes(model)
  return vendorHasModels(record.kind, record.vendor) && model.startsWith(`${record.kind}/${String(record.vendor)}/`)
}

function pluginDetails(plugin: ReturnType<GenerationVendors['get']>) {
  if (!plugin) return {}
  const { label, tone } = plugin.service ?? {}
  const group: ConnectionChannel = plugin.builtIn ? 'official' : 'relay'
  return {
    service: { group, ...(label && { label }), ...(tone && { tone }) },
    ...(plugin.icon && { icon: plugin.icon }), canTest: !!plugin.probe,
  }
}

/**
 * Build the vendor list for the connection form.
 * @param generationModels - Registered image, video and audio models.
 * @param plugins - Current Host's generation vendors.
 * @returns Vendors in picker order with addresses and models filled in.
 */
export function connectionVendorViews(generationModels: readonly ModelInfo[], plugins?: GenerationVendors): readonly ConnectionVendorView[] {
  return (plugins?.list() ?? CONNECTION_VENDORS).map(({ id, name, keyUrl, offers }) => ({
    ...pluginDetails(plugins?.get(id)),
    id,
    name,
    ...(keyUrl === undefined ? {} : { keyUrl }),
    offers: (['llm', 'image', 'video', 'audio'] as const).flatMap((kind): VendorOfferView[] => {
      const offer = offers[kind]
      if (!offer) return []
      const baseUrl = officialBaseUrl(offer)
      const settings = kind === 'llm' ? undefined : plugins?.get(id)?.settings
      const details = kind === 'llm' ? undefined : plugins?.get(id)?.offers[kind]
      return [{
        kind,
        ...(settings && { settings: structuredClone(settings) }),
        ...(details?.endpoints && { endpoints: details.endpoints }),
        ...(details?.formatName && { formatName: details.formatName }),
        format: offer.format,
        relayFormat: offer.relayFormat ?? offer.format,
        families: offer.families,
        ...(baseUrl === undefined ? {} : { baseUrl }),
        models: kind === 'llm'
          ? chatModels(offer)
          : generationModels
              .filter(model => model.kind === kind && (plugins?.get(id)?.keys.has(model.key) ?? String(model.key).startsWith(`${kind}/${id}/`)))
              .map(model => ({ id: String(model.key), name: model.displayName })),
      }]
    }),
  }))
}
