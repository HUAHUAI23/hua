import { createHash, randomBytes } from 'node:crypto'
import {
  CreateVoucherBatchSchema, RedeemVoucherSchema,
  type VoucherBatchListQuery, type VoucherRedemptionQuery,
} from '@mina/contracts/modules/growth'
import type { SecretBox } from '../../lib/crypto/secret-box'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin, assertNotImpersonated } from '../accounts/authorization'
import { DrizzleVoucherRepository } from './voucher.repository'
import { voucherErrors } from './voucher.errors'

const RECOVERY_MS = 24 * 60 * 60 * 1000
const codeAad = (batchId: string) => `voucher-batch:${batchId}:codes`
const normalizeCode = (code: string) => code.trim().toUpperCase().replace(/[\s-]/g, '')
const digestCode = (code: string) => createHash('sha256').update(normalizeCode(code)).digest('hex')

const newCode = () => {
  const raw = randomBytes(16).toString('hex').toUpperCase()
  const groups = raw.match(/.{1,4}/g) ?? []
  return `MINA-${groups.join('-')}`
}

const masked = (code: string) => `MINA-••••-••••-••••-••••-••••-••••-••••-${code.slice(-4)}`

export class VoucherService {
  constructor(
    private readonly repository: DrizzleVoucherRepository,
    private readonly secretBox: SecretBox | null,
    private readonly forgetMembership: (accountId: string) => void,
    private readonly now = () => new Date(),
  ) {}

  async createBatch(actor: AuthActor, raw: unknown) {
    assertAdmin(actor)
    const input = CreateVoucherBatchSchema.parse(raw)
    if (!this.secretBox) throw voucherErrors.codesUnavailable()
    const now = this.now()
    const batchId = `vbatch_${crypto.randomUUID()}`
    const codes = Array.from({ length: input.quantity }, newCode)
    const codeRows = codes.map(code => ({
      id: `vcode_${crypto.randomUUID()}`,
      digest: digestCode(code),
      maskedCode: masked(code),
    }))
    const requestHash = createHash('sha256').update(JSON.stringify({
      rewardType: input.rewardType, tierId: input.tierId ?? null, membershipDays: input.membershipDays ?? null,
      creditAmount: input.creditAmount ?? null, quantity: input.quantity, expiresInDays: input.expiresInDays,
      note: input.note ?? null,
    })).digest('hex')
    let sealedCodes
    try {
      sealedCodes = this.secretBox.seal(JSON.stringify(codes), codeAad(batchId))
    } catch {
      throw voucherErrors.codesUnavailable()
    }
    const recoverableUntil = new Date(now.getTime() + RECOVERY_MS)
    const created = await this.repository.createBatch({ actorUserId: actor.userId, batchId, codes: codeRows, input, now, recoverableUntil, requestHash, sealedCodes })
    let responseCodes = codes
    if (!created.created) {
      if (!created.sealedCodes || !created.recoverableUntil || created.recoverableUntil.getTime() <= now.getTime()) throw voucherErrors.codesExpired()
      try {
        const recovered = JSON.parse(this.secretBox.open(created.sealedCodes, codeAad(created.batchId))) as unknown
        if (!Array.isArray(recovered) || recovered.some(code => typeof code !== 'string') || recovered.length < 1 || recovered.length > input.quantity) throw new Error('Invalid recovered code payload')
        responseCodes = recovered
      } catch {
        throw voucherErrors.codesUnavailable()
      }
    }
    const item = await this.repository.batch(created.batchId)
    if (!item) throw voucherErrors.batchNotFound()
    return { ...item, codes: responseCodes }
  }

  async batch(actor: AuthActor, id: string) {
    assertAdmin(actor)
    const item = await this.repository.batch(id)
    if (!item) throw voucherErrors.batchNotFound()
    return item
  }

  listBatches(actor: AuthActor, query: VoucherBatchListQuery) {
    assertAdmin(actor)
    return this.repository.listBatches(query)
  }

  async revokeBatch(actor: AuthActor, id: string) {
    assertAdmin(actor)
    return { success: true as const, revokedCount: await this.repository.revokeBatch(id, actor.userId, this.now()) }
  }

  listRedemptions(actor: AuthActor, query: VoucherRedemptionQuery) {
    assertAdmin(actor)
    return this.repository.listRedemptions(query)
  }

  async redeem(actor: AuthActor, raw: unknown) {
    assertNotImpersonated(actor)
    const { code } = RedeemVoucherSchema.parse(raw)
    const item = await this.repository.redeem(actor, digestCode(code), this.now())
    if (item.rewardType === 'membership') this.forgetMembership(actor.accountId)
    return { item }
  }

  accountRedemptions(actor: AuthActor, cursor?: string) {
    return this.repository.accountRedemptions(actor.accountId, cursor)
  }
}
