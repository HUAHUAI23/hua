import { createCipheriv, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import type { accountSchemas } from '../contracts/account.ts'
import type { CloudDatabase } from '../db/client.ts'
import { accounts, authEvents, authRateLimits, registrationIpBlocks, smsChallenges, users } from '../db/schema.ts'
import { AuthError } from './errors.ts'

type SendSms = ReturnType<typeof accountSchemas.SendSmsCode.parse>
type VerifySms = Omit<ReturnType<typeof accountSchemas.VerifySms.parse>, 'user_code'>
const MAX_ATTEMPTS = 5

/** Only the delivery provider receives a plaintext code. */
export interface SmsProvider {
  normalizePhone?(phone: string): string
  verifyCaptcha(token: string, ip: string): Promise<boolean>
  send(phone: string, code: string): Promise<void>
}

function limited(until: Date, now: Date) {
  const seconds = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 1000))
  return new AuthError('HUA_AUTH_RATE_LIMITED', 429, 'Wait before requesting another code', true, seconds)
}

function unavailable() {
  return new AuthError('HUA_AUTH_SMS_UNAVAILABLE', 503, 'SMS verification is temporarily unavailable', true)
}

/** Stores only keyed identifiers, encrypted phones and challenge-specific code digests. */
export class SmsService {
  readonly #db: CloudDatabase
  readonly #provider: SmsProvider
  readonly #now: () => Date
  readonly #key: Buffer
  readonly #encryptionKey: Buffer

  constructor(db: CloudDatabase, provider: SmsProvider, secret: Uint8Array, now = () => new Date()) {
    if (secret.byteLength < 32) throw new Error('SMS requires at least 32 secret bytes')
    this.#db = db
    this.#provider = provider
    this.#now = now
    this.#key = createHmac('sha256', secret).update('hua:sms:digest:v1').digest()
    this.#encryptionKey = createHmac('sha256', secret).update('hua:sms:phone:v1').digest()
  }

  #digest(...parts: string[]) {
    return createHmac('sha256', this.#key).update(JSON.stringify(parts)).digest('hex')
  }

