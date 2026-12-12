import { eq } from 'drizzle-orm'
import {
  AgentContextSettingsSchema,
  type AgentContextSettings,
} from '@mina/contracts/modules/agent/context-settings'

import type { MinaDbClient } from '../../../db/client'
import { agentContextSettings } from '../../../db/schema'
import type {
  AgentContextSettingsRepository,
  UpsertAgentContextSettingsRecordInput,
} from './context-settings.repository'

type AgentContextSettingsRow = typeof agentContextSettings.$inferSelect

const toDate = (value: string): Date => new Date(value)
const toIso = (value: Date): string => value.toISOString()

const settingsFromRow = (row: AgentContextSettingsRow): AgentContextSettings =>
  AgentContextSettingsSchema.parse({
    id: row.id,
    accountId: row.accountId,
    defaults: row.defaults,
    chainOverrides: row.chainOverrides,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  })

export class DrizzleAgentContextSettingsRepository implements AgentContextSettingsRepository {
  constructor(private readonly db: MinaDbClient) {}

  async findByAccount(accountId: string): Promise<AgentContextSettings | undefined> {
    const [row] = await this.db.select()
      .from(agentContextSettings)
      .where(eq(agentContextSettings.accountId, accountId))
      .limit(1)
    return row ? settingsFromRow(row) : undefined
  }

  async upsertByAccount(input: UpsertAgentContextSettingsRecordInput): Promise<AgentContextSettings> {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.insert(agentContextSettings)
      .values({
        accountId: input.accountId,
        chainOverrides: input.chainOverrides,
        createdAt: timestamp,
        defaults: input.defaults,
        id: input.id,
        updatedAt: timestamp,
      })
      .onConflictDoUpdate({
        set: {
          chainOverrides: input.chainOverrides,
          defaults: input.defaults,
          updatedAt: timestamp,
        },
        target: agentContextSettings.accountId,
      })
      .returning()
    if (!row) {
      throw new Error('Failed to upsert agent context settings.')
    }
    return settingsFromRow(row)
  }
}
