import { and, asc, desc, eq, isNull, notInArray, sql } from 'drizzle-orm'
import {
  AgentPromptModuleSchema,
  type AgentPromptModule,
} from '@mina/contracts/modules/agent/prompt-module'
import {
  AgentPromptPackageSchema,
  type AgentPromptPackage,
} from '@mina/contracts/modules/agent/prompt-package'

import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import { accounts, agentPromptModules, agentPromptPackages } from '../../../db/schema'
import type {
  CreatePromptPackageRecordInput,
  CreatePromptPackageWithModulesRecordInput,
  PromptModulesRepository,
  ReplacePromptModulesRecordInput,
  StoredPromptPackage,
  UpdatePromptPackageRecordInput,
} from './prompt-modules.repository'

type AgentPromptModuleRow = typeof agentPromptModules.$inferSelect
type AgentPromptPackageRow = typeof agentPromptPackages.$inferSelect

const toDate = (value: string): Date => new Date(value)
const toIso = (value: Date): string => value.toISOString()

const packageFromRow = (row: AgentPromptPackageRow, moduleCount = 0): StoredPromptPackage => ({
  ...AgentPromptPackageSchema.parse({
    accountId: row.accountId,
    createdAt: toIso(row.createdAt),
    description: row.description,
    id: row.id,
    isActive: row.isActive,
    isSystem: row.isSystem ?? (row.id.startsWith('prompt_package_seed_') || (row.name === 'Default prompt package' && row.description === 'Current canvas agent prompt configuration.')),
    moduleCount,
    name: row.name,
    ...(row.originListingId ? { origin: { listingId: row.originListingId, ...(row.originVersionId ? { versionId: row.originVersionId } : {}) } } : {}),
    updatedAt: toIso(row.updatedAt),
  }),
  ...(row.marketListingId ? { marketRef: { listingId: row.marketListingId, purchaseId: row.marketPurchaseId, trial: row.marketTrial } } : {}),
})

const moduleFromRow = (row: AgentPromptModuleRow): AgentPromptModule =>
  AgentPromptModuleSchema.parse({
    id: row.id,
    accountId: row.accountId,
    packageId: row.packageId,
    chainKey: row.chainKey,
    locale: row.locale,
    name: row.name,
    content: row.content,
    isEnabled: row.isEnabled,
    sortOrder: row.sortOrder,
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  })

export class DrizzlePromptModulesRepository implements PromptModulesRepository {
  constructor(private readonly db: MinaDbClient) {}

  async deactivatePackage(input: { accountId: string; packageId: string; timestamp: string }) {
    await this.db.update(agentPromptPackages).set({ isActive: false, updatedAt: toDate(input.timestamp) })
      .where(and(eq(agentPromptPackages.accountId, input.accountId), eq(agentPromptPackages.id, input.packageId)))
  }

  async activatePackage(input: { accountId: string; packageId: string; timestamp: string }) {
    const timestamp = toDate(input.timestamp)
    let activated: AgentPromptPackage | undefined
    await this.db.transaction(async (tx) => {
      await this.lockAccountPromptPackages(tx, input.accountId)
      const [target] = await tx.select()
        .from(agentPromptPackages)
        .where(and(
          eq(agentPromptPackages.accountId, input.accountId),
          eq(agentPromptPackages.id, input.packageId),
          isNull(agentPromptPackages.deletedAt),
        ))
        .limit(1)
      if (!target) {
        return
      }
      await tx.update(agentPromptPackages)
        .set({ isActive: false, updatedAt: timestamp })
        .where(and(
          eq(agentPromptPackages.accountId, input.accountId),
          eq(agentPromptPackages.isActive, true),
          isNull(agentPromptPackages.deletedAt),
        ))
      const [row] = await tx.update(agentPromptPackages)
        .set({ isActive: true, updatedAt: timestamp })
        .where(and(
          eq(agentPromptPackages.accountId, input.accountId),
          eq(agentPromptPackages.id, input.packageId),
          isNull(agentPromptPackages.deletedAt),
        ))
        .returning()
      activated = row ? packageFromRow(row, await this.moduleCount(tx, input.accountId, input.packageId)) : undefined
    })
    return activated
  }

