import {
  InvitePolicyConfigSchema,
  MembershipAccessConfigSchema,
  SaveMembershipAccessSchema,
  type MembershipAccessConfig,
  type MembershipAccessView,
  type SaveMembershipAccess,
  SaveGrowthSwitchSchema,
  SaveInvitePolicySchema,
  SaveQuotaEnforcementSchema,
  type GrowthSwitchView,
  type InvitePolicyConfig,
  type InvitePolicyView,
  type QuotaEnforcementView,
  type SaveGrowthSwitch,
  type SaveInvitePolicy,
  type SaveQuotaEnforcement,
} from '@mina/contracts/modules/growth'
import { and, eq, inArray, sql } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { authEvents, systemSettings } from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import { appLogger, type AppLogger } from '../../lib/logger/logger'
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'
import type { AuthActor } from '../accounts/auth-context'
import { assertOperator } from '../accounts/authorization'
import type { StoredSettingRow } from '../system-settings/system-settings.repository'

const SWITCH_KEY = 'growth.enabled'
const ENFORCEMENT_KEY = 'growth.quota-enforcement'
const INVITE_POLICY_KEY = 'growth.invite-policy'
const ACCESS_KEY = 'growth.membership-access'
const CHANGE_CHANNEL = 'growth-settings'

/** The rows this service owns; the runtime-tuning refresh reads them in its own query. */
export const GROWTH_SETTING_KEYS = [SWITCH_KEY, ENFORCEMENT_KEY, INVITE_POLICY_KEY, ACCESS_KEY] as const

export const defaultInvitePolicy = (): InvitePolicyConfig => ({
  enabled: true,
  inviterReward: { image: 10, video: 5, token: 1_000_000 },
  inviteeReward: { image: 5, video: 2, token: 500_000 },
  rewardTrigger: 'phone_verified',
  rewardValidDays: 90,
  maxRewardedInvites: 50,
  rejectSameIp: true,
})

/**
 * Three days' trial on the default tier, then a membership is required. Switching growth on never
 * locks anyone out at once: every account without a membership that never had a trial starts one then.
 */
export const defaultMembershipAccess = (): MembershipAccessConfig => ({
  trial: { enabled: true, days: 3, tierId: null },
  requireMembership: true,
})

interface Stored<T> { config: T | null; revision: number; updatedAt: string }
type Flag = { enabled: boolean }
type Target = 'switch' | 'enforcement' | 'policy' | 'access'

const conflict = () => new HttpError(409, 'SYSTEM_SETTINGS_CONFLICT', {
  fallbackMessage: 'Configuration changed. Reload before saving again.',
  messageKey: 'api_error_system_settings_conflict',
})
const flagOf = (config: unknown): Flag | null => {
  const enabled = (config as { enabled?: unknown } | null)?.enabled
  return typeof enabled === 'boolean' ? { enabled } : null
}

/**
 * The growth module's switches. They are read on request paths, so they are served from
 * memory and never block. Keeping them fresh costs no query of its own: the runtime-tuning
 * refresh, which every replica already runs, reads these rows in the same statement and
 * hands them over through `applyRows`. A save applies at once on the saving replica and is
 * announced to the others over the realtime bridge when Redis is configured.
 */
export class GrowthSettingsService {
  #switch: Stored<Flag> | undefined
  #enforcement: Stored<Flag> | undefined
  #policy: Stored<InvitePolicyConfig> | undefined
  #access: Stored<MembershipAccessConfig> | undefined
  #stopChanges: (() => void) | undefined

  constructor(
    private readonly db: MinaDbClient,
    private readonly options: {
      bridge?: Pick<RealtimeBridge, 'publish' | 'subscribe'>
      logger?: Pick<AppLogger, 'warn'>
      /** Runs once on the saving replica when an administrator turns growth on. Not awaited. */
      onEnabled?: () => void
      /** Runs in the transaction that saves growth as on, so the switch and its effects commit together. */
      onActivate?: (tx: MinaDbTransaction) => Promise<void>
    } = {},
  ) {}

