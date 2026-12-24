import type { Plan } from '../src/contracts/commerce.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { productForOrder, putProduct } from '../src/growth/products.ts'

const sale = { price_minor: '3000', currency: 'CNY' as const, method_ids: ['alipay' as const] }

/** Publish a one-month studio membership with 1000 bytes and a one-month space add-on. */
export async function publishGrowthProducts(db: CloudDatabase) {
  const publish = (id: string, product: Parameters<typeof putProduct>[2]['product']): Promise<Plan> => db.transaction(async tx => {
    const { version } = await putProduct(tx, id, { product, expected_version: '0', enabled: true })
    return productForOrder(tx, id, version)
  })
  const membership = await publish('studio', {
    ...sale, kind: 'membership', tier: 'studio', period_months: 1, features: ['video'],
    quotas: { monthly_credits: '1000', concurrency: 3, space_quota_bytes: '1000' },
  })
  const addon = await publish('space', { ...sale, kind: 'space_addon', period_months: 1, space_quota_bytes: '9007199254740995' })
  if (membership.kind !== 'membership' || addon.kind !== 'space_addon') throw new Error('Unexpected product kind')
  return { membership, addon }
}
