/** Reads readiness and atomically updates the global system-credential switch. */
import type { AiCapability } from '@mina/contracts/modules/ai-credentials'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import {
  accounts,
  accountAiCapabilitySettings,
  aiProviderCredentials,
  aiProviderCredentialVersions,
  platformSettings,
  tasks,
} from '../../db/schema'
import type {
  PlatformReadinessCounts,
  PlatformSettingsRepository,
  StoredPlatformSettings,
} from './platform-settings.repository'
import { insertCredentialAudit } from './ai-credentials.drizzle-repository'
import type { CredentialAuditInput } from './ai-credentials.repository'

const capabilities: AiCapability[] = ['image', 'video', 'llm']
const emptyCounts = (): Record<AiCapability, number> => ({ image: 0, video: 0, llm: 0 })

const fromRow = (row: typeof platformSettings.$inferSelect): StoredPlatformSettings => ({
  systemCredentialsEnabled: row.systemCredentialsEnabled,
  revision: row.revision,
  updatedAt: row.updatedAt.toISOString(),
  ...(row.updatedByUserId ? { updatedByUserId: row.updatedByUserId } : {}),
})

export class DrizzlePlatformSettingsRepository implements PlatformSettingsRepository {
  constructor(private readonly db: MinaDbClient) {}

  async compareAndSet(input: {
    systemCredentialsEnabled: boolean
    expectedRevision: number
    updatedByUserId: string
    now: string
    audit: CredentialAuditInput
  }): Promise<StoredPlatformSettings | undefined> {
    return this.db.transaction(async (tx) => {
      const now = new Date(input.now)
      const [changed] = input.expectedRevision === 0
        ? await tx.insert(platformSettings).values({
            id: 'global',
            systemCredentialsEnabled: input.systemCredentialsEnabled,
            revision: 1,
            updatedByUserId: input.updatedByUserId,
            createdAt: now,
            updatedAt: now,
          }).onConflictDoNothing().returning()
        : await tx.update(platformSettings).set({
            systemCredentialsEnabled: input.systemCredentialsEnabled,
            revision: sql`${platformSettings.revision} + 1`,
            updatedByUserId: input.updatedByUserId,
            updatedAt: now,
          }).where(and(
            eq(platformSettings.id, 'global'),
            eq(platformSettings.revision, input.expectedRevision),
          )).returning()
      if (!changed) return undefined
      await insertCredentialAudit(tx, {
        ...input.audit,
        metadata: { ...input.audit.metadata, revision: changed.revision },
      })
      return fromRow(changed)
    })
  }

  async get(): Promise<StoredPlatformSettings | undefined> {
    const [row] = await this.db.select().from(platformSettings)
      .where(eq(platformSettings.id, 'global')).limit(1)
    return row ? fromRow(row) : undefined
  }

  async readiness(): Promise<PlatformReadinessCounts> {
    const missingByCapability = emptyCounts()
    const invalidByCapability = emptyCounts()
    const [capabilityRows, [taskCount]] = await Promise.all([
      Promise.all(capabilities.map(async (capability) => {
        // An account is ready when the capability uses its own connections and at least one of
        // them can take traffic; with connections that all failed it is invalid, not missing.
        const activeMember = sql`exists (select 1 from ${aiProviderCredentials}
          where ${aiProviderCredentials.accountId} = ${accounts.id}
            and ${aiProviderCredentials.capability} = ${capability}
            and ${aiProviderCredentials.state} = 'active')`
        const usableMember = sql`exists (select 1 from ${aiProviderCredentials}
          join ${aiProviderCredentialVersions} on ${aiProviderCredentialVersions.id} = ${aiProviderCredentials.currentVersionId}
          where ${aiProviderCredentials.accountId} = ${accounts.id}
            and ${aiProviderCredentials.capability} = ${capability}
            and ${aiProviderCredentials.state} = 'active'
            and ${aiProviderCredentialVersions.revokedAt} is null
            and ${aiProviderCredentialVersions.verificationStatus} <> 'invalid')`
        const missing = or(
          isNull(accountAiCapabilitySettings.accountId),
          eq(accountAiCapabilitySettings.source, 'system'),
          sql`not ${activeMember}`,
        )!
        const invalid = and(
          eq(accountAiCapabilitySettings.source, 'user'),
          activeMember,
          sql`not ${usableMember}`,
        )!
        const [row] = await this.db.select({
          missing: sql<number>`count(*) filter (where ${missing})::int`,
          invalid: sql<number>`count(*) filter (where ${invalid})::int`,
        }).from(accounts)
          .leftJoin(accountAiCapabilitySettings, and(
            eq(accountAiCapabilitySettings.accountId, accounts.id),
            eq(accountAiCapabilitySettings.capability, capability),
          ))
          .where(and(eq(accounts.status, 'active'), isNull(accounts.deletedAt)))
        return { capability, missing: row?.missing ?? 0, invalid: row?.invalid ?? 0 }
      })),
      this.db.select({ count: sql<number>`count(*)::int` }).from(tasks).where(and(
        eq(tasks.credentialSource, 'system'),
        inArray(tasks.status, ['preparing', 'queued', 'running']),
      )),
    ])
    for (const row of capabilityRows) {
      missingByCapability[row.capability] = row.missing
      invalidByCapability[row.capability] = row.invalid
    }

    return {
      missingByCapability,
      invalidByCapability,
      activeSystemTaskCount: taskCount?.count ?? 0,
    }
  }
}