  async createPackage(input: CreatePromptPackageRecordInput): Promise<AgentPromptPackage> {
    const timestamp = toDate(input.timestamp)
    let created: AgentPromptPackage | undefined
    await this.db.transaction(async (tx) => {
      if (input.isActive) {
        await this.lockAccountPromptPackages(tx, input.accountId)
        await this.deactivateAccountPackages(tx, input.accountId, timestamp)
      }
      const row = await this.insertPackage(tx, input, timestamp)
      created = packageFromRow(row)
    })
    if (!created) {
      throw new Error('Prompt package transaction completed without a created row.')
    }
    return created
  }

  async createActivePackageIfMissing(input: CreatePromptPackageRecordInput): Promise<AgentPromptPackage> {
    const timestamp = toDate(input.timestamp)
    const active = await this.db.transaction(async (tx) => {
      await this.lockAccountPromptPackages(tx, input.accountId)
      const current = await this.findActivePackageInTransaction(tx, input.accountId)
      if (current) {
        return current
      }
      const row = await this.insertPackage(tx, { ...input, isActive: true }, timestamp)
      return packageFromRow(row)
    })
    if (!active) {
      throw new Error('Prompt package transaction completed without an active row.')
    }
    return active
  }

  async createPackageWithModules(input: CreatePromptPackageWithModulesRecordInput): Promise<AgentPromptPackage> {
    const timestamp = toDate(input.timestamp)
    let created: AgentPromptPackage | undefined
    await this.db.transaction(async (tx) => {
      if (input.isActive) {
        await this.lockAccountPromptPackages(tx, input.accountId)
        await this.deactivateAccountPackages(tx, input.accountId, timestamp)
      }
      const row = await this.insertPackage(tx, input, timestamp)
      for (const scope of input.modules) {
        await this.replaceModulesInTransaction(tx, {
          accountId: input.accountId,
          chainKey: scope.chainKey,
          items: scope.items,
          locale: scope.locale,
          packageId: input.id,
          timestamp: input.timestamp,
        }, timestamp)
      }
      created = packageFromRow(row, await this.moduleCount(tx, input.accountId, input.id))
    })
    if (!created) {
      throw new Error('Prompt package transaction completed without a created row.')
    }
    return created
  }

  async deletePackage(input: { accountId: string; packageId: string; timestamp: string }) {
    const timestamp = toDate(input.timestamp)
    const updated = await this.db.update(agentPromptPackages)
      .set({ deletedAt: timestamp, isActive: false, updatedAt: timestamp })
      .where(and(
        eq(agentPromptPackages.accountId, input.accountId),
        eq(agentPromptPackages.id, input.packageId),
        isNull(agentPromptPackages.deletedAt),
      ))
      .returning({ id: agentPromptPackages.id })
    if (updated.length === 0) {
      return false
    }
    await this.db.update(agentPromptModules)
      .set({ deletedAt: timestamp, updatedAt: timestamp })
      .where(and(
        eq(agentPromptModules.accountId, input.accountId),
        eq(agentPromptModules.packageId, input.packageId),
        isNull(agentPromptModules.deletedAt),
      ))
    return true
  }

  async findActivePackage(accountId: string) {
    const [row] = await this.db.select()
      .from(agentPromptPackages)
      .where(and(
        eq(agentPromptPackages.accountId, accountId),
        eq(agentPromptPackages.isActive, true),
        isNull(agentPromptPackages.deletedAt),
      ))
      .limit(1)
    return row ? packageFromRow(row, await this.moduleCount(this.db, accountId, row.id)) : undefined
  }

  async findPackage(input: { accountId: string; packageId: string }) {
    const [row] = await this.db.select()
      .from(agentPromptPackages)
      .where(and(
        eq(agentPromptPackages.accountId, input.accountId),
        eq(agentPromptPackages.id, input.packageId),
        isNull(agentPromptPackages.deletedAt),
      ))
      .limit(1)
    return row ? packageFromRow(row, await this.moduleCount(this.db, input.accountId, input.packageId)) : undefined
  }

