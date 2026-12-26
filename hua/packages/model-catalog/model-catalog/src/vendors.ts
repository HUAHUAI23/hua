/** Vendors a person can connect with their own key: what each one serves, where it answers and where its keys are made. */

/** What a connection is used for. */
export type VendorUse = 'llm' | 'image' | 'video' | 'audio'

/** One use of a vendor. */
export interface VendorOffer {
  /** API format of the vendor's own address. */
  readonly format: string
  /** API format most relays of this vendor speak, when it differs from {@link format}. */
  readonly relayFormat?: string
  /** Model families, shown under the vendor name. */
  readonly families: string
  /** Official address. Absent for a chat vendor whose address comes from the built-in chat catalog, and for a relay-only vendor. */
  readonly baseUrl?: string
  /** Provider id in the built-in chat catalog, which supplies the chat models and the official address. */
  readonly chatCatalog?: string
}

/**
 * One vendor. For image and video, `id` is also the second segment of its model keys
 * (`image/<id>/<model>`), which is how a connection without a model list finds every model it serves.
 */
export interface ConnectionVendor {
  readonly id: string
  /** Product name, never translated. */
  readonly name: string
  /** Page where the vendor's keys are created. */
  readonly keyUrl?: string
  readonly offers: Readonly<Partial<Record<VendorUse, VendorOffer>>>
}

/** Chat services that speak the OpenAI format without being one of the named vendors. They have no official address. */
export const COMPATIBLE_VENDOR_ID = 'compatible'

/** Vendors in picker order. */
export const CONNECTION_VENDORS: readonly ConnectionVendor[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    keyUrl: 'https://platform.openai.com/api-keys',
    offers: {
      llm: { format: 'openai-responses', relayFormat: 'openai-compatible', families: 'GPT', chatCatalog: 'openai' },
      image: { format: 'openai-images', families: 'GPT Image', baseUrl: 'https://api.openai.com/v1' },
    },
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    keyUrl: 'https://console.anthropic.com/settings/keys',
    offers: { llm: { format: 'anthropic', families: 'Claude', chatCatalog: 'anthropic' } },
  },
  {
    id: 'google',
    name: 'Google AI Studio',
    keyUrl: 'https://aistudio.google.com/api-keys',
    offers: {
      llm: { format: 'google', families: 'Gemini', chatCatalog: 'google' },
      image: { format: 'google-genai', families: 'Gemini Image · Imagen', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
      video: { format: 'google-genai', families: 'Veo', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
    },
  },
  {
    id: 'volcengine',
    name: 'Volcengine · 火山方舟',
    keyUrl: 'https://console.volcengine.com/ark/apiKey',
    offers: {
      image: { format: 'volcengine-ark', families: 'Seedream', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
      video: { format: 'volcengine-ark', families: 'Seedance', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
    },
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    offers: { llm: { format: 'openai-compatible', families: 'DeepSeek', chatCatalog: 'deepseek' } },
  },
  {
    id: 'moonshot',
    name: 'Moonshot AI · 月之暗面',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    offers: { llm: { format: 'openai-compatible', families: 'Kimi', chatCatalog: 'moonshotai-cn' } },
  },
  {
    id: COMPATIBLE_VENDOR_ID,
    name: 'OpenAI compatible',
    offers: {
      llm: { format: 'openai-compatible', families: 'Qwen · GLM · Ollama …' },
      audio: { format: 'openai-compatible', families: 'TTS' },
    },
  },
]

/**
 * Find a vendor.
 * @param id - Vendor id stored on a connection.
 * @returns The vendor, or `undefined` for an absent or unknown id.
 */
export function findConnectionVendor(id: string | undefined): ConnectionVendor | undefined {
  return CONNECTION_VENDORS.find(vendor => vendor.id === id)
}
