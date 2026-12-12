import {
  ReorderMembershipTiersSchema,
  SaveMembershipTierSchema,
  UpdateAdminUserMembershipSchema,
  type MembershipPlan,
  type MembershipTier,
  type MembershipTierListResponse,
  type ReorderMembershipTiers,
  type SaveMembershipTier,
  type UpdateAdminUserMembership,
} from '@mina/contracts/modules/growth'
import { and, asc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { accounts, authEvents, membershipPlans, membershipTiers } from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin, assertOperator } from '../accounts/authorization'
import type { GrowthSettingsService } from './growth-settings.service'
import { clearMembership, grantPeriod, lockMembership } from './membership-periods'
import { PLATFORM_STORAGE_QUOTA_BYTES } from '../storage/storage-entitlement'

type TierRow = typeof membershipTiers.$inferSelect
type ParsedTier = ReturnType<typeof SaveMembershipTierSchema.parse>
type PlanRow = typeof membershipPlans.$inferSelect

const toPlan = (row: PlanRow): MembershipPlan => ({
  id: row.id,
  durationDays: row.durationDays,
  priceMinor: row.priceMinor,
  listPriceMinor: row.listPriceMinor,
  currency: row.currency,
  creditPrice: row.creditPrice === null ? null : Number(row.creditPrice),
  enabled: row.enabled,
})

const notFound = () => new HttpError(404, 'MEMBERSHIP_TIER_NOT_FOUND', {
  fallbackMessage: 'Membership tier not found.',
  messageKey: 'api_error_membership_tier_not_found',
})

const toTier = (row: TierRow, accountCount: number, plans: readonly PlanRow[]): MembershipTier => ({
  id: row.id,
  plans: plans.filter(plan => plan.tierId === row.id).map(toPlan),
  name: row.name,
  ...(row.description ? { description: row.description } : {}),
  highlights: row.highlights,
  rank: row.rank,
  isDefault: row.isDefault,
  windowHours: row.windowHours,
  imageLimit: row.imageLimit,
  videoLimit: row.videoLimit,
  tokenLimit: row.tokenLimit === null ? null : Number(row.tokenLimit),
  storageQuotaBytes: row.storageQuotaBytes === null ? null : Number(row.storageQuotaBytes),
  accountCount,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
})

/**
 * Administration of membership tiers and of which tier an account is on. Limits are read
 * by the quota statement itself, so a save here is in force on every replica at once.
 */
export class MembershipService {
  constructor(
    private readonly db: MinaDbClient,
    private readonly settings: GrowthSettingsService,
    /** Seeds the default tier, so the console never shows an empty list. */
    private readonly ensureDefaultTier: () => Promise<void> = async () => undefined,
    private readonly storage: {
      platformQuotaBytes: number
      /** The overage grace period, while overage cleanup is on. */
      overageGraceDays(): Promise<number | undefined>
    } = { platformQuotaBytes: PLATFORM_STORAGE_QUOTA_BYTES, overageGraceDays: async () => undefined },
  ) {}

  async list(actor: AuthActor): Promise<MembershipTierListResponse> {
    assertOperator(actor)
    await this.ensureDefaultTier()
    const [rows, plans, counts, enforcement, graceDays] = await Promise.all([
      this.db.select().from(membershipTiers).orderBy(asc(membershipTiers.rank), asc(membershipTiers.createdAt)),
      this.db.select().from(membershipPlans).orderBy(asc(membershipPlans.durationDays)),
      this.db.execute<{ tier_id: string | null; accounts: number }>(sql`
        select case when membership_expires_at is null or membership_expires_at > now() then membership_tier_id end as tier_id,
          count(*)::int as accounts
        from accounts where deleted_at is null group by 1`),
      this.settings.enforcementView(actor),
      this.storage.overageGraceDays(),
    ])
    const byTier = new Map(counts.map(row => [row.tier_id, row.accounts]))
    return {
      items: rows.map(row => toTier(row, byTier.get(row.id) ?? 0, plans)),
      enforcement,
      defaultAccountCount: byTier.get(null) ?? 0,
      platformStorageQuotaBytes: this.storage.platformQuotaBytes,
      ...(graceDays ? { storageOverageGraceDays: graceDays } : {}),
    }
  }

