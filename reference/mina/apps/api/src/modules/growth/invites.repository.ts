import {
  InvitationChannelSchema,
  InvitationRejectReasonSchema,
  InvitationRewardStatusSchema,
  InviterSkipReasonSchema,
  type AccountInvitationListResponse,
  type AccountInviteOverview,
  type InvitationChannel,
  type InvitationRejectReason,
  type InvitationRewardStatus,
  type InvitePolicyConfig,
  type InviterSkipReason,
  type QuotaReward,
  INVITE_CODE_LENGTH,
} from '@mina/contracts/modules/growth'
import { and, eq, sql } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { accounts, invitations, inviteCodes, quotaGrants, users } from '../../db/schema'

/** Crockford base32. 32 divides 256, so `byte % 32` draws every character equally often. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
/** Eight characters: about 1.1e12 codes, unguessable at the rate the lookup limiter allows. */
export const generateInviteCode = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(INVITE_CODE_LENGTH))
  return Array.from(bytes, byte => ALPHABET[byte % ALPHABET.length]).join('')
}

const isUniqueViolation = (error: unknown): boolean => {
  const cause = error instanceof Error ? error.cause ?? error : error
  return Boolean(cause && typeof cause === 'object' && 'code' in cause && cause.code === '23505')
}

const iso = (value: unknown): string => new Date(value as string | Date).toISOString()
const reward = (image: unknown, video: unknown, token: unknown): QuotaReward =>
  ({ image: Number(image ?? 0), video: Number(video ?? 0), token: Number(token ?? 0) })
