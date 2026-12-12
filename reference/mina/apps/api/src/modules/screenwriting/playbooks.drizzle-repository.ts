import { and,asc,eq,gt,ilike,isNull,or,sql } from 'drizzle-orm'
import type { PlaybookStage,ScriptPlaybookModule } from '@mina/contracts/modules/screenwriting'
import type { MinaLocale } from '@mina/i18n'

import type { MinaDbClient,MinaDbTransaction } from '../../db/client'
import { accounts,scriptPlaybookModules,scriptPlaybookStages,scriptPlaybooks,scripts } from '../../db/schema'
import type { ScreenwritingPlaybooksRepository, StoredScriptPlaybook } from './playbooks.repository'
import { isBuiltinScriptModuleKey } from './method-pack/free-creation-modules'
import { HttpError } from '../../lib/http/http-error'

const toDate = (value: string) => new Date(value)
const toIso = (value: Date) => value.toISOString()
export const playbookFromRow = (row: typeof scriptPlaybooks.$inferSelect): StoredScriptPlaybook => ({
  ...(row.stageOrder ? { stageOrder: row.stageOrder } : {}),
  revision: row.revision,
  accountId: row.accountId,
  createdAt: toIso(row.createdAt),
  description: row.description,
  id: row.id,
  isDefault: row.isDefault,
  isSystem: row.isSystem ?? row.name === 'Mina Method',
  locale: row.locale,
  name: row.name,
  ...(row.originListingId ? { origin: { listingId: row.originListingId, ...(row.originVersionId ? { versionId: row.originVersionId } : {}) } } : {}),
  ...(row.marketListingId ? { marketRef: { listingId: row.marketListingId, purchaseId: row.marketPurchaseId, trial: row.marketTrial } } : {}),
  updatedAt: toIso(row.updatedAt),
})
export const stageFromRow = (row: typeof scriptPlaybookStages.$inferSelect): PlaybookStage => ({
  title: row.title,
  ...(row.preset ? { preset: row.preset } : {}),
  ...(row.episodic ? { episodic: row.episodic } : {}),
  deliverable: row.deliverable,
  instruction: row.instruction,
  locale: row.locale,
  source: 'override',
  stage: row.stage,
  steps: row.steps,
})
const moduleFromRow = (row: typeof scriptPlaybookModules.$inferSelect): ScriptPlaybookModule => ({
  activateWhen: row.activateWhen,
  body: row.body,
  completeness: row.completeness,
  isEnabled: row.isEnabled,
  key: row.moduleKey,
  locale: row.locale,
  name: row.name,
  params: row.params,
  source: isBuiltinScriptModuleKey(row.moduleKey) ? 'override' : 'custom',
  stage: row.stage,
  version: row.version,
})

export class DrizzleScreenwritingPlaybooksRepository implements ScreenwritingPlaybooksRepository {
  constructor(private readonly db: MinaDbClient) {}

  async listChoices(accountId: string, query: Parameters<ScreenwritingPlaybooksRepository['listChoices']>[1]) {
    const rows = await this.db.select().from(scriptPlaybooks).where(and(
      eq(scriptPlaybooks.accountId, accountId), isNull(scriptPlaybooks.deletedAt), eq(scriptPlaybooks.marketTrial, false),
      query.cursor ? gt(scriptPlaybooks.id, query.cursor) : undefined,
      query.search ? or(ilike(scriptPlaybooks.name, `%${query.search}%`), ilike(scriptPlaybooks.description, `%${query.search}%`)) : undefined,
    )).orderBy(asc(scriptPlaybooks.id)).limit(query.limit + 1)
    const items = rows.slice(0, query.limit)
    return { items: items.map(playbookFromRow),
      ...(rows.length > query.limit && items.at(-1) ? { nextCursor: items.at(-1)!.id } : {}) }
  }

