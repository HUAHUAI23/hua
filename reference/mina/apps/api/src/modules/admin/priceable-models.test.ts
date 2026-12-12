import { expect, test } from 'bun:test'
import { FakeAdminPricingRepository } from '../../test/doubles/admin/fake-admin-pricing.repository'
import { FakePricingRepository } from '../../test/doubles/pricing/fake-pricing.repository'
import { PricingService } from '../pricing/pricing.service'
import { ModelRegistry } from '../tasks/models/model-registry'
import { AdminPricingService } from './admin-pricing.service'
import { PlatformPriceableModelSource } from './priceable-models'

test('the price book lists dedicated retrieval models separately and their saved price drives token estimates', async () => {
  const actor = { accountId: 'admin', userId: 'admin', role: 'admin' as const }
  const repository = new FakePricingRepository([]), pricing = new PricingService(repository)
  const source = new PlatformPriceableModelSource(new ModelRegistry(), {
    async listModelIds() { return ['same-model'] }, async resolveProviderName() { return 'general-platform' },
  }, { async listPriceableModels() { return [{ taskKind: 'ai_chat', provider: 'knowledge-platform', model: 'same-model', billingMetric: 'token', pricingKeys: [], displayName: 'Retrieval model' }] } })
  const admin = new AdminPricingService(new FakeAdminPricingRepository(repository), source, pricing)
  const before = (await admin.listCatalog(actor)).items.filter(item => item.model === 'same-model')
  expect(before.map(item => item.provider)).toEqual(['general-platform', 'knowledge-platform'])
  expect(before.every(item => item.activeRuleCount === 0)).toBe(true)
  for (const [provider, unitPrice] of [['general-platform', 0.001], ['knowledge-platform', 0.005]] as const) {
    expect((await admin.createRule(actor, { provider, unitPrice, model: 'same-model', taskKind: 'ai_chat', billingMetric: 'token', currency: 'credit', priority: 50 })).registered).toBe(true)
  }
  expect((await admin.listCatalog(actor)).items.find(item => item.provider === 'knowledge-platform')).toMatchObject({ activeRuleCount: 1, minUnitPrice: 0.005, billingMetric: 'token' })
  for (const [provider, estimatedCost] of [['general-platform', 0.1], ['knowledge-platform', 0.5]] as const) {
    expect((await pricing.estimate({ provider, model: 'same-model', taskKind: 'ai_chat', billingMetric: 'token', usageAmount: 100 })).estimatedCost).toBe(estimatedCost)
  }
})
