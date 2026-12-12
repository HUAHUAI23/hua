export interface SmsChallenge {
  key: string
  id: string
  codeHash: string
  attemptsRemaining: number
  active: boolean
  expiresAt: Date
}

export interface AuthRateLimit {
  key: string
  limit: number
  windowSeconds: number
}

export interface SmsRepository {
  /** Must increment atomically, including on the first concurrent request. */
  consumeRateLimit(input: AuthRateLimit, now: Date): Promise<{ allowed: boolean; retryAfterSeconds: number }>
  saveChallenge(challenge: SmsChallenge): Promise<void>
  activateChallenge(key: string, id: string): Promise<void>
  deleteChallenge(key: string, id: string): Promise<void>
  /** Check, decrement attempts and consume on success in one transaction. */
  consumeChallenge(input: { key: string; id: string; codeHash: string; now: Date }): Promise<boolean>
  deleteExpired(now: Date): Promise<void>
}