  async transaction<T>(accountId: string, action: (playbooks: ScreenwritingPlaybooksRepository) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      const [account] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).for('update')
      if (!account) throw new HttpError(404, 'ACCOUNT_NOT_FOUND', { fallbackMessage: 'Account not found.' })
      const scoped = tx as unknown as MinaDbClient
      return action(new DrizzleScreenwritingPlaybooksRepository(scoped))
    })
  }

  async create(input: Parameters<ScreenwritingPlaybooksRepository['create']>[0]) {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.insert(scriptPlaybooks).values({
      accountId: input.accountId, createdAt: timestamp, deletedAt: null, description: input.description,
      id: input.id, isDefault: false, isSystem: false, locale: input.locale, name: input.name, updatedAt: timestamp,
      originListingId: input.origin?.listingId ?? null, originVersionId: input.origin?.versionId ?? null,
    }).returning()
    if (!row) throw new Error('Script playbook was not persisted.')
    return playbookFromRow(row)
  }

  async ensureDefault(input: Parameters<ScreenwritingPlaybooksRepository['ensureDefault']>[0]) {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, input.accountId)).for('update')
      const [current] = await tx.select().from(scriptPlaybooks).where(and(
        eq(scriptPlaybooks.accountId, input.accountId), eq(scriptPlaybooks.isDefault, true), isNull(scriptPlaybooks.deletedAt),
      )).limit(1)
      if (current) return playbookFromRow(current)

      const [system] = await tx.select().from(scriptPlaybooks).where(and(
        eq(scriptPlaybooks.accountId, input.accountId), eq(scriptPlaybooks.isSystem, true), isNull(scriptPlaybooks.deletedAt),
      )).limit(1)
      if (system) {
        const [activated] = await tx.update(scriptPlaybooks).set({ isDefault: true, updatedAt: timestamp }).where(eq(scriptPlaybooks.id, system.id)).returning()
        return playbookFromRow(activated!)
      }

      const [created] = await tx.insert(scriptPlaybooks).values({
        accountId: input.accountId,
        createdAt: timestamp,
        deletedAt: null,
        description: input.description,
        id: input.id,
        isDefault: true,
        isSystem: true,
        locale: input.locale,
        name: input.name,
        updatedAt: timestamp,
      }).onConflictDoNothing().returning()
      if (created) return playbookFromRow(created)
      const [raced] = await tx.select().from(scriptPlaybooks).where(and(
        eq(scriptPlaybooks.accountId, input.accountId), eq(scriptPlaybooks.isDefault, true), isNull(scriptPlaybooks.deletedAt),
      )).limit(1)
      if (!raced) throw new Error('Default script playbook was not initialized.')
      return playbookFromRow(raced)
    })
  }

  async find(accountId: string, playbookId: string) {
    const [row] = await this.db.select().from(scriptPlaybooks).where(and(
      eq(scriptPlaybooks.accountId, accountId), eq(scriptPlaybooks.id, playbookId), isNull(scriptPlaybooks.deletedAt),
    )).limit(1)
    return row ? playbookFromRow(row) : undefined
  }

  async list(accountId: string) {
    const rows = await this.db.select().from(scriptPlaybooks).where(and(
      // Trial shells serve only their trial script; they never appear in a method list.
      eq(scriptPlaybooks.accountId, accountId), isNull(scriptPlaybooks.deletedAt), eq(scriptPlaybooks.marketTrial, false),
    )).orderBy(asc(scriptPlaybooks.name), asc(scriptPlaybooks.id))
    return rows.map(playbookFromRow)
  }

  async update(input: Parameters<ScreenwritingPlaybooksRepository['update']>[0]) {
    return this.mutate(input.accountId, input.playbookId, async (tx) => {
      const [row] = await tx.update(scriptPlaybooks).set({
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.stageOrder ? { stageOrder: input.stageOrder } : {}),
        ...(input.name !== undefined ? { name: input.name } : {}),
        updatedAt: toDate(input.timestamp),
      }).where(and(eq(scriptPlaybooks.accountId, input.accountId), eq(scriptPlaybooks.id, input.playbookId), isNull(scriptPlaybooks.deletedAt))).returning()
      return row ? playbookFromRow(row) : undefined
    })
  }

  async delete(accountId: string, playbookId: string, timestamp: string) {
    return this.mutate(accountId, playbookId, async (tx) => {
      const date = toDate(timestamp)
      const [row] = await tx.update(scriptPlaybooks).set({ deletedAt: date, isDefault: false, updatedAt: date }).where(and(
        eq(scriptPlaybooks.accountId, accountId), eq(scriptPlaybooks.id, playbookId), isNull(scriptPlaybooks.deletedAt),
      )).returning({ id: scriptPlaybooks.id })
      return Boolean(row)
    })
  }

  async clearDefault(accountId: string, playbookId: string, timestamp: string) {
    await this.db.update(scriptPlaybooks).set({ isDefault: false, updatedAt: toDate(timestamp) })
      .where(and(eq(scriptPlaybooks.accountId, accountId), eq(scriptPlaybooks.id, playbookId)))
  }

  async setDefault(accountId: string, playbookId: string, timestamp: string) {
    const date = toDate(timestamp)
    return this.db.transaction(async (tx) => {
      await tx.update(scriptPlaybooks).set({ isDefault: false, updatedAt: date }).where(and(
        eq(scriptPlaybooks.accountId, accountId), isNull(scriptPlaybooks.deletedAt),
      ))
      const [row] = await tx.update(scriptPlaybooks).set({ isDefault: true, updatedAt: date }).where(and(
        eq(scriptPlaybooks.accountId, accountId), eq(scriptPlaybooks.id, playbookId), isNull(scriptPlaybooks.deletedAt),
      )).returning()
      return row ? playbookFromRow(row) : undefined
    })
  }

  async isBoundToScript(accountId: string, playbookId: string) {
    const [row] = await this.db.select({ id: scripts.id }).from(scripts).where(and(
      eq(scripts.accountId, accountId), eq(scripts.playbookId, playbookId), isNull(scripts.deletedAt),
    )).limit(1)
    return Boolean(row)
  }

  async listStageOverrides(accountId: string, playbookId: string, locale: MinaLocale) {
    const rows = await this.db.select().from(scriptPlaybookStages).where(and(
      eq(scriptPlaybookStages.accountId, accountId), eq(scriptPlaybookStages.playbookId, playbookId),
      eq(scriptPlaybookStages.locale, locale), isNull(scriptPlaybookStages.deletedAt),
    )).orderBy(asc(scriptPlaybookStages.stage))
    return rows.map(stageFromRow)
  }

  async saveStageOverride(input: Parameters<ScreenwritingPlaybooksRepository['saveStageOverride']>[0]) {
    return this.mutate(input.accountId, input.playbookId, async (tx) => {
      const timestamp = toDate(input.timestamp)
      const values = {
        accountId: input.accountId,
        episodic: input.stage.episodic ?? null,
        preset: input.stage.preset ?? null,
        title: input.stage.title,
        createdAt: timestamp,
        deletedAt: null,
        deliverable: input.stage.deliverable,
        id: input.id,
        instruction: input.stage.instruction,
        locale: input.stage.locale,
        playbookId: input.playbookId,
        stage: input.stage.stage,
        steps: input.stage.steps,
        updatedAt: timestamp,
      }
      const [existing] = await tx.select({ id: scriptPlaybookStages.id }).from(scriptPlaybookStages).where(and(
        eq(scriptPlaybookStages.accountId, input.accountId), eq(scriptPlaybookStages.playbookId, input.playbookId),
        eq(scriptPlaybookStages.locale, input.stage.locale), eq(scriptPlaybookStages.stage, input.stage.stage), isNull(scriptPlaybookStages.deletedAt),
      )).limit(1)
      const [row] = existing
        ? await tx.update(scriptPlaybookStages).set({ ...values, id: existing.id }).where(eq(scriptPlaybookStages.id, existing.id)).returning()
        : await tx.insert(scriptPlaybookStages).values(values).returning()
      if (!row) throw new Error('Script playbook stage was not persisted.')
      return stageFromRow(row)
    })
  }

  async removeStageOverride(accountId: string, playbookId: string, locale: MinaLocale, stage: number) {
    return this.mutate(accountId, playbookId, async (tx) => {
      const date = new Date()
      const [row] = await tx.update(scriptPlaybookStages).set({ deletedAt: date, updatedAt: date }).where(and(
        eq(scriptPlaybookStages.accountId, accountId), eq(scriptPlaybookStages.playbookId, playbookId),
        eq(scriptPlaybookStages.locale, locale), eq(scriptPlaybookStages.stage, stage), isNull(scriptPlaybookStages.deletedAt),
      )).returning({ id: scriptPlaybookStages.id })
      return Boolean(row)
    })
  }

  async listModuleOverrides(accountId: string, playbookId: string, locale: MinaLocale) {
    const rows = await this.db.select().from(scriptPlaybookModules).where(and(
      eq(scriptPlaybookModules.accountId, accountId), eq(scriptPlaybookModules.playbookId, playbookId),
      eq(scriptPlaybookModules.locale, locale), isNull(scriptPlaybookModules.deletedAt),
    )).orderBy(asc(scriptPlaybookModules.sortOrder), asc(scriptPlaybookModules.moduleKey))
    return rows.map(moduleFromRow)
  }

  async saveModuleOverride(input: Parameters<ScreenwritingPlaybooksRepository['saveModuleOverride']>[0]) {
    return this.mutate(input.accountId, input.playbookId, async (tx) => {
      const timestamp = toDate(input.timestamp)
      const module = input.module
      const values = {
        accountId: input.accountId,
        activateWhen: module.activateWhen,
        body: module.body,
        completeness: module.completeness,
        createdAt: timestamp,
        deletedAt: null,
        id: input.id,
        isEnabled: module.isEnabled,
        locale: module.locale,
        moduleKey: module.key,
        name: module.name,
        params: module.params,
        playbookId: input.playbookId,
        stage: module.stage,
        updatedAt: timestamp,
        version: module.version,
      }
      const [existing] = await tx.select({ id: scriptPlaybookModules.id }).from(scriptPlaybookModules).where(and(
        eq(scriptPlaybookModules.accountId, input.accountId), eq(scriptPlaybookModules.playbookId, input.playbookId),
        eq(scriptPlaybookModules.locale, module.locale), eq(scriptPlaybookModules.moduleKey, module.key), isNull(scriptPlaybookModules.deletedAt),
      )).limit(1)
      const [row] = existing
        ? await tx.update(scriptPlaybookModules).set({ ...values, id: existing.id }).where(eq(scriptPlaybookModules.id, existing.id)).returning()
        : await tx.insert(scriptPlaybookModules).values(values).returning()
      if (!row) throw new Error('Script playbook module was not persisted.')
      return moduleFromRow(row)
    })
  }

  async removeModuleOverride(accountId: string, playbookId: string, locale: MinaLocale, moduleKey: string) {
    return this.mutate(accountId, playbookId, async (tx) => {
      const date = new Date()
      const [row] = await tx.update(scriptPlaybookModules).set({ deletedAt: date, updatedAt: date }).where(and(
        eq(scriptPlaybookModules.accountId, accountId), eq(scriptPlaybookModules.playbookId, playbookId),
        eq(scriptPlaybookModules.locale, locale), eq(scriptPlaybookModules.moduleKey, moduleKey), isNull(scriptPlaybookModules.deletedAt),
      )).returning({ id: scriptPlaybookModules.id })
      return Boolean(row)
    })
  }
  private async mutate<T>(accountId: string, playbookId: string, fn: (tx: MinaDbTransaction) => Promise<T>) {
    return this.db.transaction(async (tx) => {
      await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).for('update')
      await tx.update(scriptPlaybooks).set({ revision: sql`${scriptPlaybooks.revision} + 1` }).where(and(
        eq(scriptPlaybooks.accountId, accountId), eq(scriptPlaybooks.id, playbookId),
      ))
      return fn(tx)
    })
  }

}