/** A value an older build wrote reads as absent rather than failing the whole page. */
const known = <T extends string>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, value: unknown): T | undefined => {
  const parsed = schema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

/** What an inviter may see about the person they invited: enough to recognise, not to contact. */
export const maskInvitee = (user: { displayName?: string | null; phone?: string | null; email?: string | null; username?: string | null }): string => {
  const name = user.displayName?.trim()
  if (name) return `${Array.from(name)[0]}${'*'.repeat(Math.min(Math.max(Array.from(name).length - 1, 1), 2))}`
  if (user.phone) {
    const digits = user.phone.slice(-11)
    return `${digits.slice(0, 3)}****${digits.slice(-4)}`
  }
  if (user.email) {
    const [local = '', domain = ''] = user.email.split('@')
    return `${local.slice(0, 2)}***@${domain}`
  }
  return `${(user.username ?? 'user').slice(0, 2)}***`
}

export interface Inviter { accountId: string; ownerUserId: string; name?: string }

export interface InvitationRecord {
  id: string
  inviterAccountId: string
  inviteeAccountId: string
  rewardStatus: InvitationRewardStatus
  policySnapshot: InvitePolicyConfig
}

const cursorOf = (createdAt: string, id: string) => Buffer.from(`${createdAt}|${id}`).toString('base64url')
const parseCursor = (cursor: string | undefined): { createdAt: string; id: string } | undefined => {
  if (!cursor) return undefined
  const [createdAt, id] = Buffer.from(cursor, 'base64url').toString().split('|')
  return createdAt && id && !Number.isNaN(Date.parse(createdAt)) ? { createdAt, id } : undefined
}

export class DrizzleInvitesRepository {
  constructor(private readonly db: MinaDbClient) {}

  async codeFor(accountId: string): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const [existing] = await this.db.select({ code: inviteCodes.code }).from(inviteCodes).where(eq(inviteCodes.accountId, accountId))
      if (existing) return existing.code
      // Covers both a concurrent first visit and a code collision; the next turn sorts out which.
      await this.db.insert(inviteCodes).values({ accountId, code: generateInviteCode() }).onConflictDoNothing()
    }
    throw new Error('Could not allocate an invitation code.')
  }

  async rotate(accountId: string): Promise<string> {
    await this.codeFor(accountId)
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const code = generateInviteCode()
        await this.db.update(inviteCodes).set({ code, updatedAt: new Date() }).where(eq(inviteCodes.accountId, accountId))
        return code
      } catch (error) {
        if (!isUniqueViolation(error)) throw error
      }
    }
    throw new Error('Could not allocate an invitation code.')
  }

  async findInviter(code: string): Promise<Inviter | undefined> {
    const [row] = await this.db
      .select({ accountId: accounts.id, ownerUserId: accounts.ownerUserId, displayName: users.displayName, phone: users.phone, email: users.email, username: users.username, status: users.status })
      .from(inviteCodes)
      .innerJoin(accounts, eq(accounts.id, inviteCodes.accountId))
      .innerJoin(users, eq(users.id, accounts.ownerUserId))
      .where(and(eq(inviteCodes.code, code), sql`${accounts.deletedAt} is null`, sql`${users.deletedAt} is null`))
      .limit(1)
    if (!row || row.status === 'blocked') return undefined
    return {
      accountId: row.accountId,
      ownerUserId: row.ownerUserId,
      name: row.displayName?.trim() || maskInvitee(row),
    }
  }

  /** Whether the invitee arrived from an address the inviter has registered or signed in from lately. */
  async sharesAddress(inviterUserId: string, ipAddress: string): Promise<boolean> {
    const [row] = await this.db.execute<{ shared: boolean }>(sql`select
      exists (select 1 from users where id = ${inviterUserId} and registered_ip_address = ${ipAddress})
      or exists (select 1 from sessions where user_id = ${inviterUserId} and ip_address = ${ipAddress}
        and created_at > now() - interval '30 days') as shared`)
    return Boolean(row?.shared)
  }

  /** Writes the relationship. A person already invited keeps their first one: returns nothing. */
  async createInvitation(input: {
    inviterAccountId: string; inviteeUserId: string; inviteeAccountId: string
    channel: InvitationChannel; inviteCode: string; sameIp: boolean
    rewardStatus: 'none' | 'pending' | 'rejected'; rejectReason?: InvitationRejectReason; policy: InvitePolicyConfig
  }): Promise<InvitationRecord | undefined> {
    const [row] = await this.db.insert(invitations).values({
      id: `invitation_${crypto.randomUUID()}`,
      inviterAccountId: input.inviterAccountId,
      inviteeUserId: input.inviteeUserId,
      inviteeAccountId: input.inviteeAccountId,
      channel: input.channel,
      inviteCode: input.inviteCode,
      sameIp: input.sameIp,
      rewardStatus: input.rewardStatus,
      rejectReason: input.rejectReason ?? null,
      policySnapshot: input.policy,
      ...(input.rewardStatus !== 'pending' ? { settledAt: new Date() } : {}),
    }).onConflictDoNothing().returning()
    return row
  }

  async pendingForInvitee(userId: string): Promise<InvitationRecord | undefined> {
    const [row] = await this.db.select().from(invitations)
      .where(and(eq(invitations.inviteeUserId, userId), eq(invitations.rewardStatus, 'pending'))).limit(1)
    return row
  }

  /**
   * Pending invitations whose trigger already happened: the invitee verified a phone, or
   * registered under a `registration` trigger, while the growth switch was off and the
   * settlement hook did not run.
   */
  async strandedPending(limit: number): Promise<string[]> {
    const rows = await this.db.execute<{ id: string }>(sql`select i.id from invitations i
      join users u on u.id = i.invitee_user_id
      where i.reward_status = 'pending'
        and (u.phone is not null or i.policy_snapshot->>'rewardTrigger' = 'registration')
      order by i.created_at limit ${limit}`)
    return rows.map(row => row.id)
  }

  /**
   * Pays an invitation out exactly once. The inviter's advisory lock serialises the cap
   * check against that inviter's other settlements, wherever they run.
   */
  async settle(invitationId: string): Promise<{ inviterAccountId: string; inviteeAccountId: string } | undefined> {
    return this.db.transaction(async tx => {
      const [invitation] = await tx.select().from(invitations).where(eq(invitations.id, invitationId)).for('update')
      if (!invitation || invitation.rewardStatus !== 'pending') return undefined
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`invite-settle:${invitation.inviterAccountId}`}))`)
      const policy = invitation.policySnapshot
      // A ban that landed while the invitation waited stops the inviter's reward, not the welcome.
      const [inviter] = await tx.execute<{ blocked: boolean }>(sql`select (u.status = 'blocked' or u.deleted_at is not null or a.deleted_at is not null) as blocked
        from accounts a join users u on u.id = a.owner_user_id where a.id = ${invitation.inviterAccountId}`)
      let skip: InviterSkipReason | undefined = inviter?.blocked !== false ? 'inviter_blocked' : undefined
      if (!skip && policy.maxRewardedInvites !== null) {
        const [count] = await tx.execute<{ rewarded: number }>(sql`select count(*)::int as rewarded from invitations
          where inviter_account_id = ${invitation.inviterAccountId} and reward_status = 'rewarded' and inviter_skip_reason is null`)
        if ((count?.rewarded ?? 0) >= policy.maxRewardedInvites) skip = 'limit_reached'
      }
      const expiresAt = policy.rewardValidDays === null ? null : sql`now() + make_interval(days => ${policy.rewardValidDays})`
      const grant = (accountId: string, source: 'invite_inviter' | 'invite_invitee', amounts: QuotaReward) =>
        amounts.image + amounts.video + amounts.token > 0
          ? tx.insert(quotaGrants).values({
            id: `grant_${crypto.randomUUID()}`, accountId, source, invitationId,
            imageGranted: amounts.image, imageRemaining: amounts.image,
            videoGranted: amounts.video, videoRemaining: amounts.video,
            tokenGranted: amounts.token, tokenRemaining: amounts.token,
            expiresAt,
          })
          : undefined
      // A capped or banned inviter earns nothing, but the person they brought still gets the welcome.
      if (!skip) await grant(invitation.inviterAccountId, 'invite_inviter', policy.inviterReward)
      await grant(invitation.inviteeAccountId, 'invite_invitee', policy.inviteeReward)
      await tx.update(invitations).set({
        rewardStatus: 'rewarded',
        inviterSkipReason: skip ?? null,
        settledAt: new Date(),
      }).where(eq(invitations.id, invitationId))
      return { inviterAccountId: invitation.inviterAccountId, inviteeAccountId: invitation.inviteeAccountId }
    })
  }

  async overview(accountId: string): Promise<Pick<AccountInviteOverview, 'stats' | 'rewards'>> {
    const [[stats], [totals]] = await Promise.all([
      this.db.execute<{ invited: number; rewarded: number; pending: number; unrewarded: number }>(sql`select
        count(*)::int as invited,
        (count(*) filter (where reward_status = 'rewarded' and inviter_skip_reason is null))::int as rewarded,
        (count(*) filter (where reward_status = 'pending'))::int as pending,
        (count(*) filter (where reward_status <> 'pending' and not (reward_status = 'rewarded' and inviter_skip_reason is null)))::int as unrewarded
        from invitations where inviter_account_id = ${accountId}`),
      this.db.execute<Record<string, string | number>>(sql`select
        coalesce(sum(image_granted), 0) as gi, coalesce(sum(video_granted), 0) as gv, coalesce(sum(token_granted), 0) as gt,
        coalesce(sum(image_granted - image_remaining), 0) as ui, coalesce(sum(video_granted - video_remaining), 0) as uv,
        coalesce(sum(token_granted - token_remaining), 0) as ut,
        coalesce(sum(image_remaining) filter (where expires_at is null or expires_at > now()), 0) as ri,
        coalesce(sum(video_remaining) filter (where expires_at is null or expires_at > now()), 0) as rv,
        coalesce(sum(token_remaining) filter (where expires_at is null or expires_at > now()), 0) as rt
        from quota_grants where account_id = ${accountId} and source = 'invite_inviter'`),
    ])
    return {
      stats: stats ?? { invited: 0, rewarded: 0, pending: 0, unrewarded: 0 },
      rewards: {
        granted: reward(totals?.gi, totals?.gv, totals?.gt),
        used: reward(totals?.ui, totals?.uv, totals?.ut),
        remaining: reward(totals?.ri, totals?.rv, totals?.rt),
      },
    }
  }

  async list(accountId: string, query: { limit: number; cursor?: string | undefined }): Promise<AccountInvitationListResponse> {
    const after = parseCursor(query.cursor)
    const rows = await this.db.execute<{
      id: string; invitee_user_id: string; channel: string; reward_status: string; reject_reason: string | null
      inviter_skip_reason: string | null; created_at: string
      display_name: string | null; phone: string | null; email: string | null; username: string | null
      image_granted: number | null; image_remaining: number | null; video_granted: number | null; video_remaining: number | null
      token_granted: string | number | null; token_remaining: string | number | null; expires_at: string | null
    }>(sql`select i.id, i.invitee_user_id, i.channel, i.reward_status, i.reject_reason, i.inviter_skip_reason,
        to_json(i.created_at) #>> '{}' as created_at,
        u.display_name, u.phone, u.email, u.username,
        g.image_granted, g.image_remaining, g.video_granted, g.video_remaining, g.token_granted, g.token_remaining,
        to_json(g.expires_at) #>> '{}' as expires_at
      from invitations i
      join users u on u.id = i.invitee_user_id
      left join quota_grants g on g.invitation_id = i.id and g.source = 'invite_inviter'
      where i.inviter_account_id = ${accountId}
        ${after ? sql`and (i.created_at, i.id) < (${after.createdAt}::timestamptz, ${after.id})` : sql``}
      order by i.created_at desc, i.id desc
      limit ${query.limit + 1}`)
    const page = rows.slice(0, query.limit)
    const last = page.at(-1)
    return {
      items: page.map(row => {
        const rejectReason = known(InvitationRejectReasonSchema, row.reject_reason)
        const inviterSkipReason = known(InviterSkipReasonSchema, row.inviter_skip_reason)
        return {
          id: row.id,
          invitee: { userId: row.invitee_user_id, name: maskInvitee({ displayName: row.display_name, phone: row.phone, email: row.email, username: row.username }) },
          createdAt: iso(row.created_at),
          channel: known(InvitationChannelSchema, row.channel) ?? 'link',
          rewardStatus: known(InvitationRewardStatusSchema, row.reward_status) ?? 'none',
          ...(rejectReason ? { rejectReason } : {}),
          ...(inviterSkipReason ? { inviterSkipReason } : {}),
          ...(row.image_granted !== null ? { reward: {
            granted: reward(row.image_granted, row.video_granted, row.token_granted),
            remaining: reward(row.image_remaining, row.video_remaining, row.token_remaining),
            ...(row.expires_at ? { expiresAt: iso(row.expires_at) } : {}),
          } } : {}),
        }
      }),
      ...(rows.length > query.limit && last ? { nextCursor: cursorOf(last.created_at, last.id) } : {}),
    }
  }
}
