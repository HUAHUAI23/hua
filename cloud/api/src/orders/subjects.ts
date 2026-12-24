import { lockBillingAccount } from '../billing/account.ts'
import { BillingGrants } from '../billing/grant.ts'
import { topUpOrders } from '../billing/top-ups.ts'
import { membershipOrders } from '../growth/orders.ts'
import { dueMembership, grantAccountAddon, grantMembershipPeriod, lockGrowthAccount } from '../growth/periods.ts'
import { OpsError } from '../ops/commands.ts'
import { enqueueEvent } from '../ops/events.ts'
import type { PaymentSubjects } from '../payments/settlement.ts'

export const stores = { membership_order: membershipOrders, credit_top_up: topUpOrders }
const billing = new BillingGrants({ dueMembership, enqueueEvent })

/** Moves an order with its payment and grants what the buyer confirmed. */
export const orderSubjects: PaymentSubjects = {
  async lock(tx, { subject, accountId }) {
    if (subject === 'credit_top_up') await lockBillingAccount(tx, accountId)
    else await lockGrowthAccount(tx, accountId)
  },

  async paid(tx, { subject, subjectId, accountId, amountMinor }) {
    const product = await stores[subject].pay(tx, { id: subjectId, accountId, amountMinor })
    if (!product) throw new OpsError('HUA_PAYMENT_MISMATCH')
    const source = { kind: 'order', orderId: subjectId } as const
    if (product.kind === 'membership') {
      const { periodId, immediateGrant } = await grantMembershipPeriod(tx, { accountId, product, source })
      // A queued renewal receives its first month when it starts.
      if (immediateGrant) await billing.grant(tx, accountId, { kind: 'monthly', periodId, month: 1 })
    } else if (product.kind === 'space_addon') {
      await grantAccountAddon(tx, { accountId, product, source })
    } else {
      await billing.grant(tx, accountId, { kind: 'top_up', orderId: subjectId })
    }
    await stores[subject].markGranted(tx, subjectId)
  },

  closed: (tx, { subject, subjectId }) => stores[subject].close(tx, subjectId),
}