  async listModules(input: Pick<ReplacePromptModulesRecordInput, 'accountId' | 'chainKey' | 'locale' | 'packageId'>) {
    const rows = await this.db.select()
      .from(agentPromptModules)
      .where(and(
        eq(agentPromptModules.accountId, input.accountId),
        eq(agentPromptModules.packageId, input.packageId),
        eq(agentPromptModules.chainKey, input.chainKey),
        eq(agentPromptModules.locale, input.locale),
        isNull(agentPromptModules.deletedAt),
      ))
      .orderBy(asc(agentPromptModules.sortOrder), asc(agentPromptModules.id))
    return rows.map(moduleFromRow)
  }

  async listModulesForPackage(input: { accountId: string; packageId: string }) {
    const rows = await this.db.select()
      .from(agentPromptModules)
      .where(and(
        eq(agentPromptModules.accountId, input.accountId),
        eq(agentPromptModules.packageId, input.packageId),
        isNull(agentPromptModules.deletedAt),
      ))
      .orderBy(asc(agentPromptModules.chainKey), asc(agentPromptModules.locale), asc(agentPromptModules.sortOrder), asc(agentPromptModules.id))
    return rows.map(moduleFromRow)
  }

  async listPackages(accountId: string) {
    const rows = await this.db.select({
      moduleCount: sql<number>`count(${agentPromptModules.id})::int`,
      package: agentPromptPackages,
    })
      .from(agentPromptPackages)
      .leftJoin(agentPromptModules, and(
        eq(agentPromptModules.accountId, agentPromptPackages.accountId),
        eq(agentPromptModules.packageId, agentPromptPackages.id),
        isNull(agentPromptModules.deletedAt),
      ))
      // Trial shells serve only their trial conversation; they never appear in a package list.
      .where(and(eq(agentPromptPackages.accountId, accountId), isNull(agentPromptPackages.deletedAt), eq(agentPromptPackages.marketTrial, false)))
      .groupBy(agentPromptPackages.id)
      .orderBy(desc(agentPromptPackages.isActive), desc(agentPromptPackages.updatedAt), asc(agentPromptPackages.id))
    if (rows.length === 0) {
      return []
    }
    return rows.map((row) => packageFromRow(row.package, row.moduleCount))
  }

  async replaceModules(input: ReplacePromptModulesRecordInput) {
    const timestamp = toDate(input.timestamp)
    await this.db.transaction(async (tx) => {
      await this.replaceModulesInTransaction(tx, input, timestamp)
    })
    return this.listModules({
      accountId: input.accountId,
      chainKey: input.chainKey,
      locale: input.locale,
      packageId: input.packageId,
    })
  }

  async updatePackage(input: UpdatePromptPackageRecordInput) {
    const [row] = await this.db.update(agentPromptPackages)
      .set({
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        updatedAt: toDate(input.timestamp),
      })
      .where(and(
        eq(agentPromptPackages.accountId, input.accountId),
        eq(agentPromptPackages.id, input.packageId),
        isNull(agentPromptPackages.deletedAt),
      ))
      .returning()
    return row ? packageFromRow(row, await this.moduleCount(this.db, input.accountId, input.packageId)) : undefined
  }

  private async moduleCount(
    db: MinaDbClient | MinaDbTransaction,
    accountId: string,
    packageId: string,
  ): Promise<number> {
    const [row] = await db.select({ count: sql<number>`count(*)::int` })
      .from(agentPromptModules)
      .where(and(
        eq(agentPromptModules.accountId, accountId),
        eq(agentPromptModules.packageId, packageId),
        isNull(agentPromptModules.deletedAt),
      ))
    return row?.count ?? 0
  }

