import { eq } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { accounts } from '../../db/schema'
import type { AdminStorageRepository } from './admin-storage.repository'

export class DrizzleAdminStorageRepository implements AdminStorageRepository {
  constructor(private readonly db: MinaDbClient) {}

  async findAccountQuotaOverride(accountId: string): Promise<number | null | undefined> {
    const [row] = await this.db
      .select({ storageQuotaBytes: accounts.storageQuotaBytes })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1)
    return row ? (row.storageQuotaBytes === null ? null : Number(row.storageQuotaBytes)) : undefined
  }

  async updateAccountStorageQuota(
    accountId: string,
    quotaBytes: number | null,
    updatedAtIso: string,
  ): Promise<void> {
    await this.db
      .update(accounts)
      .set({ storageQuotaBytes: quotaBytes, updatedAt: new Date(updatedAtIso) })
      .where(eq(accounts.id, accountId))
  }
}
