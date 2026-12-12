import { and, eq, isNull } from 'drizzle-orm'
import { MoguReferralConfigSchema, type SaveMoguReferralSettings } from '@mina/contracts/schemas/mogu-referral'
import type { MinaDbClient } from '../../db/client'
import { accounts, authEvents, invitations, systemSettings, users } from '../../db/schema'
import type { MoguReferralRepository } from './mogu-referral.repository'

const settingsKey = 'ai.mogu.referral'

export class DrizzleMoguReferralRepository implements MoguReferralRepository {
  constructor(private readonly db: MinaDbClient) {}

  async settings() {
    const [row] = await this.db.select().from(systemSettings).where(eq(systemSettings.key, settingsKey)).limit(1)
    return row ? { config: MoguReferralConfigSchema.parse(row.config), revision: row.revision } : undefined
  }

  async saveSettings(input: SaveMoguReferralSettings, actorId: string) {
    return this.db.transaction(async tx => {
      const values = { config: input.config, revision: input.expectedRevision + 1, updatedAt: new Date(), updatedByUserId: actorId }
      const changed = input.expectedRevision === 0
        ? await tx.insert(systemSettings).values({ key: settingsKey, ...values }).onConflictDoNothing().returning({ key: systemSettings.key })
        : await tx.update(systemSettings).set(values).where(and(eq(systemSettings.key, settingsKey), eq(systemSettings.revision, input.expectedRevision))).returning({ key: systemSettings.key })
      if (!changed.length) return false
      await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, userId: actorId, kind: 'admin_moderation', metadata: {
        action: 'mogu_referral.update', revision: input.expectedRevision + 1,
        portalHost: new URL(input.config.portalUrl).host, hasDefaultInviteCode: Boolean(input.config.defaultInviteCode),
      } })
      return true
    })
  }

  async userCode(userId: string) {
    const [row] = await this.db.select({ code: users.moguInviteCode }).from(users).where(and(eq(users.id, userId), isNull(users.deletedAt))).limit(1)
    return row ? row.code ?? '' : undefined
  }

  async saveUserCode(userId: string, inviteCode: string, actorId: string) {
    return this.db.transaction(async tx => {
      const changed = await tx.update(users).set({ moguInviteCode: inviteCode || null, updatedAt: new Date() })
        .where(and(eq(users.id, userId), isNull(users.deletedAt))).returning({ id: users.id })
      if (!changed.length) return false
      await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, userId: actorId, kind: 'admin_moderation', metadata: {
        action: 'mogu_invite_code.update', targetUserId: userId, hasInviteCode: Boolean(inviteCode),
      } })
      return true
    })
  }

  async directInviterCode(inviteeUserId: string) {
    // The relationship is independent of reward settlement and the growth feature switch.
    const [row] = await this.db.select({ code: users.moguInviteCode }).from(invitations)
      .innerJoin(accounts, eq(accounts.id, invitations.inviterAccountId))
      .innerJoin(users, eq(users.id, accounts.ownerUserId))
      .where(and(eq(invitations.inviteeUserId, inviteeUserId), isNull(accounts.deletedAt), isNull(users.deletedAt))).limit(1)
    return row?.code ?? undefined
  }
}
