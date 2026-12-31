/** Public Remote API types for connections and chat model pricing. */
export { endpointIssue, endpointOperations, suggestedQueryEndpoint, type EndpointRules, type EndpointOperation, type ProviderEndpoints } from './endpoints.ts'
/** 内置厂商插件条目的 patch ID 前缀。 */
export const BUILT_IN_VENDOR_PREFIX = 'hua-generation-vendor-'

export type { PluginSetting } from './plugin-settings.ts'
export type {
  ChatModelLimitDefaults,
  ChatProbeInput,
  ChatProbeResult,
  RelayMatch, RelayProbeInput, RelayProbeResult,
  ChatModelPriceEntry,
  ConnectionChannel,
  ConnectionHealth,
  ConnectionHealthUpdate,
  ConnectionInput,
  ConnectionKind,
  ConnectionRecord,
  ConnectionSettingsView,
  ConnectionSourceChangedEvent,
  ConnectionTestOutcome,
  ConnectionTestResult,
  ConnectionVendorView,
  LlmCurrency,
  LlmModelPriceInput,
  LlmModelPriceRates,
  LlmModelPriceRecord,
  LlmModelPriceView,
  LlmModelPricingErrorCode,
  ResolvedChatModelLimits,
  ResolvedChatModelRoute,
  VendorModelView,
  VendorOfferView,
  VendorPluginView,
} from './index.ts'

/** Model identifiers can include a provider prefix and version, but never URL traversal or query syntax. */
export function validChatId(id: string): boolean {
  return id.length <= 200 && /^[^\s?#%\\\p{Cc}]+$/u.test(id)
    && id.split('/').every(part => part !== '.' && part !== '..' && part !== '')
}