  async create(actor: AuthActor, raw: SaveMembershipTier): Promise<MembershipTier> {
    assertOperator(actor)
    const input = SaveMembershipTierSchema.parse(raw)
    const row = await this.db.transaction(async tx => {
      const [last] = await tx.execute<{ rank: number }>(sql`select coalesce(max(rank), -1)::int as rank from membership_tiers`)
      const created = await tx.insert(membershipTiers).values({
        id: `tier_${crypto.randomUUID()}`,
        ...this.#values(input),
        rank: (last?.rank ?? -1) + 1,
      }).returning()
      const plans = await this.#savePlans(tx, created[0]!.id, input.plans ?? [])
      await this.#audit(tx, actor, 'membership_tier.create', { tierId: created[0]!.id, ...input })
      return [created[0]!, plans] as const
    })
    return toTier(row[0], 0, row[1])
  }

  async update(actor: AuthActor, tierId: string, raw: SaveMembershipTier): Promise<MembershipTier> {
    assertOperator(actor)
    const input = SaveMembershipTierSchema.parse(raw)
    const row = await this.db.transaction(async tx => {
      const [updated] = await tx.update(membershipTiers).set({ ...this.#values(input), updatedAt: new Date() })
        .where(eq(membershipTiers.id, tierId)).returning()
      if (!updated) throw notFound()
      const plans = input.plans ? await this.#savePlans(tx, tierId, input.plans)
        : await tx.select().from(membershipPlans).where(eq(membershipPlans.tierId, tierId))
      await this.#audit(tx, actor, 'membership_tier.update', { tierId, ...input })
      return [updated, plans] as const
    })
    return toTier(row[0], await this.#countAssigned(tierId), row[1])
  }

  /** Members of a removed tier fall back to the default through the foreign key. */
  async remove(actor: AuthActor, tierId: string): Promise<void> {
    assertOperator(actor)
    await this.db.transaction(async tx => {
      const [row] = await tx.select().from(membershipTiers).where(eq(membershipTiers.id, tierId)).for('update')
      if (!row) throw notFound()
      if (row.isDefault) {
        throw new HttpError(409, 'MEMBERSHIP_TIER_DEFAULT_LOCKED', {
          fallbackMessage: 'The default tier cannot be deleted. Make another tier the default first.',
          messageKey: 'api_error_membership_tier_default_locked',
        })
      }
      await tx.delete(membershipTiers).where(eq(membershipTiers.id, tierId))
      await this.#audit(tx, actor, 'membership_tier.delete', { tierId, name: row.name })
    })
  }

  async makeDefault(actor: AuthActor, tierId: string): Promise<void> {
    assertOperator(actor)
    await this.db.transaction(async tx => {
      const [row] = await tx.select({ id: membershipTiers.id }).from(membershipTiers).where(eq(membershipTiers.id, tierId)).for('update')
      if (!row) throw notFound()
      await tx.update(membershipTiers).set({ isDefault: false, updatedAt: new Date() }).where(eq(membershipTiers.isDefault, true))
      await tx.update(membershipTiers).set({ isDefault: true, updatedAt: new Date() }).where(eq(membershipTiers.id, tierId))
      await this.#audit(tx, actor, 'membership_tier.default', { tierId })
    })
  }

  async reorder(actor: AuthActor, raw: ReorderMembershipTiers): Promise<void> {
    assertOperator(actor)
    const { ids } = ReorderMembershipTiersSchema.parse(raw)
    await this.db.transaction(async tx => {
      for (const [rank, id] of ids.entries()) await tx.update(membershipTiers).set({ rank }).where(eq(membershipTiers.id, id))
    })
  }

  /** Assigns a tier to the account a user owns; returns that account's id. */
  async assign(actor: AuthActor, userId: string, raw: UpdateAdminUserMembership): Promise<string> {
    assertAdmin(actor)
    const input = UpdateAdminUserMembershipSchema.parse(raw)
    if (input.expiresAt && Date.parse(input.expiresAt) <= Date.now()) {
      throw new HttpError(400, 'MEMBERSHIP_EXPIRY_INVALID', {
        fallbackMessage: 'The expiry must be in the future.',
        messageKey: 'api_error_membership_expiry_invalid',
      })
    }
    return this.db.transaction(async tx => {
      const tier = input.tierId
        ? (await tx.select({ id: membershipTiers.id, name: membershipTiers.name }).from(membershipTiers).where(eq(membershipTiers.id, input.tierId)))[0]
        : undefined
      if (input.tierId && !tier) throw notFound()
      const [account] = await tx.select({ id: accounts.id }).from(accounts)
        .where(and(eq(accounts.ownerUserId, userId), isNull(accounts.deletedAt))).limit(1)
      if (!account || !await lockMembership(tx, account.id)) {
        throw new HttpError(404, 'ADMIN_USER_ACCOUNT_MISSING', {
          fallbackMessage: 'This user has no account.',
          messageKey: 'api_error_admin_user_account_missing',
        })
      }
      // An assignment replaces whatever the account had, trial or purchase, and is kept in its history.
      if (tier) {
        await grantPeriod(tx, { accountId: account.id, tierId: tier.id, tierName: tier.name, source: 'admin', startsAt: new Date(),
          endsAt: input.expiresAt ? new Date(input.expiresAt) : null, createdByUserId: actor.userId, supersede: true })
      } else {
        await clearMembership(tx, account.id)
      }
      await this.#audit(tx, actor, 'membership.assign', { targetUserId: userId, accountId: account.id, ...input })
      return account.id
    })
  }

  /** Replaces a tier's plans: kept ids are updated, missing ones removed (orders keep their snapshot). */
  async #savePlans(tx: MinaDbTransaction, tierId: string, plans: NonNullable<ParsedTier['plans']>): Promise<PlanRow[]> {
    const kept = plans.flatMap(plan => plan.id ? [plan.id] : [])
    await tx.delete(membershipPlans).where(and(eq(membershipPlans.tierId, tierId), kept.length ? notInArray(membershipPlans.id, kept) : undefined))
    // Durations are unique per tier: park them out of the way first, so two plans can swap durations.
    if (kept.length) await tx.update(membershipPlans).set({ durationDays: sql`-${membershipPlans.durationDays}` }).where(inArray(membershipPlans.id, kept))
    for (const [position, plan] of plans.entries()) {
      const values = { durationDays: plan.durationDays, priceMinor: plan.priceMinor, listPriceMinor: plan.listPriceMinor, creditPrice: plan.creditPrice === null ? null : String(plan.creditPrice), enabled: plan.enabled, position, updatedAt: new Date() }
      const updated = plan.id
        ? await tx.update(membershipPlans).set(values).where(and(eq(membershipPlans.id, plan.id), eq(membershipPlans.tierId, tierId))).returning({ id: membershipPlans.id })
        : []
      if (!updated.length) await tx.insert(membershipPlans).values({ id: `plan_${crypto.randomUUID()}`, tierId, currency: 'CNY', ...values })
    }
    return tx.select().from(membershipPlans).where(eq(membershipPlans.tierId, tierId)).orderBy(asc(membershipPlans.durationDays))
  }

  #values(input: ParsedTier) {
    return {
      name: input.name,
      description: input.description || null,
      highlights: input.highlights,
      windowHours: input.windowHours,
      imageLimit: input.imageLimit,
      videoLimit: input.videoLimit,
      tokenLimit: input.tokenLimit,
      storageQuotaBytes: input.storageQuotaBytes,
    }
  }

  async #countAssigned(tierId: string): Promise<number> {
    const [row] = await this.db.execute<{ accounts: number }>(sql`select count(*)::int as accounts from accounts
      where membership_tier_id = ${tierId} and deleted_at is null
        and (membership_expires_at is null or membership_expires_at > now())`)
    return row?.accounts ?? 0
  }

  async #audit(tx: MinaDbTransaction, actor: AuthActor, action: string, metadata: Record<string, unknown>) {
    await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: actor.userId,
      metadata: { action, ...metadata } })
  }
}
