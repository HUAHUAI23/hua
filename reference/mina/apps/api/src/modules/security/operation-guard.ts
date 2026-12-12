import { HttpError } from '../../lib/http/http-error'
import type { RequestClientContext } from '../../lib/http/request-client'
import type { AccountStorageOverview } from '@mina/contracts/modules/accounts'
import type { BillingMode } from '@mina/contracts/modules/ai-credentials'
import type { BillingService } from '../billing/billing.service'
import type { SecurityRepository } from './security.repository'

export type OperationGuardAction =
  | 'asset_upload'
  | 'avatar_upload'
  | 'chat_assistant'
  | 'media_upload'
  | 'presigned_media_upload'
  | 'script_step'
  | 'task_create'

export interface OperationGuardInput {
  accountId: string
  action: OperationGuardAction
  byteSize?: number
  billingModes?: readonly BillingMode[]
  client?: RequestClientContext
}

export interface OperationGuardActorBillingInput {
  action: OperationGuardAction
  actorAccountId: string
  billableAccountId?: string
  byteSize?: number
  client?: RequestClientContext
  billingModes?: readonly BillingMode[]
}

export interface OperationGuardBillingInput {
  billableAccountId: string
  billingModes: readonly BillingMode[]
}

export interface OperationGuardStorageReader {
  getStorageOverviewForAccount(accountId: string): Promise<AccountStorageOverview>
}

export class OperationGuard {
  constructor(
    private readonly securityRepository: SecurityRepository,
    private readonly billingService: BillingService,
    private readonly storageReader: OperationGuardStorageReader,
  ) {}

  async assertAllowed(input: OperationGuardInput): Promise<void> {
    await this.assertActorAndBillingAllowed({
      action: input.action,
      actorAccountId: input.accountId,
      billableAccountId: input.accountId,
      ...(input.byteSize !== undefined ? { byteSize: input.byteSize } : {}),
      ...(input.client ? { client: input.client } : {}),
      ...(input.billingModes ? { billingModes: input.billingModes } : {}),
    })
  }

  async assertActorAndBillingAllowed(input: OperationGuardActorBillingInput): Promise<void> {
    await this.assertActorAllowed(input)
    await this.assertBillingAllowed({
      billableAccountId: input.billableAccountId ?? input.actorAccountId,
      billingModes: input.billingModes ?? ['platform_credit'],
    })
  }

  async assertActorAllowed(input: OperationGuardActorBillingInput): Promise<void> {
    await this.assertAccountRiskAllowed(input.actorAccountId)
    const billableAccountId = input.billableAccountId ?? input.actorAccountId
    if (billableAccountId !== input.actorAccountId) {
      await this.assertAccountRiskAllowed(billableAccountId)
    }

    if (input.byteSize !== undefined) {
      const storage = await this.storageReader.getStorageOverviewForAccount(billableAccountId)
      if (storage.usedBytes + input.byteSize > storage.quotaBytes) {
        throw new HttpError(413, 'STORAGE_QUOTA_EXCEEDED', {
          fallbackMessage: 'Account storage quota would be exceeded.',
          messageKey: 'api_error_storage_quota_exceeded',
        })
      }
    } else if (input.action === 'task_create') {
      // A generation's size is unknown until it finishes; an account already over its quota (a
      // membership that ended, a lowered quota) clears space before it adds more.
      const storage = await this.storageReader.getStorageOverviewForAccount(billableAccountId)
      if (storage.usedBytes > storage.quotaBytes) {
        throw new HttpError(413, 'STORAGE_QUOTA_EXCEEDED', {
          fallbackMessage: 'Storage is over its quota; free up space before generating more.',
          messageKey: 'api_error_storage_over_quota_generation',
        })
      }
    }
  }

  async assertBillingAllowed(input: OperationGuardBillingInput): Promise<void> {
    if (input.billingModes.includes('platform_credit')) {
      await this.billingService.requirePositiveBalance(input.billableAccountId)
    }
  }

  private async assertAccountRiskAllowed(accountId: string): Promise<void> {
    const state = await this.securityRepository.getAccountSecurityState(accountId)
    if (!state) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', {
        fallbackMessage: 'Account not found.',
        messageKey: 'api_error_not_found',
      })
    }
    if (state.accountStatus === 'blocked' || state.userStatus === 'blocked') {
      throw new HttpError(403, 'ACCOUNT_BLOCKED', {
        fallbackMessage: 'This account is blocked.',
        messageKey: 'api_error_account_blocked',
      })
    }
    if (
      state.accountStatus === 'restricted' ||
      state.userStatus === 'restricted' ||
      state.accountRiskStatus !== 'normal' ||
      state.userRiskStatus !== 'normal'
    ) {
      throw new HttpError(403, 'ACCOUNT_RESTRICTED', {
        fallbackMessage: 'This account is restricted.',
        messageKey: 'api_error_account_access_denied',
      })
    }
  }
}
