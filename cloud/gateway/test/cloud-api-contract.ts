import { describe, expect, it } from 'bun:test'
import type { CallRef, GatewayCloudApi, Model } from '../src/contracts/cloud-api.ts'

export const start = '2026-12-31T23:59:45Z'
export const rollover = '2027-01-01T00:00:00Z'
export const account = '019b0000-0000-7000-8000-000000000001'
export const device = '019b0000-0000-7000-8000-000000000002'
const ref: CallRef = { kind: 'media', id: '019b0000-0000-7000-8000-000000000003' }
const other: CallRef = { kind: 'media', id: '019b0000-0000-7000-8000-000000000004' }
const image: Model = { taskKind: 'image', model: 'sample', provider: 'fake' }

type Billing<Tx> = {
  api: Omit<GatewayCloudApi<Tx>, 'authenticate' | 'authorize'>
  transact: <T>(run: (tx: Tx) => Promise<T>) => Promise<T>
  advanceTo: (date: Date) => void
  available: () => Promise<bigint>
}
type Fixture<Tx> = Billing<Tx> & {
  api: GatewayCloudApi<Tx>
  revokeDevice: () => Promise<void>
  changeEntitlement: () => Promise<void>
  expireMembership: () => Promise<void>
  usage: (month: string) => Promise<bigint>
}

/** Fresh 100 credits, version 1 access. Images cost one credit until rollover, then three. */
export function billingContract<Tx>(name: string, setup: () => Promise<Billing<Tx>>) {
  describe(name, () => {
    it('freezes once for concurrent replays and isolates the stored receipt from callers', async () => {
      const { api, transact, available } = await setup()
      const reserve = () => transact(tx => api.reserve(tx, account, ref, 1n, image, { images: 60n }))
      const [first, second] = await Promise.all([reserve(), reserve()])
      expect(first).toEqual(second)
      expect(first.holdId[14]).toBe('7')
      first.expiresAt.setTime(0)
      expect(await api.lookup(account, ref)).toEqual({ ...second, status: 'held' })
      expect(await available()).toBe(40n)
    })

    it('pins the original quote across rollover and returns the same receipt for retries', async () => {
      const { api, transact, advanceTo, available } = await setup()
      const reserve = (images = 100n) => transact(tx => api.reserve(tx, account, ref, 1n, image, { images }))
      const held = await reserve()
      expect(held.H).toBe(100n)
      expect(await available()).toBe(0n)
      expect(await api.lookup(device, ref)).toBeNull()
      expect(await api.lookup(account, { ...ref, kind: 'llm' })).toBeNull()
      advanceTo(new Date(rollover))
      expect(await reserve()).toEqual(held)
      await expect(reserve(99n)).rejects.toThrow()
      const settle = (images = 63n, provider = 'receipt') =>
        transact(tx => api.settle(tx, held.holdId, { images }, provider))
      const paid = await settle()
      expect(paid).toMatchObject({ status: 'settled', C: 63n, releasedAmount: 37n })
      expect(await settle()).toEqual(paid)
      await expect(settle(62n)).rejects.toThrow()
      await expect(settle(63n, 'different')).rejects.toThrow()
      await expect(transact(tx => api.release(tx, held.holdId, 'failed_unbilled'))).rejects.toThrow()
      expect(await api.lookup(account, ref)).toEqual({ ...held, ...paid })
      expect(await available()).toBe(37n)
      const fresh = await transact(tx => api.reserve(tx, account, other, 1n, image, { images: 10n }))
      expect(fresh.priceVersion).toBeGreaterThan(held.priceVersion)
      expect(fresh.H).toBe(30n)
      expect(await available()).toBe(7n)
    })

    it('extends only the deadline and releases unverified usage once without a late debit', async () => {
      const { api, transact, advanceTo, available } = await setup()
      const hold = await transact(tx => api.reserve(tx, account, ref, 1n, image, { images: 20n }))
      const requested = new Date(hold.expiresAt.getTime() + 3_600_000)
      const renew = () => transact(tx => api.renew(tx, hold.holdId, requested))
      const deadline = await renew()
      expect(deadline.getTime()).toBeGreaterThan(hold.expiresAt.getTime())
      expect(deadline.getTime()).toBeLessThan(requested.getTime())
      expect(await renew()).toEqual(deadline)
      expect(await api.lookup(account, ref)).toEqual({ ...hold, status: 'held', expiresAt: deadline })
      const release = () => transact(tx => api.release(tx, hold.holdId, 'expired_unverified'))
      advanceTo(hold.expiresAt)
      await expect(release()).rejects.toThrow()
      expect(await available()).toBe(80n)
      advanceTo(deadline)
      const receipt = await release()
      expect(receipt).toEqual({ status: 'released', releasedAmount: 20n })
      expect(await release()).toEqual(receipt)
      await expect(renew()).rejects.toThrow()
      await expect(transact(tx => api.release(tx, hold.holdId, 'cancelled_unbilled'))).rejects.toThrow()
      await expect(transact(tx => api.settle(tx, hold.holdId, { images: 1n }, 'late'))).rejects.toThrow()
      expect(await api.lookup(account, ref)).toMatchObject(receipt)
      expect(await available()).toBe(100n)
    })

    it('admits only one competing hold and commits just one of settlement and release', async () => {
      const { api, transact, available } = await setup()
      const results = await Promise.allSettled([ref, other].map(key =>
        transact(tx => api.reserve(tx, account, key, 1n, image, { images: 70n }))))
      const winners = results.filter(result => result.status === 'fulfilled')
      expect(winners).toHaveLength(1)
      const { holdId } = winners[0]!.value
      const [paid, released] = await Promise.allSettled([
        transact(tx => api.settle(tx, holdId, { images: 12n }, 'receipt')),
        transact(tx => api.release(tx, holdId, 'failed_unbilled')),
      ])
      expect(paid.status).not.toBe(released.status)
      const key = results[0]!.status === 'fulfilled' ? ref : other
      const receipt = paid.status === 'fulfilled' ? paid.value : { status: 'released', releasedAmount: 70n }
      expect(await api.lookup(account, key)).toMatchObject(receipt)
      expect(await available()).toBe(paid.status === 'fulfilled' ? 88n : 100n)
    })
  })
}

