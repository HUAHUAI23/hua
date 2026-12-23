import { describe, expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import type { CallRef, GrantSource, Ledger, Model } from '../src/contracts/ledger.ts'
import { domainEvent, type DomainEvent } from '../src/contracts/platform.ts'

export const sampleImage: Model = { taskKind: 'image', model: 'sample', provider: 'fake' }
export const sampleLlm: Model = { taskKind: 'llm', model: 'sample', provider: 'fake' }
export const mediaCall = (): CallRef => ({ kind: 'media', id: uuidv7() })
export const llmCall = (): CallRef => ({ kind: 'llm', id: uuidv7() })

export interface ReserveContractFixture<Tx> {
  readonly account: string
  readonly orderId: string
  readonly ledger: Pick<Ledger<Tx>, 'grant' | 'reserve'>
  readonly start: Date
  readonly rollover: Date
  advanceTo(date: Date): void
  transact<T>(run: (tx: Tx) => Promise<T>): Promise<T>
  state(): Promise<{ balance: bigint; held: bigint; available: bigint }>
  events(): Promise<DomainEvent[]>
  bumpEntitlementVersion(): Promise<void>
  revokeEntitlement(): Promise<void>
  close?(): Promise<void>
}

async function withFixture<Tx>(
  setup: () => Promise<ReserveContractFixture<Tx>>,
  run: (fixture: ReserveContractFixture<Tx>) => Promise<void>,
): Promise<void> {
  const fixture = await setup()
  try {
    await run(fixture)
  } finally {
    await fixture.close?.()
  }
}

/**
 * Shared reservation contract run against both `FakeLedger` and PostgreSQL `BillingReserves`.
 * Preconditions:
 * - Account starts at zero balance with verified 100-credit `top_up` `orderId` and `entitlementVersion = 1n` (`free`).
 * - Default `fake` rules price `images` at 1 credit until `rollover`, then `sample` switches to 3 credits per image.
 * - Default `fake` LLM rules price `input_tokens` at 2 credits/token, `cached_tokens` at 1, and `output_tokens` at 1.
 */
export function reserveContract<Tx>(
  name: string,
  setup: () => Promise<ReserveContractFixture<Tx>>,
  options: { readonly skip?: boolean } = {},
): void {
  const suite = options.skip ? describe.skip : describe
  suite(name, () => {
    it('freezes available credits without altering balance and blocks overdrafts across competing holds', () =>
      withFixture(setup, async ({ account, orderId, ledger, transact, state, events }) => {
        const source: GrantSource = { kind: 'top_up', orderId }
        const granted = await transact(tx => ledger.grant(tx, account, source))
        expect(granted.balance).toBe(100n)

        const firstRef = mediaCall()
        const firstHold = await transact(tx => ledger.reserve(tx, account, firstRef, 1n, sampleImage, { images: 70n }))
        expect(firstHold.H).toBe(70n)
        expect(firstHold.holdId[14]).toBe('7')
        expect(await state()).toEqual({ balance: 100n, held: 70n, available: 30n })

        await expect(
          transact(tx => ledger.reserve(tx, account, mediaCall(), 1n, sampleImage, { images: 40n })),
        ).rejects.toThrow()
        expect(await state()).toEqual({ balance: 100n, held: 70n, available: 30n })

        const secondRef = mediaCall()
        const secondHold = await transact(tx => ledger.reserve(tx, account, secondRef, 1n, sampleImage, { images: 30n }))
        expect(secondHold.H).toBe(30n)
        expect(await state()).toEqual({ balance: 100n, held: 100n, available: 0n })

        await expect(
          transact(tx => ledger.reserve(tx, account, mediaCall(), 1n, sampleImage, { images: 1n })),
        ).rejects.toThrow()

        const recorded = (await events()).map(entry => domainEvent.parse(entry))
        expect(recorded).toMatchObject([
          { type: 'billing.changed', account_id: account, change: 'grant', ref_id: orderId, version: '1' },
          { type: 'billing.changed', account_id: account, change: 'reserve', ref_id: firstRef.id, version: '2' },
          { type: 'billing.changed', account_id: account, change: 'reserve', ref_id: secondRef.id, version: '3' },
        ])
      }))

    it('admits only one competing reservation under concurrent oversubscription and deduplicates concurrent replays', () =>
      withFixture(setup, async ({ account, orderId, ledger, transact, state, events }) => {
        await transact(tx => ledger.grant(tx, account, { kind: 'top_up', orderId }))

        const sameRef = mediaCall()
        const [replayA, replayB] = await Promise.all([
          transact(tx => ledger.reserve(tx, account, sameRef, 1n, sampleImage, { images: 40n })),
          transact(tx => ledger.reserve(tx, account, sameRef, 1n, sampleImage, { images: 40n })),
        ])
        expect(replayB).toEqual(replayA)
        replayA.expiresAt.setTime(0)
        const replayC = await transact(tx => ledger.reserve(tx, account, sameRef, 1n, sampleImage, { images: 40n }))
        expect(replayC).toEqual(replayB)
        expect(await state()).toEqual({ balance: 100n, held: 40n, available: 60n })

        const competing = await Promise.allSettled(
          [45n, 35n].map(images =>
            transact(tx => ledger.reserve(tx, account, mediaCall(), 1n, sampleImage, { images })),
          ),
        )
        const winners = competing.filter(result => result.status === 'fulfilled')
        expect(winners).toHaveLength(1)
        const won = winners[0]!.value.H
        expect(await state()).toEqual({ balance: 100n, held: 40n + won, available: 60n - won })
        expect(await events()).toHaveLength(3)
      }))

    it('replays identical calls across price rollovers and entitlement changes while rejecting parameter conflicts', () =>
      withFixture(
        setup,
        async ({
          account, orderId, ledger, rollover, advanceTo, transact, state, events,
          bumpEntitlementVersion, revokeEntitlement,
        }) => {
          await transact(tx => ledger.grant(tx, account, { kind: 'top_up', orderId }))

          const ref = llmCall()
          const limits = { input_tokens: 10n, output_tokens: 5n }
          const hold = await transact(tx => ledger.reserve(tx, account, ref, 1n, sampleLlm, limits))
          expect(hold.H).toBe(25n)

          const baseImageHold = await transact(tx =>
            ledger.reserve(tx, account, mediaCall(), 1n, sampleImage, { images: 10n }),
          )
          expect(baseImageHold.H).toBe(10n)

          const pinnedRef = mediaCall()
          const pinnedModel: Model = { ...sampleImage, priceVersion: baseImageHold.priceVersion }
          const pinnedHold = await transact(tx =>
            ledger.reserve(tx, account, pinnedRef, 1n, pinnedModel, { images: 20n }),
          )
          expect(pinnedHold.H).toBe(20n)
          const committedEvents = await events()

          await expect(
            transact(tx => ledger.reserve(tx, account, pinnedRef, 1n, sampleImage, { images: 20n })),
          ).rejects.toThrow()
          await expect(
            transact(tx => ledger.reserve(tx, account, pinnedRef, 1n, pinnedModel, { images: 19n })),
          ).rejects.toThrow()
          await expect(
            transact(tx => ledger.reserve(tx, account, pinnedRef, 2n, pinnedModel, { images: 20n })),
          ).rejects.toThrow()
          await expect(
            transact(tx => ledger.reserve(tx, account, pinnedRef, 1n, { ...pinnedModel, model: 'other' }, { images: 20n })),
          ).rejects.toThrow()

          advanceTo(rollover)
          await expect(
            transact(tx => ledger.reserve(tx, account, mediaCall(), 1n, pinnedModel, { images: 5n })),
          ).rejects.toThrow()

          const repriced = await transact(tx =>
            ledger.reserve(tx, account, mediaCall(), 1n, sampleImage, { images: 5n }),
          )
          expect(repriced.H).toBe(15n)
          expect(repriced.priceVersion).toBeGreaterThan(pinnedHold.priceVersion)

          await bumpEntitlementVersion()
          await expect(
            transact(tx => ledger.reserve(tx, account, mediaCall(), 1n, sampleImage, { images: 1n })),
          ).rejects.toThrow()

          await revokeEntitlement()
          await expect(
            transact(tx => ledger.reserve(tx, account, mediaCall(), 2n, sampleImage, { images: 1n })),
          ).rejects.toThrow()

          expect(await transact(tx => ledger.reserve(tx, account, ref, 1n, sampleLlm, limits))).toEqual(hold)
          expect(
            await transact(tx => ledger.reserve(tx, account, pinnedRef, 1n, pinnedModel, { images: 20n })),
          ).toEqual(pinnedHold)
          expect(await state()).toEqual({ balance: 100n, held: 70n, available: 30n })
          expect(await events()).toHaveLength(committedEvents.length + 1)
        },
      ))
  })
}