  private async deactivateAccountPackages(
    tx: MinaDbTransaction,
    accountId: string,
    timestamp: Date,
  ): Promise<void> {
    await tx.update(agentPromptPackages)
      .set({ isActive: false, updatedAt: timestamp })
      .where(and(
        eq(agentPromptPackages.accountId, accountId),
        eq(agentPromptPackages.isActive, true),
        isNull(agentPromptPackages.deletedAt),
      ))
  }

  private async findActivePackageInTransaction(
    tx: MinaDbTransaction,
    accountId: string,
  ): Promise<AgentPromptPackage | undefined> {
    const [row] = await tx.select()
      .from(agentPromptPackages)
      .where(and(
        eq(agentPromptPackages.accountId, accountId),
        eq(agentPromptPackages.isActive, true),
        isNull(agentPromptPackages.deletedAt),
      ))
      .limit(1)
    return row ? packageFromRow(row, await this.moduleCount(tx, accountId, row.id)) : undefined
  }

  private async lockAccountPromptPackages(
    tx: MinaDbTransaction,
    accountId: string,
  ): Promise<void> {
    const [locked] = await tx.select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .for('update')
      .limit(1)
    if (!locked) {
      throw new Error(`Cannot lock prompt packages for missing account ${accountId}.`)
    }
  }

  private async insertPackage(
    tx: MinaDbTransaction,
    input: CreatePromptPackageRecordInput,
    timestamp: Date,
  ): Promise<AgentPromptPackageRow> {
    const [row] = await tx.insert(agentPromptPackages)
      .values({
        accountId: input.accountId,
        createdAt: timestamp,
        deletedAt: null,
        description: input.description,
        id: input.id,
        isActive: input.isActive,
        isSystem: input.isSystem ?? false,
        name: input.name,
        originListingId: input.origin?.listingId ?? null,
        originVersionId: input.origin?.versionId ?? null,
        updatedAt: timestamp,
      })
      .returning()
    if (!row) {
      throw new Error('Prompt package insert did not return a row.')
    }
    return row
  }

  private async replaceModulesInTransaction(
    tx: MinaDbTransaction,
    input: ReplacePromptModulesRecordInput,
    timestamp: Date,
  ): Promise<void> {
    const keptIds = input.items
      .map((item) => item.id)
      .filter((id): id is string => Boolean(id))
    const baseScope = [
      eq(agentPromptModules.accountId, input.accountId),
      eq(agentPromptModules.packageId, input.packageId),
      eq(agentPromptModules.chainKey, input.chainKey),
      eq(agentPromptModules.locale, input.locale),
      isNull(agentPromptModules.deletedAt),
    ] as const
    await tx.update(agentPromptModules)
      .set({ deletedAt: timestamp, updatedAt: timestamp })
      .where(and(
        ...baseScope,
        ...(keptIds.length > 0 ? [notInArray(agentPromptModules.id, keptIds)] : []),
      ))
    for (const [index, item] of input.items.entries()) {
      const row = (id: string) => ({
        accountId: input.accountId,
        chainKey: input.chainKey,
        content: item.content,
        createdAt: timestamp,
        deletedAt: null,
        id,
        isEnabled: item.isEnabled,
        locale: input.locale,
        name: item.name,
        packageId: input.packageId,
        sortOrder: index,
        updatedAt: timestamp,
      })
      if (item.id) {
        const updated = await tx.update(agentPromptModules)
          .set({
            content: item.content,
            deletedAt: null,
            isEnabled: item.isEnabled,
            name: item.name,
            sortOrder: index,
            updatedAt: timestamp,
          })
          .where(and(
            eq(agentPromptModules.id, item.id),
            eq(agentPromptModules.accountId, input.accountId),
            eq(agentPromptModules.packageId, input.packageId),
            eq(agentPromptModules.chainKey, input.chainKey),
            eq(agentPromptModules.locale, input.locale),
          ))
          .returning({ id: agentPromptModules.id })
        if (updated.length > 0) {
          continue
        }
      }
      await tx.insert(agentPromptModules).values(row(`prompt_module_${crypto.randomUUID()}`))
    }
  }
}