  /** The master switch. Off until an administrator turns growth on. */
  enabled(): boolean { return this.#switch?.config?.enabled ?? false }

  /** Quotas are checked and counted only while growth is on and enforcement is not switched off. */
  quotaActive(): boolean { return this.enabled() && (this.#enforcement?.config?.enabled ?? true) }

  invitePolicy(): InvitePolicyConfig { return this.#policy?.config ?? defaultInvitePolicy() }

  membershipAccess(): MembershipAccessConfig { return this.#access?.config ?? defaultMembershipAccess() }

  /** Accounts without a membership cannot use their own keys. Only while quotas apply. */
  requireMembership(): boolean { return this.quotaActive() && this.membershipAccess().requireMembership }

  /** The switch as committed, for a decision that must not act on a replica's stale copy. */
  async enabledIn(executor: MinaDbClient | MinaDbTransaction): Promise<boolean> {
    const [row] = await executor.select({ config: systemSettings.config }).from(systemSettings).where(eq(systemSettings.key, SWITCH_KEY))
    return flagOf(row?.config ?? null)?.enabled ?? false
  }

  /** Listens for saves on other replicas. Periodic freshness comes from `applyRows`. */
  start(): void {
    if (this.#stopChanges) return
    this.#stopChanges = this.options.bridge?.subscribe(CHANGE_CHANNEL, () => void this.refresh())
  }

  stop(): void {
    this.#stopChanges?.()
    this.#stopChanges = undefined
  }

  /** Rows read by someone else's query; unknown keys are ignored. */
  applyRows(rows: readonly StoredSettingRow[]): void {
    for (const row of rows) {
      const stored = { revision: row.revision, updatedAt: row.updatedAt }
      if (row.key === SWITCH_KEY) this.#apply('switch', { ...stored, config: flagOf(row.config) })
      else if (row.key === ENFORCEMENT_KEY) this.#apply('enforcement', { ...stored, config: flagOf(row.config) })
      else if (row.key === INVITE_POLICY_KEY) {
        // A row written by an older build can miss a newer field: treat it as no override.
        const parsed = row.config === null ? null : InvitePolicyConfigSchema.safeParse(row.config)
        this.#apply('policy', { ...stored, config: parsed?.success ? parsed.data : null })
      } else if (row.key === ACCESS_KEY) {
        const parsed = row.config === null ? null : MembershipAccessConfigSchema.safeParse(row.config)
        this.#apply('access', { ...stored, config: parsed?.success ? parsed.data : null })
      }
    }
  }

  /** A direct read, for administration screens and change announcements only. */
  async refresh(): Promise<void> {
    try {
      const rows = await this.db.select().from(systemSettings).where(inArray(systemSettings.key, [...GROWTH_SETTING_KEYS]))
      this.applyRows(rows.map(row => ({ key: row.key, config: row.config, revision: row.revision, updatedAt: row.updatedAt.toISOString() })))
    } catch (error) {
      // Keep serving the last known values; the next refresh retries.
      (this.options.logger ?? appLogger).warn({ error }, 'Growth settings refresh failed.')
    }
  }

  async switchView(actor: AuthActor): Promise<GrowthSwitchView> {
    assertOperator(actor)
    await this.refresh()
    return this.#flagView(this.#switch, this.enabled())
  }

  async saveSwitch(actor: AuthActor, raw: SaveGrowthSwitch): Promise<GrowthSwitchView> {
    assertOperator(actor)
    const input = SaveGrowthSwitchSchema.parse(raw)
    const next = { config: { enabled: input.enabled }, revision: input.expectedRevision + 1, updatedAt: new Date().toISOString() }
    const wasEnabled = this.enabled()
    // Saving "on" again is harmless: what activation does applies to each account once.
    await this.#write(SWITCH_KEY, actor, input.expectedRevision, next, input.enabled ? 'growth.enable' : 'growth.disable',
      input.enabled ? this.options.onActivate : undefined)
    this.#apply('switch', next)
    if (input.enabled && !wasEnabled) this.options.onEnabled?.()
    return this.#flagView(this.#switch, this.enabled())
  }

  async enforcementView(actor: AuthActor): Promise<QuotaEnforcementView> {
    assertOperator(actor)
    await this.refresh()
    return this.#flagView(this.#enforcement, this.#enforcement?.config?.enabled ?? true)
  }

  async saveEnforcement(actor: AuthActor, raw: SaveQuotaEnforcement): Promise<QuotaEnforcementView> {
    assertOperator(actor)
    const input = SaveQuotaEnforcementSchema.parse(raw)
    const next = { config: { enabled: input.enabled }, revision: input.expectedRevision + 1, updatedAt: new Date().toISOString() }
    await this.#write(ENFORCEMENT_KEY, actor, input.expectedRevision, next, input.enabled ? 'quota_enforcement.enable' : 'quota_enforcement.disable')
    this.#apply('enforcement', next)
    return this.#flagView(this.#enforcement, input.enabled)
  }

  async invitePolicyView(actor: AuthActor): Promise<InvitePolicyView> {
    assertOperator(actor)
    await this.refresh()
    return this.#policyView()
  }

  async saveInvitePolicy(actor: AuthActor, raw: SaveInvitePolicy): Promise<InvitePolicyView> {
    assertOperator(actor)
    const input = SaveInvitePolicySchema.parse(raw)
    const next = { config: input.config, revision: input.expectedRevision + 1, updatedAt: new Date().toISOString() }
    await this.#write(INVITE_POLICY_KEY, actor, input.expectedRevision, next, 'invite_policy.update')
    this.#apply('policy', next)
    return this.#policyView()
  }

  async membershipAccessView(actor: AuthActor): Promise<MembershipAccessView> {
    assertOperator(actor)
    await this.refresh()
    return this.#accessView()
  }

  async saveMembershipAccess(actor: AuthActor, raw: SaveMembershipAccess): Promise<MembershipAccessView> {
    assertOperator(actor)
    const input = SaveMembershipAccessSchema.parse(raw)
    if (input.config.trial.tierId) {
      const [tier] = await this.db.execute<{ id: string }>(sql`select id from membership_tiers where id = ${input.config.trial.tierId}`)
      if (!tier) throw new HttpError(404, 'MEMBERSHIP_TIER_NOT_FOUND', { fallbackMessage: 'Membership tier not found.', messageKey: 'api_error_membership_tier_not_found' })
    }
    const next = { config: input.config, revision: input.expectedRevision + 1, updatedAt: new Date().toISOString() }
    await this.#write(ACCESS_KEY, actor, input.expectedRevision, next, 'membership_access.update')
    this.#apply('access', next)
    return this.#accessView()
  }

  async #accessView(): Promise<MembershipAccessView> {
    const [stats] = await this.db.execute<{ without_membership: number; on_trial: number; trial_eligible: number }>(sql`
      select count(*) filter (where a.membership_tier_id is null or a.membership_expires_at <= now())::int as without_membership,
        count(*) filter (where a.membership_source = 'trial' and a.membership_tier_id is not null and a.membership_expires_at > now())::int as on_trial,
        count(*) filter (where (a.membership_tier_id is null or a.membership_expires_at <= now())
          and not exists (select 1 from membership_periods p where p.account_id = a.id and p.source = 'trial'))::int as trial_eligible
      from accounts a where a.deleted_at is null`)
    return {
      config: structuredClone(this.membershipAccess()),
      defaults: defaultMembershipAccess(),
      source: this.#access?.config ? 'database' : 'default',
      revision: this.#access?.revision ?? 0,
      ...(this.#access ? { updatedAt: this.#access.updatedAt } : {}),
      stats: { withoutMembership: stats?.without_membership ?? 0, onTrial: stats?.on_trial ?? 0, trialEligible: stats?.trial_eligible ?? 0 },
    }
  }

  async #write(key: string, actor: AuthActor, expectedRevision: number, next: Stored<unknown>, action: string,
    within?: (tx: MinaDbTransaction) => Promise<void>): Promise<void> {
    const saved = await this.db.transaction(async tx => {
      const values = { config: next.config as InvitePolicyConfig | MembershipAccessConfig | Flag | null, secret: null, revision: next.revision, updatedAt: new Date(next.updatedAt), updatedByUserId: actor.userId }
      const changed = expectedRevision === 0
        ? await tx.insert(systemSettings).values({ key, ...values }).onConflictDoNothing().returning({ key: systemSettings.key })
        : await tx.update(systemSettings).set(values)
          .where(and(eq(systemSettings.key, key), eq(systemSettings.revision, expectedRevision))).returning({ key: systemSettings.key })
      if (!changed.length) return false
      await within?.(tx)
      await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: actor.userId,
        metadata: { action, revision: next.revision, config: next.config } })
      return true
    })
    if (!saved) throw conflict()
    this.options.bridge?.publish(CHANGE_CHANNEL, { key, revision: next.revision })
  }

  #apply(target: Target, stored: Stored<Flag> | Stored<InvitePolicyConfig> | Stored<MembershipAccessConfig>): void {
    const current = target === 'switch' ? this.#switch : target === 'enforcement' ? this.#enforcement : target === 'policy' ? this.#policy : this.#access
    // Never step back to an older revision a slow read returned after a newer save.
    if (current && stored.revision < current.revision) return
    if (target === 'switch') this.#switch = stored as Stored<Flag>
    else if (target === 'enforcement') this.#enforcement = stored as Stored<Flag>
    else if (target === 'policy') this.#policy = stored as Stored<InvitePolicyConfig>
    else this.#access = stored as Stored<MembershipAccessConfig>
  }

  #flagView(stored: Stored<Flag> | undefined, enabled: boolean) {
    return { enabled, revision: stored?.revision ?? 0, ...(stored ? { updatedAt: stored.updatedAt } : {}) }
  }

  #policyView(): InvitePolicyView {
    return {
      config: structuredClone(this.invitePolicy()),
      defaults: defaultInvitePolicy(),
      source: this.#policy?.config ? 'database' : 'default',
      revision: this.#policy?.revision ?? 0,
      ...(this.#policy ? { updatedAt: this.#policy.updatedAt } : {}),
    }
  }
}
