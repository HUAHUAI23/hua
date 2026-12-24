import { describe, expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import type { CallRef, Ledger, Model } from '../src/contracts/ledger.ts'

export const image: Model = { taskKind: 'image', model: 'sample', provider: 'fake' }
export const media = (): CallRef => ({ kind: 'media', id: uuidv7() })

type Fixture<Tx> = {
  account: string
  orderId: string
  ledger: Ledger<Tx>
  advanceTo: (date: Date) => void
  transact: <T>(run: (tx: Tx) => Promise<T>) => Promise<T>
  overview: (at?: Date) => Promise<{ balance: string; held: string; available: string; monthly_usage: string }>
  deltas: () => Promise<string[]>
}

/**
 * Each run gets a zero balance, a verified 100-credit order, version 1 entitlement and one credit per image.
 * The clock starts in December 2026. Holds last 60 seconds and can be renewed for 10 minutes in total.
 */
export function ledgerContract<Tx>(
  name: string, withFixture: (run: (fixture: Fixture<Tx>) => Promise<void>) => Promise<void>, skip = false,
) {
  describe.skipIf(skip)(name, () => {
    it('serializes competing holds and reconciles the net charge after retries and release', () => withFixture(async (
      { ledger, transact, account, orderId, overview, deltas },
    ) => {
      const grant = () => transact(tx => ledger.grant(tx, account, { kind: 'top_up', orderId }))
      const initial = await grant()
      expect(initial.balance).toBe(100n)
      const first = media()
      const reserve = (ref: CallRef, images: bigint) =>
        transact(tx => ledger.reserve(tx, account, ref, 1n, image, { images }))
      const hold = await reserve(first, 70n)
      expect(hold.H).toBe(70n)
      expect(await overview()).toMatchObject({ available: '30', held: '70', balance: '100' })
      await expect(reserve(media(), 40n)).rejects.toThrow()
      await expect(reserve(first, 69n)).rejects.toThrow()
      expect(await ledger.lookup(uuidv7(), first)).toBeNull()
      const renew = () => transact(tx => ledger.renew(tx, hold.holdId, new Date(hold.expiresAt.getTime() + 1000)))
      const extended = await renew()
      expect(extended.getTime()).toBeGreaterThan(hold.expiresAt.getTime())
      expect(await renew()).toEqual(extended)
      const settle = (images = 45n, provider = 'receipt') =>
        transact(tx => ledger.settle(tx, hold.holdId, { images }, provider))
      await expect(settle(71n)).rejects.toThrow()
      expect(await ledger.lookup(account, first)).toMatchObject({ status: 'held', expiresAt: extended })
      const paid = await settle()
      expect(paid).toMatchObject({ C: 45n, releasedAmount: 25n })
      expect(await settle()).toEqual(paid)
      expect(await grant()).toEqual(initial)
      expect(await reserve(first, 70n)).toEqual(hold)
      expect(await ledger.lookup(account, first)).toMatchObject(paid)
      await expect(settle(46n)).rejects.toThrow()
      await expect(settle(45n, 'different')).rejects.toThrow()
      await expect(transact(tx => ledger.release(tx, hold.holdId, 'failed_unbilled'))).rejects.toThrow()
      await expect(renew()).rejects.toThrow()
      const second = media()
      const next = await reserve(second, 20n)
      const release = () => transact(tx => ledger.release(tx, next.holdId, 'cancelled_unbilled'))
      expect(await release()).toEqual({ status: 'released', releasedAmount: 20n })
      expect(await release()).toEqual({ status: 'released', releasedAmount: 20n })
      await expect(transact(tx => ledger.release(tx, next.holdId, 'failed_unbilled'))).rejects.toThrow()
      await expect(transact(tx => ledger.settle(tx, next.holdId, { images: 1n }, 'other'))).rejects.toThrow()
      expect(await ledger.lookup(account, second)).toMatchObject({ status: 'released' })
      expect(await overview()).toMatchObject({ balance: '55', held: '0', available: '55', monthly_usage: '45' })
      expect((await deltas()).reduce((sum, delta) => sum + BigInt(delta), 0n)).toBe(55n)
    }))

    it('releases unverified usage only at the renewed deadline and rejects late charges', () => withFixture(async (
      { ledger, transact, account, orderId, advanceTo, overview, deltas },
    ) => {
      await transact(tx => ledger.grant(tx, account, { kind: 'top_up', orderId }))
      const ref = media()
      const hold = await transact(tx => ledger.reserve(tx, account, ref, 1n, image, { images: 20n }))
      const { holdId } = hold
      const deadline = await transact(tx => ledger.renew(tx, holdId, new Date(hold.expiresAt.getTime() + 1000)))
      const release = () => transact(tx => ledger.release(tx, holdId, 'expired_unverified'))
      advanceTo(hold.expiresAt)
      await expect(release()).rejects.toThrow()
      advanceTo(deadline)
      expect(await ledger.lookup(account, ref)).toMatchObject({ status: 'held' })
      const receipt = await release()
      expect(receipt).toEqual({ status: 'released', releasedAmount: 20n })
      expect(await release()).toEqual(receipt)
      await expect(transact(tx => ledger.release(tx, holdId, 'failed_unbilled'))).rejects.toThrow()
      await expect(transact(tx => ledger.settle(tx, holdId, { images: 1n }, 'late'))).rejects.toThrow()
      expect(await ledger.lookup(account, ref)).toMatchObject(receipt)
      expect(await overview()).toMatchObject({ balance: '100', held: '0', available: '100', monthly_usage: '0' })
      expect(await deltas()).toEqual(['100'])
    }))

    it('charges the month of the reservation when settlement lands in the next one', () => withFixture(async (
      { ledger, transact, account, orderId, advanceTo, overview },
    ) => {
      await transact(tx => ledger.grant(tx, account, { kind: 'top_up', orderId }))
      const prepare = async () => {
        const { holdId } = await transact(tx => ledger.reserve(tx, account, media(), 1n, image, { images: 10n }))
        return () => transact(tx => ledger.settle(tx, holdId, { images: 7n }, 'receipt'))
      }
      const settleFirst = await prepare()
      const settleSecond = await prepare()
      await settleFirst()
      const january = new Date('2027-01-01T00:00:00Z')
      advanceTo(january)
      await settleSecond()
      expect((await overview(new Date('2026-12-31T23:59:59Z'))).monthly_usage).toBe('14')
      expect(await overview(january)).toMatchObject({ balance: '86', held: '0', monthly_usage: '0' })
    }))

    it('admits only one competing reservation and one terminal transition', () => withFixture(async (
      { ledger, transact, account, orderId, overview },
    ) => {
      await transact(tx => ledger.grant(tx, account, { kind: 'top_up', orderId }))
      const holds = await Promise.allSettled([70n, 40n].map(images =>
        transact(tx => ledger.reserve(tx, account, media(), 1n, image, { images }))))
      const winners = holds.filter(result => result.status === 'fulfilled')
      expect(winners).toHaveLength(1)
      const { holdId } = winners[0]!.value
      const results = await Promise.allSettled([
        transact(tx => ledger.settle(tx, holdId, { images: 10n }, 'receipt')),
        transact(tx => ledger.release(tx, holdId, 'failed_unbilled')),
      ])
      expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
      expect(await overview()).toMatchObject({ held: '0', balance: results[0].status === 'fulfilled' ? '90' : '100' })
    }))
  })
}
