import { timingSafeEqual } from 'node:crypto'
import { and, eq, lte, sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../../db/client'
import { authRateLimits, smsChallenges } from '../../../db/schema'
import type { AuthRateLimit, SmsChallenge, SmsRepository } from './sms.repository'

export class DrizzleSmsRepository implements SmsRepository {
  constructor(private readonly db: MinaDbClient) {}

  async consumeRateLimit(input: AuthRateLimit, now: Date) {
    const expiresAt = new Date(now.getTime() + input.windowSeconds * 1000)
    const [row] = await this.db.insert(authRateLimits).values({ key: input.key, count: 1, expiresAt })
      .onConflictDoUpdate({
        target: authRateLimits.key,
        set: {
          // Changing an admin limit must never lower the already-recorded usage.
          count: sql`case when ${authRateLimits.expiresAt} <= ${now.toISOString()} then 1 else least(${authRateLimits.count} + 1, greatest(${authRateLimits.count}, ${input.limit + 1})) end`,
          expiresAt: sql`case when ${authRateLimits.expiresAt} <= ${now.toISOString()} then ${expiresAt.toISOString()} else ${authRateLimits.expiresAt} end`,
        },
      }).returning()
    if (!row) throw new Error('Auth rate limit could not be recorded.')
    return { allowed: row.count <= input.limit, retryAfterSeconds: Math.max(1, Math.ceil((row.expiresAt.getTime() - now.getTime()) / 1000)) }
  }

  async saveChallenge(challenge: SmsChallenge) {
    await this.db.insert(smsChallenges).values(challenge)
      .onConflictDoUpdate({ target: smsChallenges.key, set: challenge })
  }

  async activateChallenge(key: string, id: string) {
    await this.db.update(smsChallenges).set({ active: true }).where(and(eq(smsChallenges.key, key), eq(smsChallenges.id, id)))
  }

  async deleteChallenge(key: string, id: string) {
    await this.db.delete(smsChallenges).where(and(eq(smsChallenges.key, key), eq(smsChallenges.id, id)))
  }

  async consumeChallenge(input: { key: string; id: string; codeHash: string; now: Date }) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(smsChallenges).where(eq(smsChallenges.key, input.key)).for('update')
      if (!row || !row.active || row.id !== input.id || row.expiresAt <= input.now || row.attemptsRemaining <= 0) return false
      const actual = Buffer.from(row.codeHash, 'hex')
      const expected = Buffer.from(input.codeHash, 'hex')
      const matches = actual.length === expected.length && timingSafeEqual(actual, expected)
      if (matches || row.attemptsRemaining === 1) {
        await tx.delete(smsChallenges).where(eq(smsChallenges.key, input.key))
      } else {
        await tx.update(smsChallenges).set({ attemptsRemaining: row.attemptsRemaining - 1 }).where(eq(smsChallenges.key, input.key))
      }
      return matches
    })
  }

  async deleteExpired(now: Date) {
    await this.db.delete(smsChallenges).where(lte(smsChallenges.expiresAt, now))
    await this.db.delete(authRateLimits).where(lte(authRateLimits.expiresAt, now))
  }
}
