/** Translate BYOK records into routes owned by the Host's pi-ai adapter. */

import type { PiAiProviderProfile, PiAiProviderRegistration, PiAiProviders } from '@deepseek-ai/dsh-llm-pi-ai'
import { isCredentialRefName } from '@deepseek-ai/dsh-credentials'
import { GenerationError } from '@hua/generation'
import type { ConnectionId } from '@hua/ids'
import type { ConnectionRecord } from './index.ts'
import { findBuiltInChatModelForConnection } from './llm-pricing.ts'
import { chatConnectionModels } from './vendors.ts'
import { allowedByokUrl } from './byok.ts'

/** Resolve a connection format to a protocol supported by pi-ai. */
export function protocol(format: string) {
  switch (format) {
    case 'openai':
    case 'openai-compatible':
    case 'openai-completions': return 'openai-completions'
    case 'openai-responses': return 'openai-responses'
    case 'anthropic':
    case 'anthropic-messages': return 'anthropic-messages'
    case 'google':
    case 'google-genai':
    case 'google-generative-ai': return 'google-generative-ai'
    default: return undefined
  }
}

/** Keep API version paths on OpenAI and Google gateways. Anthropic adds its own /v1. */
export function endpoint(baseUrl: string, api: string): string {
  if (!allowedByokUrl(baseUrl)) {
    throw new GenerationError('Use HTTPS or a local endpoint without embedded credentials, query or fragment', 'HUA_GEN_INVALID_CONFIG')
  }
  const base = new URL(baseUrl).href.replace(/\/+$/, '')
  return api === 'anthropic-messages' ? base.replace(/\/v1$/, '') : base
}

/** One registration per connection, including multiple accounts at the same upstream. */
export class LlmRoutes {
  readonly #routes = new Map<ConnectionId, PiAiProviderRegistration>()
  #providers: PiAiProviders | undefined

  /** Validate a BYOK LLM record before persisting credentials or connection state. */
  static validate(record: ConnectionRecord): PiAiProviderProfile | undefined {
    if (!record.enabled || record.kind !== 'llm' || record.source !== 'byok') return undefined
    const api = protocol(record.format)
    if (!api) throw new GenerationError('Unsupported LLM protocol', 'HUA_GEN_UNSUPPORTED')
    const models = chatConnectionModels(record)
    if (!record.secretRef || !isCredentialRefName(record.secretRef) || !models.length) {
      throw new GenerationError('Provide a credential reference and at least one model', 'HUA_GEN_INVALID_CONFIG')
    }
    return {
      api,
      apiKeyEnv: record.secretRef,
      baseURL: endpoint(record.baseUrl, api),
      displayName: record.upstream,
      models: models.map(model => {
        const catalog = findBuiltInChatModelForConnection(record, model)
        if (!catalog) {
          const name = record.chatModelNames?.[model]
          return {
            id: model,
            ...(typeof name === 'string' && { name }),
            ...(record.visionModels?.includes(model) && { input: ['text', 'image'] as ('text' | 'image')[] }),
          }
        }
        return {
          id: model,
          name: catalog.name,
          contextWindow: catalog.contextWindow,
          input: [...catalog.input],
        }
      }),
    }
  }

  /** Unpublish the live routes while retaining the adapter binding. */
  clear(): void {
    for (const dispose of this.#routes.values()) dispose()
    this.#routes.clear()
  }

  /** Republish existing connections when the adapter or credential service mounts. */
  bind(providers: PiAiProviders, records: readonly ConnectionRecord[], source: ConnectionRecord['source']): () => void {
    this.#providers = providers
    const unbind = (): void => {
      this.#providers = undefined
      this.clear()
    }
    try {
      this.publish(records, source)
    } catch (error) {
      unbind()
      throw error
    }
    return unbind
  }

  /** Publish saved records for the selected LLM source. */
  publish(records: readonly ConnectionRecord[], source: ConnectionRecord['source']): void {
    for (const record of records) this.update(source, record.id, record)
  }

  /** Validate before committing the selector change and publish only for the BYOK selection. */
  update(source: ConnectionRecord['source'], id: ConnectionId, record?: ConnectionRecord): void {
    const route = this.#routes.get(id)
    const profile = record && LlmRoutes.validate(record)
    if (source !== 'byok' || !profile) {
      route?.()
      this.#routes.delete(id)
      return
    }
    if (route) route.replace(profile)
    else if (this.#providers) this.#routes.set(id, this.#providers.register(`hua-${id}`, profile))
  }
}