/** Run against the fake and the in-process provider with identical online session and membership fixtures. */
export function gatewayContract<Tx>(name: string, setup: () => Promise<Fixture<Tx>>) {
  billingContract(name, setup)
  describe(name, () => {
    it('requires a live device binding and rechecks model and version at admission', async () => {
      const { api, transact, revokeDevice, changeEntitlement, available } = await setup()
      const authenticate = () => api.authenticate('online', device)
      expect(await authenticate()).toEqual({ accountId: account, deviceId: device })
      await expect(api.authenticate('offline', device)).rejects.toThrow()
      await expect(api.authenticate('online', account)).rejects.toThrow()
      await revokeDevice()
      await expect(authenticate()).rejects.toThrow()
      await expect(api.authorize(account, 'image', 'unlisted')).rejects.toThrow()
      await expect(api.authorize(account, 'video', 'sample')).rejects.toThrow()
      const access = await api.authorize(account, 'image', 'sample')
      expect(access).toEqual({ models: ['sample'], tier: 'free', concurrency: 2, priority: 1, entitlementVersion: 1n })
      const reserve = (model: Model) =>
        transact(tx => api.reserve(tx, account, ref, access.entitlementVersion, model, { images: 10n }))
      await expect(reserve({ ...image, model: 'unlisted' })).rejects.toThrow()
      await expect(reserve({ ...image, provider: 'unpriced' })).rejects.toThrow()
      await changeEntitlement()
      await expect(reserve(image)).rejects.toThrow()
      expect(await api.lookup(account, ref)).toBeNull()
      expect(await available()).toBe(100n)
    })

    it('keeps the original usage period and allows replay after membership expires', async () => {
      const { api, transact, advanceTo, expireMembership, usage } = await setup()
      const reserve = (key: CallRef) => transact(tx => api.reserve(tx, account, key, 1n, image, { images: 10n }))
      const hold = await reserve(ref)
      advanceTo(new Date(rollover))
      await expireMembership()
      await expect(api.authorize(account, 'image', 'sample')).rejects.toThrow()
      await expect(reserve(other)).rejects.toThrow()
      expect(await reserve(ref)).toEqual(hold)
      const paid = await transact(tx => api.settle(tx, hold.holdId, { images: 7n }, 'receipt'))
      expect(paid.C).toBe(7n)
      expect(await usage('2026-12')).toBe(7n)
      expect(await usage('2027-01')).toBe(0n)
    })

    it('rolls back reservations and terminal writes with the gateway transaction', async () => {
      const { api, transact, available } = await setup()
      const reserve = (tx: Tx) => api.reserve(tx, account, ref, 1n, image, { images: 20n })
      await expect(transact(async tx => {
        await reserve(tx)
        throw new Error('Gateway write failed')
      })).rejects.toThrow('Gateway write failed')
      expect(await api.lookup(account, ref)).toBeNull()
      expect(await available()).toBe(100n)
      const hold = await transact(reserve)
      await expect(transact(async tx => {
        await api.settle(tx, hold.holdId, { images: 10n }, 'receipt')
        throw new Error('Gateway write failed')
      })).rejects.toThrow('Gateway write failed')
      expect(await api.lookup(account, ref)).toEqual({ ...hold, status: 'held' })
      expect(await available()).toBe(80n)
      const released = await transact(tx => api.release(tx, hold.holdId, 'failed_unbilled'))
      expect(released.releasedAmount).toBe(20n)
      expect(await available()).toBe(100n)
    })
  })
}
