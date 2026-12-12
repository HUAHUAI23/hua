/**
 * What each AI provider looks like in settings: its name and what it serves. Where its keys come
 * from — the provider itself or a relay — is the upstream (渠道), see `ai-upstreams.ts`.
 * The account connection dialog, the saved-connection list and the administration console read
 * these tables instead of branching on provider ids, so a new provider is added here once.
 */
import type { AiCapability, AiCredentialProvider } from '@mina/contracts/modules/ai-credentials'
import type { SystemProvider } from '@mina/contracts/modules/admin'
import { integratedMediaModels } from '@mina/contracts/modules/tasks/model-display-names'

import type { ModelChoice } from './model-choice-picker'

/** Product names stay untranslated; they are what the user signed up with. */
export const aiProviderNames: Record<AiCredentialProvider, string> = {
  google: 'Google AI Studio',
  volcengine: 'Volcengine · 火山方舟',
  openai: 'OpenAI',
  openai_compatible: 'OpenAI compatible',
}

export const aiProviderShortNames: Record<AiCredentialProvider, string> = {
  google: 'Google',
  volcengine: 'Volcengine',
  openai: 'OpenAI',
  openai_compatible: 'OpenAI compatible',
}

/** The model families a provider brings, shown under its name in pickers. */
export const aiProviderModelHints: Record<AiCredentialProvider, string> = {
  google: 'Gemini · Veo',
  volcengine: 'Seedream · Seedance',
  openai: 'GPT Image',
  openai_compatible: 'OpenAI / DeepSeek / …',
}

const capabilityProviders: Record<AiCapability, readonly AiCredentialProvider[]> = {
  image: ['google', 'volcengine', 'openai'],
  video: ['google', 'volcengine'],
  llm: ['openai_compatible'],
}

/** Providers a personal connection can use for one capability, in picker order. */
export const aiCredentialProvidersFor = (capability: AiCapability): readonly AiCredentialProvider[] =>
  capabilityProviders[capability]

/**
 * Providers whose relays may rename models — every media provider. Their connections carry a
 * platform-id → upstream-name map, applied when a task is sent.
 */
export const aiProviderSupportsModelAliases = (provider: AiCredentialProvider | SystemProvider): boolean =>
  provider === 'volcengine' || provider === 'openai' || provider === 'google'

/**
 * The platform models a provider offers for one capability, by the same short names the canvas
 * shows. Settings pickers list these instead of asking people to type platform model ids.
 */
export const mediaModelChoices = (provider: string, capability: AiCapability | 'image' | 'video'): ModelChoice[] =>
  capability === 'llm' ? [] : integratedMediaModels(provider, capability).map((item) => ({ label: item.displayName, value: item.model }))

/** The name a platform model id is shown under: its short name when it is an integrated model. */
export const modelDisplayName = (provider: string, model: string): string =>
  integratedMediaModels(provider).find((item) => item.model === model)?.displayName ?? model
