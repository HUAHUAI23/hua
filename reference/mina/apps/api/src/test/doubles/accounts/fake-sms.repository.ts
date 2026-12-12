import type { AuthRateLimit, SmsChallenge, SmsRepository } from '../../../modules/accounts/sms/sms.repository'

export class FakeSmsRepository implements SmsRepository {
  readonly limits = new Map<string, { count: number; expiresAt: Date }>()
  readonly challenges = new Map<string, SmsChallenge>()
  async consumeRateLimit(input: AuthRateLimit, now: Date) {
    const prior = this.limits.get(input.key)
    const row = !prior || prior.expiresAt <= now
      ? { count: 1, expiresAt: new Date(now.getTime() + input.windowSeconds * 1000) }
      : { ...prior, count: Math.min(prior.count + 1, Math.max(prior.count, input.limit + 1)) }
    this.limits.set(input.key, row)
    return { allowed: row.count <= input.limit, retryAfterSeconds: Math.max(1, Math.ceil((row.expiresAt.getTime() - now.getTime()) / 1000)) }
  }
  async saveChallenge(challenge: SmsChallenge) { this.challenges.set(challenge.key, structuredClone(challenge)) }
  async activateChallenge(key: string, id: string) {
    const row = this.challenges.get(key)
    if (row?.id === id) row.active = true
  }
  async deleteChallenge(key: string, id: string) {
    if (this.challenges.get(key)?.id === id) this.challenges.delete(key)
  }
  async consumeChallenge(input: { key: string; id: string; codeHash: string; now: Date }) {
    const row = this.challenges.get(input.key)
    if (!row || !row.active || row.id !== input.id || row.expiresAt <= input.now || row.attemptsRemaining <= 0) return false
    const matches = row.codeHash === input.codeHash
    row.attemptsRemaining--
    if (matches || row.attemptsRemaining === 0) this.challenges.delete(input.key)
    return matches
  }
  async deleteExpired(now: Date) {
    for (const [key, row] of this.challenges) if (row.expiresAt <= now) this.challenges.delete(key)
    for (const [key, row] of this.limits) if (row.expiresAt <= now) this.limits.delete(key)
  }
}
