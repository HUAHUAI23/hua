import { createCipheriv, createHmac, randomBytes, randomInt } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import type { accountSchemas } from '../contracts/account.ts'
import type { CloudDatabase } from '../db/client.ts'
import { authEvents, authRateLimits, registrationIpBlocks, smsChallenges } from '../db/schema.ts'
import { AuthError } from './errors.ts'

type SendSms = ReturnType<typeof accountSchemas.SendSmsCode.parse>

/** Only the delivery provider receives a plaintext code. */
export interface SmsProvider {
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

  async #allowRegistration(ipHash: string, now: Date) {
    const [block] = await this.#db.select().from(registrationIpBlocks).where(and(
      eq(registrationIpBlocks.ipHash, ipHash), gt(registrationIpBlocks.expiresAt, now),
    ))
    if (block) throw limited(block.expiresAt, now)
  }

  /** Reserves the cooldown before delivery. A failed send cannot activate a challenge. */
  async send({ phone, purpose, captcha }: SendSms, ip: string) {
    if (!/^\+[1-9]\d{7,14}$/.test(phone)) throw new AuthError('HUA_AUTH_BAD_REQUEST', 400, 'Use an international phone number')
    const ipHash = this.#digest('ip', ip)
    const phoneHash = this.#digest('phone', phone)
    const requested = this.#now()
    await this.#limit(ipHash, 'sms:request', 20, 600, requested)
    if (purpose === 'register') await this.#allowRegistration(ipHash, requested)
    const valid = await this.#provider.verifyCaptcha(captcha, ip).catch(() => { throw unavailable() })
    if (!valid) throw new AuthError('HUA_AUTH_BAD_REQUEST', 400, 'Complete the security verification again')

    const now = this.#now()
    const cooldown = await this.#limit(phoneHash, 'sms:' + purpose, 1, 60, now)
    await this.#limit(phoneHash, 'sms:hour', 10, 3600, now)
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
}
