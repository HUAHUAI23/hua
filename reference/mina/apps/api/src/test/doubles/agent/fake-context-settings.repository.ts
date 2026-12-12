import type { AgentContextSettings } from '@mina/contracts/modules/agent/context-settings'

import type {
  AgentContextSettingsRepository,
  UpsertAgentContextSettingsRecordInput,
} from '../../../modules/agent/repositories/context-settings.repository'
import { clone } from '../shared/clone'

export class FakeAgentContextSettingsRepository implements AgentContextSettingsRepository {
  readonly #settings = new Map<string, AgentContextSettings>()

  async findByAccount(accountId: string): Promise<AgentContextSettings | undefined> {
    const settings = this.#settings.get(accountId)
    return settings ? clone(settings) : undefined
  }

  async upsertByAccount(input: UpsertAgentContextSettingsRecordInput): Promise<AgentContextSettings> {
    const existing = this.#settings.get(input.accountId)
    const settings: AgentContextSettings = {
      accountId: input.accountId,
      chainOverrides: clone(input.chainOverrides),
      createdAt: existing?.createdAt ?? input.timestamp,
      defaults: clone(input.defaults),
      id: existing?.id ?? input.id,
      updatedAt: input.timestamp,
    }
    this.#settings.set(input.accountId, settings)
    return clone(settings)
  }
}
