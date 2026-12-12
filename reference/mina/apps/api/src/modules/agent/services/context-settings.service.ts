import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { MinaLocale } from '@mina/i18n'
import {
  AgentContextSettingsSchema,
  getDefaultAgentContextSettings,
  type AgentChainContextOverride,
  type AgentContextSettings,
  type AgentDefaultContextSettings,
  type UpsertAgentContextSettingsRequest,
} from '@mina/contracts/modules/agent/context-settings'

import { chainRegistry } from '../chains'
import type { AgentContextSettingsRepository } from '../repositories/context-settings.repository'

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

const normalizeDefaults = (defaults: AgentDefaultContextSettings): AgentDefaultContextSettings =>
  AgentContextSettingsSchema.shape.defaults.parse(defaults)

const normalizeOverrides = (overrides: AgentChainContextOverride[]): AgentChainContextOverride[] => {
  const byChain = new Map<ChainKey, AgentChainContextOverride>()
  for (const override of overrides) {
    chainRegistry.get(override.chainKey)
    if (override.historyMode === 'inherit' && override.historyMessageLimit === undefined) {
      byChain.delete(override.chainKey)
      continue
    }
    byChain.set(override.chainKey, {
      chainKey: override.chainKey,
      historyMode: override.historyMode,
      ...(override.historyMessageLimit !== undefined ? { historyMessageLimit: override.historyMessageLimit } : {}),
    })
  }
  return [...byChain.values()].sort((left, right) => left.chainKey.localeCompare(right.chainKey))
}

export class AgentContextSettingsService {
  constructor(private readonly contextSettings: AgentContextSettingsRepository) {}

  async resolve(accountId: string, locale: MinaLocale = 'en'): Promise<AgentContextSettings> {
    const stored = await this.contextSettings.findByAccount(accountId)
    if (stored) {
      return stored
    }
    return {
      ...getDefaultAgentContextSettings(locale),
      accountId,
    }
  }

  async upsert(accountId: string, input: UpsertAgentContextSettingsRequest): Promise<AgentContextSettings> {
    const defaults = normalizeDefaults(input.defaults)
    const chainOverrides = normalizeOverrides(input.chainOverrides)
    return this.contextSettings.upsertByAccount({
      accountId,
      chainOverrides,
      defaults,
      id: createId('agent_context_settings'),
      timestamp: nowIso(),
    })
  }
}
