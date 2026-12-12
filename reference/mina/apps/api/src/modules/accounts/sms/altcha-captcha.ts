import { createHmac, randomInt } from 'node:crypto'
import { createChallenge, verifySolution } from 'altcha-lib'
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2'
import { z } from 'zod'
import type { RequestClientContext } from '../../../lib/http/request-client'
import type { SmsRepository } from './sms.repository'
import { AuthRateLimiter, rateLimitIdentity } from './auth-rate-limiter'

const hex = (length: number) => z.string().length(length).regex(/^[a-f0-9]+$/)
const PayloadSchema = z.object({
  challenge: z.object({
    parameters: z.object({
      algorithm: z.literal('PBKDF2/SHA-256'), cost: z.literal(1000), keyLength: z.literal(32),
      nonce: hex(32), salt: hex(32), keyPrefix: hex(32), keySignature: hex(64),
      expiresAt: z.number().int().positive(), data: z.object({ ip: hex(64), purpose: z.literal('sms') }).strict(),
    }).strict(),
    signature: hex(64),
  }).strict(),
  solution: z.object({ counter: z.number().int().min(0).max(100000), derivedKey: hex(64), time: z.number().nonnegative().optional() }),
})

/** PoW raises automation cost; it does not establish human identity. Single use is shared across replicas. */
export class AltchaCaptchaService {
  private readonly signatureSecret: string
  private readonly keySecret: string
  private readonly limiter: AuthRateLimiter
  constructor(private readonly repository: SmsRepository, secret: string) {
    if (secret.length < 32) throw new Error('ALTCHA requires a secret of at least 32 characters.')
    this.signatureSecret = createHmac('sha256', secret).update('mina:altcha:challenge:v2').digest('hex')
    this.keySecret = createHmac('sha256', secret).update('mina:altcha:solution:v2').digest('hex')
    this.limiter = new AuthRateLimiter(repository)
  }

  async create(client: RequestClientContext) {
    const ip = rateLimitIdentity(client.ipAddress ?? 'unknown')
    await this.limiter.enforce([{ key: `captcha:request:${ip}`, limit: 30, windowSeconds: 600 }])
    return createChallenge({ algorithm: 'PBKDF2/SHA-256', cost: 1000, counter: randomInt(800, 1600), deriveKey,
      expiresAt: new Date(Date.now() + 300000), hmacSignatureSecret: this.signatureSecret, hmacKeySignatureSecret: this.keySecret,
      data: { ip, purpose: 'sms' },
    })
  }

  async verify(token: string, client: RequestClientContext = {}): Promise<boolean> {
    if (token.length > 4096) return false
    let decoded: unknown
    try { decoded = JSON.parse(Buffer.from(token, 'base64').toString('utf8')) } catch { return false }
    const payload = PayloadSchema.safeParse(decoded)
    if (!payload.success) return false
    const { challenge, solution } = payload.data
    if (challenge.parameters.data.ip !== rateLimitIdentity(client.ipAddress ?? 'unknown') ||
      challenge.parameters.expiresAt * 1000 <= Date.now() || challenge.parameters.expiresAt * 1000 > Date.now() + 301000) return false
    // Fixed parameter schema plus key signatures keeps verification constant-cost even for hostile input.
    const result = await verifySolution({ challenge, solution: { counter: solution.counter, derivedKey: solution.derivedKey }, deriveKey, hmacSignatureSecret: this.signatureSecret, hmacKeySignatureSecret: this.keySecret })
    if (!result.verified) return false
    const used = await this.repository.consumeRateLimit({ key: `captcha:used:${challenge.signature}`, limit: 1, windowSeconds: 600 }, new Date())
    return used.allowed
  }
}