  #encrypt(phone: string) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.#encryptionKey, nonce)
    const ciphertext = Buffer.concat([cipher.update(phone, 'utf8'), cipher.final()])
    return 'v1.' + Buffer.concat([nonce, ciphertext, cipher.getAuthTag()]).toString('base64url')
  }

  /** A denied request never moves the end of the current window. */
  async #limit(subjectHash: string, purpose: string, max: number, seconds: number, now: Date) {
    const expired = sql`${authRateLimits.expiresAt} <= ${now.toISOString()}`
    const [window] = await this.#db.insert(authRateLimits).values({
      id: uuidv7(), subjectHash, purpose, attempts: 1, expiresAt: new Date(now.getTime() + seconds * 1000),
    }).onConflictDoUpdate({
      target: [authRateLimits.subjectHash, authRateLimits.purpose],
      set: {
        attempts: sql`case when ${expired} then 1 else ${authRateLimits.attempts} + 1 end`,
        expiresAt: sql`case when ${expired} then excluded.expires_at else ${authRateLimits.expiresAt} end`,
      },
    }).returning()
    if (!window) throw unavailable()
    if (window.attempts > max) throw limited(window.expiresAt, now)
    return window
  }

  async #allowRegistration(db: Pick<CloudDatabase, 'select'>, ipHash: string, now: Date) {
    const [block] = await db.select().from(registrationIpBlocks).where(and(
      eq(registrationIpBlocks.ipHash, ipHash), gt(registrationIpBlocks.expiresAt, now),
    ))
    if (block) throw limited(block.expiresAt, now)
  }

  /** Reserves the cooldown before delivery. A failed send cannot activate a challenge. */
  async send({ phone, purpose, captcha }: SendSms, ip: string) {
    if (this.#provider.normalizePhone) phone = this.#provider.normalizePhone(phone)
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new AuthError('HUA_AUTH_BAD_REQUEST', 400, 'Use an international phone number')
    const ipHash = this.#digest('ip', ip)
    const phoneHash = this.#digest('phone', phone)
    const requested = this.#now()
    await this.#limit(ipHash, 'sms:request', 20, 600, requested)
    if (purpose === 'register') await this.#allowRegistration(this.#db, ipHash, requested)
    const valid = await this.#provider.verifyCaptcha(captcha, ip).catch(() => { throw unavailable() })
    if (!valid) throw new AuthError('HUA_AUTH_BAD_REQUEST', 400, 'Complete the security verification again')

    const now = this.#now()
    // Registration and login share the same delivery budget, even on ambiguous timeouts.
    const cooldown = await this.#limit(phoneHash, 'sms:cooldown', 1, 60, now)
    await this.#limit(phoneHash, 'sms:hour', 10, 3600, now)
    const global = this.#digest('global')
    await this.#limit(global, 'sms:minute', 100, 60, now)
    await this.#limit(global, 'sms:day', 10_000, 86400, now)
    const id = uuidv7()
    const code = randomInt(1_000_000).toString().padStart(6, '0')
    const expiresAt = new Date(now.getTime() + 300_000)
    await this.#provider.send(phone, code).catch(() => { throw unavailable() })

    await this.#db.transaction(async tx => {
      // A delayed provider response must not replace a newer send.
      const [current] = await tx.select().from(authRateLimits).where(eq(authRateLimits.id, cooldown.id)).for('update')
      if (!current || current.expiresAt.getTime() !== cooldown.expiresAt.getTime() || expiresAt <= this.#now()) throw unavailable()
      await tx.update(smsChallenges).set({ consumedAt: now }).where(and(
        eq(smsChallenges.phoneHash, phoneHash), eq(smsChallenges.purpose, purpose),
        isNull(smsChallenges.consumedAt), gt(smsChallenges.expiresAt, now),
      ))
      await tx.insert(smsChallenges).values({
        id, phoneHash, purpose, expiresAt, createdAt: now, phoneEncrypted: this.#encrypt(phone),
        codeHash: this.#digest('code', id, phoneHash, purpose, code),
      })
      await tx.insert(authEvents).values({ id: uuidv7(), subjectHash: phoneHash, eventType: 'sms_sent', createdAt: now })
    })
    return { challenge_id: id, expires_at: expiresAt.toISOString() }
  }

  /** Commits failed attempts as well as single-use verification and account creation. */
  async verify({ challenge_id, code, confirm_registration }: VerifySms, ip: string) {
    const ipHash = this.#digest('ip', ip)
    await this.#limit(ipHash, 'sms:verify', 60, 600, this.#now())
    const invalid = new AuthError('HUA_AUTH_SMS_INVALID', 401, 'The SMS code is invalid or expired')
    const result = await this.#db.transaction(async tx => {
      const target = eq(smsChallenges.id, challenge_id)
      const [challenge] = await tx.select().from(smsChallenges).where(target).for('update')
      const now = this.#now()
      if (!challenge || challenge.consumedAt || challenge.expiresAt <= now) return invalid
      const { id, phoneHash, phoneEncrypted, purpose, attempts, expiresAt } = challenge
      if (attempts >= MAX_ATTEMPTS) return limited(expiresAt, now)
      if (purpose === 'register') {
        if (!confirm_registration) return new AuthError('HUA_AUTH_BAD_REQUEST', 400, 'Confirm registration to continue')
        await this.#allowRegistration(tx, ipHash, now)
      }

      const audit = { id: uuidv7(), subjectHash: phoneHash, createdAt: now }
      const digest = this.#digest('code', id, phoneHash, purpose, code)
      if (!timingSafeEqual(Buffer.from(digest), Buffer.from(challenge.codeHash))) {
        await tx.update(smsChallenges).set({ attempts: attempts + 1 }).where(target)
        await tx.insert(authEvents).values({ ...audit, eventType: 'sms_failed' })
        return attempts + 1 >= MAX_ATTEMPTS ? limited(expiresAt, now) : invalid
      }

      await tx.update(smsChallenges).set({ consumedAt: now }).where(target)
      if (purpose === 'register') {
        const userId = uuidv7()
        const [created] = await tx.insert(users).values({
          id: userId, phoneHash, phoneEncrypted, displayName: 'Hua', createdAt: now,
        }).onConflictDoNothing({ target: users.phoneHash }).returning({ id: users.id })
        if (!created) return new AuthError('HUA_AUTH_BAD_REQUEST', 400, 'This number is already registered')
        await tx.insert(accounts).values({ id: uuidv7(), ownerUserId: userId, createdAt: now, updatedAt: now })
        await tx.insert(authEvents).values({ ...audit, eventType: 'sms_registered', userId })
        return { userId }
      }

      const [user] = await tx.select({ userId: users.id }).from(users)
        .innerJoin(accounts, eq(accounts.ownerUserId, users.id))
        .where(and(eq(users.phoneHash, phoneHash), eq(users.status, 'active'), eq(accounts.status, 'active')))
      if (!user) return invalid
      await tx.insert(authEvents).values({ ...audit, eventType: 'sms_login', userId: user.userId })
      return user
    })
    if (result instanceof AuthError) throw result
    return result
  }
}
