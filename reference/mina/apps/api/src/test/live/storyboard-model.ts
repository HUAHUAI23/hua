import { createDbClient } from '../../db/client'
import { AesGcmSecretBox, parseSecretKeyring } from '../../lib/crypto/secret-box'
import { OpenAiCompatibleChatModelFactory } from '../../modules/chat/ai-chat-provider'
import { channelSecretAad } from '../../modules/ai-routing/platform-channel-directory'
import { DrizzlePlatformChannelsRepository } from '../../modules/ai-routing/platform-channels.drizzle-repository'
import { DrizzleSystemSettingsRepository } from '../../modules/system-settings/system-settings.drizzle-repository'
import { languageModelNames, platformLlmModelName } from '../../modules/ai-routing/llm-pool'
import { DrizzleLanguageModelsRepository } from '../../modules/language-models/language-models.drizzle-repository'

/** Read the same saved system language channel and model as chat; never log credentials. */
export async function storyboardEvaluationModel() {
  let config = {
    apiKey: process.env.MINA_AI_API_KEY,
    baseUrl: process.env.MINA_AI_BASE_URL,
    model: process.env.MINA_AI_MODEL,
    providerName: process.env.MINA_AI_PROVIDER_NAME || 'mina-ai',
  }
  let source = 'environment'
  let structuredOutputMode: 'text' | 'json' | 'schema' = 'text'
  if (process.env.MINA_DATABASE_URL) {
    const db = createDbClient()
    try {
      const [saved, { channels }] = await Promise.all([
        new DrizzleSystemSettingsRepository(db).get('llm'),
        new DrizzlePlatformChannelsRepository(db).load(),
      ])
      // The evaluation uses one fixed channel: the first enabled language channel.
      const channel = channels.find(item => item.provider === 'llm' && item.enabled)
      if (saved?.config && channel) {
        const { apiKey } = JSON.parse(new AesGcmSecretBox(parseSecretKeyring(
          process.env.MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION ?? '', process.env.MINA_SECRET_ENCRYPTION_KEYS ?? '',
        )).open(channel.secret, channelSecretAad(channel.id))) as { apiKey: string }
        const model = saved.config.chatModel || saved.config.mainModel
        const names = await languageModelNames({ catalog: () => new DrizzleLanguageModelsRepository(db).list() })
        config = { apiKey, baseUrl: channel.baseUrl, model: platformLlmModelName(channel, model, names) ?? undefined, providerName: saved.config.providerName }
        structuredOutputMode = saved.config.structuredOutputMode
        source = 'saved-system-settings'
      }
    } finally { await db.$client.end() }
  }
  const modelFactory = new OpenAiCompatibleChatModelFactory({ ...config, structuredOutputMode, timeoutMs: 120_000 })
  if (!modelFactory.isConfigured()) throw new Error('The current system chat model is not configured.')
  return { modelFactory, model: config.model!, source }
}
