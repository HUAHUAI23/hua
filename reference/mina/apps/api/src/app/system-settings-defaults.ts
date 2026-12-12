import { SystemProviderConfigSchema, type SystemProvider, type SystemProviderConfig } from '@mina/contracts/modules/admin'
import { apiEnv } from '../config/env'
import type { PlatformChannel } from '../modules/ai-routing/platform-channel-directory'

/** Each provider's service settings as the environment declares them, until an administrator saves some. */
export function systemSettingsDefaults(env: typeof apiEnv = apiEnv): Record<SystemProvider, SystemProviderConfig> {
  const media = { timeoutMs: env.providerRequestTimeoutSeconds * 1000 }
  return {
    google: SystemProviderConfigSchema.parse({ ...media, providerName: 'google' }),
    volcengine: SystemProviderConfigSchema.parse({ ...media, providerName: 'volcengine' }),
    openai: SystemProviderConfigSchema.parse({ ...media, providerName: 'openai' }),
    llm: SystemProviderConfigSchema.parse({ chatModel: env.aiModel ?? '', mainModel: env.scriptAiMainModel ?? '', fastModel: env.scriptAiFastModel ?? '',
      judgeModel: env.scriptAiJudgeModel ?? '', providerName: env.aiProviderName, structuredOutputMode: env.scriptAiStructuredOutputMode, timeoutMs: env.aiTimeoutMs }),
  }
}

const environmentChannel = (provider: SystemProvider, input: { name: string; baseUrl: string; apiKey: string }): PlatformChannel => ({
  id: `env:${provider}`,
  provider,
  name: input.name,
  baseUrl: input.baseUrl,
  siteUrls: {},
  apiKey: input.apiKey,
  models: [],
  modelAliases: {},
  endpoints: {},
  weight: 100,
  enabled: true,
  position: 0,
  origin: 'env',
})

/**
 * The read-only channels the environment provides. Only the language service has one, until its
 * first channel is saved; image and video providers exist only as channels configured in the
 * administration console.
 */
export function environmentChannels(env: typeof apiEnv = apiEnv): PlatformChannel[] {
  const channels: PlatformChannel[] = []
  if (env.aiApiKey && env.aiBaseUrl) channels.push(environmentChannel('llm', { name: env.aiProviderName, baseUrl: env.aiBaseUrl, apiKey: env.aiApiKey }))
  return channels
}
