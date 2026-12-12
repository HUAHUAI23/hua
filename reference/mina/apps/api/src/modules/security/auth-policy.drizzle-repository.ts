import { and, count, desc, eq, gt, gte, inArray, isNotNull, isNull } from 'drizzle-orm'
import type { AuthPolicy } from '@mina/contracts/modules/admin'
import type { MinaDbClient } from '../../db/client'
import { authEvents, authRateLimits, authSettings, registrationIpBlocks, sessions, userPasswordCredentials, users } from '../../db/schema'
import type { AuthControlAudit, AuthPolicyRepository } from './auth-policy.repository'

const auditValues = (audit: AuthControlAudit, metadata: Record<string, unknown> = {}) => ({
  id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation' as const,
  userId: audit.userId ?? null, ipAddress: audit.ip ?? null,
  metadata: { actorUserId: audit.actorId, action: audit.action, reason: audit.reason, ...metadata },
})

export class DrizzleAuthPolicyRepository implements AuthPolicyRepository {
  constructor(private readonly db: MinaDbClient) {}
  async readPolicy() {
    const [row] = await this.db.select().from(authSettings).where(eq(authSettings.id, 'global'))
    return row ? { policy: row.policy, revision: row.revision, updatedAt: row.updatedAt.toISOString() } : undefined
  }
  async savePolicy(policy: AuthPolicy, revision: number, audit: AuthControlAudit) {
    return this.db.transaction(async tx => {
      // Compare-and-swap also handles two admins creating the initial override concurrently.
      const values = { policy, revision: revision + 1, updatedAt: new Date(), updatedByUserId: audit.actorId }
      const changed = revision === 0
        ? await tx.insert(authSettings).values({ id: 'global', ...values }).onConflictDoNothing().returning({ id: authSettings.id })
        : await tx.update(authSettings).set(values).where(and(eq(authSettings.id, 'global'), eq(authSettings.revision, revision))).returning({ id: authSettings.id })
      if (!changed.length) return false
      await tx.insert(authEvents).values(auditValues(audit, { revision: revision + 1, policy }))
      return true
    })
  }
  async readLimits(keys: string[], now: Date) {
    if (!keys.length) return []
    return (await this.db.select().from(authRateLimits).where(and(inArray(authRateLimits.key, keys), gt(authRateLimits.expiresAt, now))))
      .map(r => ({ ...r, expiresAt: r.expiresAt.toISOString() }))
  }
  async findUser(id: string) {
    const [row] = await this.db.select({ id: users.id, phone: users.phone, username: users.username, email: users.email,
      registeredIp: users.registeredIpAddress, lockedUntil: userPasswordCredentials.lockedUntil, failedLoginCount: userPasswordCredentials.failedLoginCount })
      .from(users).leftJoin(userPasswordCredentials, eq(userPasswordCredentials.userId, users.id)).where(and(eq(users.id, id), isNull(users.deletedAt)))
    if (!row) return undefined
    const recent = await this.db.select({ ip: sessions.ipAddress }).from(sessions).where(and(eq(sessions.userId, id), isNotNull(sessions.ipAddress))).orderBy(desc(sessions.createdAt)).limit(25)
    return { id, phone: row.phone, username: row.username, email: row.email,
      passwordLockedUntil: row.lockedUntil?.toISOString() ?? null, failedLoginCount: row.failedLoginCount ?? 0,
      ips: [...new Set([row.registeredIp, ...recent.map(r => r.ip)].filter((ip): ip is string => Boolean(ip)))] }
  }
  async readIp(ip: string, since: Date, now: Date) {
    const [block] = await this.db.select().from(registrationIpBlocks).where(eq(registrationIpBlocks.ipAddress, ip))
    const start = block?.resetAt && block.resetAt > since ? block.resetAt : since
    const [row] = await this.db.select({ value: count() }).from(authEvents)
      .where(and(eq(authEvents.ipAddress, ip), eq(authEvents.kind, 'register_attempt'), gte(authEvents.createdAt, start)))
    return { blockedUntil: block && block.blockedUntil > now ? block.blockedUntil.toISOString() : null, attempts: row?.value ?? 0 }
  }
  async reset(keys: string[], audit: AuthControlAudit, passwordUserId?: string, registrationIp?: string) {
    await this.db.transaction(async tx => {
      const now = new Date()
      if (keys.length) await tx.delete(authRateLimits).where(inArray(authRateLimits.key, keys))
      if (passwordUserId) await tx.update(userPasswordCredentials).set({ failedLoginCount: 0, failedLoginWindowStartedAt: null, lastFailedAt: null, lockedUntil: null, updatedAt: now }).where(eq(userPasswordCredentials.userId, passwordUserId))
      if (registrationIp) await tx.insert(registrationIpBlocks).values({ ipAddress: registrationIp, reason: 'admin_reset', blockedUntil: now, resetAt: now, updatedAt: now })
        .onConflictDoUpdate({ target: registrationIpBlocks.ipAddress, set: { blockedUntil: now, resetAt: now, reason: 'admin_reset', updatedAt: now } })
      await tx.insert(authEvents).values(auditValues(audit, { clearedDimensions: keys.length }))
    })
  }
  async recentChanges() {
    const rows = await this.db.select().from(authEvents).where(eq(authEvents.kind, 'admin_moderation')).orderBy(desc(authEvents.createdAt)).limit(50)
    return rows.filter(r => String(r.metadata?.action).startsWith('auth_')).slice(0, 15).map(r => ({
      id: r.id, at: r.createdAt.toISOString(), actorId: typeof r.metadata?.actorUserId === 'string' ? r.metadata.actorUserId : null,
      reason: String(r.metadata?.reason ?? ''), action: String(r.metadata?.action ?? ''),
    }))
  }
}
