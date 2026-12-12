import { describe, expect, test } from 'bun:test'

import { FakeBillingRepository, FakeSecurityRepository } from '../../test/doubles'
import { BillingService } from '../billing/billing.service'
import { OperationGuard } from './operation-guard'

const createGuard = (balance: number, storage = { quotaBytes: 100, usedBytes: 0 }) => {
  const billing = new BillingService(new FakeBillingRepository({ account_1: balance }), {
    getStorageOverview: async () => ({ planName: 'Test', ...storage }),
  })
  return new OperationGuard(
    new FakeSecurityRepository(),
    billing,
    { getStorageOverviewForAccount: async () => ({ planName: 'Test', ...storage }) },
  )
}

describe('OperationGuard billing modes', () => {
  test('allows BYOK-only work without a credit balance', async () => {
    await expect(createGuard(0).assertActorAndBillingAllowed({
      action: 'task_create',
      actorAccountId: 'account_1',
      billingModes: ['byok'],
    })).resolves.toBeUndefined()
  })

  test('still requires credits when any operation uses platform credentials', async () => {
    await expect(createGuard(0).assertBillingAllowed({
      billableAccountId: 'account_1',
      billingModes: ['byok', 'platform_credit'],
    })).rejects.toMatchObject({ code: 'INSUFFICIENT_CREDITS' })
  })

  test('allows zero-balance uploads while still enforcing storage quota', async () => {
    await expect(createGuard(0, { quotaBytes: 100, usedBytes: 90 }).assertAllowed({
      accountId: 'account_1',
      action: 'media_upload',
      billingModes: [],
      byteSize: 11,
    })).rejects.toMatchObject({ code: 'STORAGE_QUOTA_EXCEEDED' })
  })
})
