import type {
  AgentChainContextOverride,
  AgentContextSettings,
  AgentDefaultContextSettings,
} from '@mina/contracts/modules/agent/context-settings'

export interface UpsertAgentContextSettingsRecordInput {
  accountId: string
  chainOverrides: AgentChainContextOverride[]
  defaults: AgentDefaultContextSettings
  id: string
  timestamp: string
}

export interface AgentContextSettingsRepository {
  findByAccount(accountId: string): Promise<AgentContextSettings | undefined>
  upsertByAccount(input: UpsertAgentContextSettingsRecordInput): Promise<AgentContextSettings>
}
