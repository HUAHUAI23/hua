import type {
  BillingHold,
  BillingOverview,
  BillingSourceType,
  BillingTrendRange,
  BillingTrendResponse,
  BillingTransaction,
  BillingTransactionDetail,
  BillingTransactionType,
  BillingTransactionListResponse,
  BillingTransactionMetadata,
} from '@mina/contracts/modules/billing'
import { CREDIT_AMOUNT_MAX } from '@mina/contracts/modules/billing'
import type { AccountStorageOverview } from '@mina/contracts/modules/accounts'
import type { TaskRepository } from '../tasks/tasks.repository'
import type { WorkflowNodeTaskRepository } from '../workflows/repositories/workflow-node-task.repository'

import { HttpError } from '../../lib/http/http-error'
import { BillingHoldNotActiveError, CreditBalanceLimitError, type BillingRepository } from './billing.repository'

interface BillingDimensions {
  billingMetric?: string
  model?: string
  provider?: string
  taskKind?: string
}

export interface BillingServiceStorageReader {
  getStorageOverview(accountId: string): Promise<AccountStorageOverview>
}

export interface BillingTraceReader {
  taskRepository?: TaskRepository
  workflowNodeTasks?: WorkflowNodeTaskRepository
}

export interface ReserveCreditsInput extends BillingDimensions {
  accountId: string
  amount: number
  currency?: string
  description: string
  metadata?: BillingTransactionMetadata
  operationKey: string
  reason: string
  sourceId: string
  sourceType: BillingSourceType
}

export interface CaptureHoldInput extends BillingDimensions {
  actualAmount: number
  description: string
  holdId: string
  metadata?: BillingTransactionMetadata
}

export interface ReleaseHoldInput {
  description: string
  holdId: string
  metadata?: BillingTransactionMetadata
  reason: string
}

export interface ChargeUsageInput extends BillingDimensions {
  accountId: string
  amount: number
  currency?: string
  description: string
  idempotencyKey: string
  metadata?: BillingTransactionMetadata
  sourceId: string
  sourceType: BillingSourceType
}

export interface AdjustCreditsInput {
  accountId: string
  amount: number
  description: string
  externalReference?: string
  idempotencyKey: string
  metadata?: BillingTransactionMetadata
}

const DEFAULT_CURRENCY = 'credit'
const dayMs = 24 * 60 * 60 * 1000

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
const nowIso = (): string => new Date().toISOString()
const roundAmount = (amount: number): number => Math.round(amount * 1_000_000) / 1_000_000
const dayKey = (value: Date): string => value.toISOString().slice(0, 10)

const startOfUtcDay = (value: Date): Date =>
  new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()))

const addUtcDays = (value: Date, days: number): Date =>
  new Date(value.getTime() + days * dayMs)

const isValidListCursor = (cursor: string): boolean => {
  const [createdAtValue, ...idParts] = cursor.split('|')
  if (!createdAtValue || idParts.length === 0) {
    return false
  }
  return Number.isFinite(new Date(createdAtValue).getTime()) && idParts.join('|').length > 0
}

const creditLimitExceeded = (): HttpError =>
  new HttpError(422, 'BILLING_CREDIT_LIMIT_EXCEEDED', {
    fallbackMessage: `The account credit balance cannot exceed ${CREDIT_AMOUNT_MAX}.`,
    messageKey: 'api_error_billing_credit_limit_exceeded',
    params: { limit: CREDIT_AMOUNT_MAX },
  })

const assertFiniteAmount = (amount: number, name: string): void => {
  if (!Number.isFinite(amount)) {
    throw new HttpError(422, 'BILLING_AMOUNT_INVALID', {
      fallbackMessage: `${name} must be a finite number.`,
      messageKey: 'api_error_validation_failed',
    })
  }
}

const assertValidListCursor = (cursor: string | undefined): void => {
  if (cursor && !isValidListCursor(cursor)) {
    throw new HttpError(400, 'VALIDATION_FAILED', {
      fallbackMessage: 'The billing transaction cursor is invalid.',
      issues: [{ code: 'INVALID', message: 'Invalid cursor.', path: ['cursor'] }],
      messageKey: 'api_error_validation_failed',
    })
  }
}

const assertValidDateRange = (createdFrom: string | undefined, createdTo: string | undefined): void => {
  const from = createdFrom ? new Date(createdFrom) : undefined
  const to = createdTo ? new Date(createdTo) : undefined
  if (
    (from && !Number.isFinite(from.getTime())) ||
    (to && !Number.isFinite(to.getTime())) ||
    (from && to && from.getTime() > to.getTime())
  ) {
    throw new HttpError(400, 'VALIDATION_FAILED', {
      fallbackMessage: 'The billing transaction date range is invalid.',
      issues: [{ code: 'INVALID', message: 'Invalid date range.', path: ['createdFrom'] }],
      messageKey: 'api_error_validation_failed',
    })
  }
}

const sourceTypeForTransactionType = (type: BillingTransactionType | undefined): BillingSourceType | undefined => {
  switch (type) {
    case 'ai_usage':
      return 'ai_call'
    case 'task_capture':
    case 'task_hold':
    case 'task_refund':
      return 'task'
    case 'top_up':
      return 'top_up'
    case 'admin_adjustment':
      return 'admin_adjustment'
    default:
      return undefined
  }
}

const trendDaysForRange = (range: BillingTrendRange): number => {
  switch (range) {
    case '7d':
      return 7
    case '3mo':
      return 90
    default:
      return 30
  }
}

export class BillingService {
  constructor(
    private readonly repository: BillingRepository,
    private readonly storageReader: BillingServiceStorageReader,
    private readonly traceReader: BillingTraceReader = {},
  ) {}

  async adjustCredits(input: AdjustCreditsInput): Promise<BillingTransaction> {
    assertFiniteAmount(input.amount, 'Adjustment amount')
    if (input.amount === 0) {
      throw new HttpError(422, 'BILLING_AMOUNT_INVALID', {
        fallbackMessage: 'Adjustment amount must not be zero.',
        messageKey: 'api_error_validation_failed',
      })
    }
    if (Math.abs(input.amount) > CREDIT_AMOUNT_MAX) {
      throw creditLimitExceeded()
    }
    return this.withCreditLimitError(() => this.repository.mutateBalance({
      accountId: input.accountId,
      amount: roundAmount(input.amount),
      currency: DEFAULT_CURRENCY,
      description: input.description,
      externalProvider: 'manual',
      ...(input.externalReference ? { externalReference: input.externalReference } : {}),
      id: createId('billing_txn'),
      idempotencyKey: input.idempotencyKey,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.externalReference ? { sourceId: input.externalReference } : {}),
      sourceType: 'admin_adjustment',
      timestamp: nowIso(),
      type: 'admin_adjustment',
    }))
  }

  /**
   * The ceiling is only knowable under the balance lock, so the repository
   * raises it and the service gives it an HTTP shape. Without this the caller
   * sees a 500 for what is a perfectly ordinary "that is too much" answer.
   */
  private async withCreditLimitError<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      if (error instanceof CreditBalanceLimitError) {
        throw creditLimitExceeded()
      }
      throw error
    }
  }

  async captureHold(input: CaptureHoldInput): Promise<{ captured: BillingTransaction; refund?: BillingTransaction }> {
    assertFiniteAmount(input.actualAmount, 'Actual amount')
    if (input.actualAmount < 0) {
      throw new HttpError(422, 'BILLING_AMOUNT_INVALID', {
        fallbackMessage: 'Actual amount must not be negative.',
        messageKey: 'api_error_validation_failed',
      })
    }
    const hold = await this.requireHold(input.holdId)
    const actualAmount = roundAmount(Math.min(input.actualAmount, hold.originalAmount))
    const refundAmount = roundAmount(Math.max(0, hold.originalAmount - actualAmount))
    const timestamp = nowIso()

    try {
      const settled = await this.repository.settleHold({
        captureAmount: actualAmount,
        captureTransaction: {
          accountId: hold.accountId,
          amount: 0,
          currency: hold.currency,
          description: input.description,
          holdId: hold.id,
          id: createId('billing_txn'),
          idempotencyKey: `${hold.operationKey}:capture`,
          ...(input.metadata ? { metadata: input.metadata } : {}),
          ...this.dimensions(input),
          sourceId: hold.sourceId,
          sourceType: hold.sourceType,
          timestamp,
          type: 'task_capture',
        },
        holdId: hold.id,
        refundedAmount: refundAmount,
        ...(refundAmount > 0
          ? {
            refundTransaction: {
              accountId: hold.accountId,
              amount: refundAmount,
              currency: hold.currency,
              description: `${input.description} refund`,
              holdId: hold.id,
              id: createId('billing_txn'),
              idempotencyKey: `${hold.operationKey}:refund:${refundAmount}`,
              metadata: {
                ...(input.metadata ?? {}),
                originalAmount: hold.originalAmount,
                refundAmount,
              },
              ...this.dimensions(input),
              sourceId: hold.sourceId,
              sourceType: hold.sourceType,
              timestamp,
              type: 'task_refund',
            },
          }
          : {}),
        status: 'captured',
        timestamp,
      })
      if (!settled.captured) {
        throw new Error('Billing capture transaction was not created.')
      }
      return {
        captured: settled.captured,
        ...(settled.refund ? { refund: settled.refund } : {}),
      }
    } catch (error) {
      if (error instanceof BillingHoldNotActiveError) {
        throw new HttpError(409, 'BILLING_HOLD_NOT_ACTIVE', {
          fallbackMessage: 'Billing hold is not active.',
          messageKey: 'api_error_validation_failed',
        })
      }
      throw error
    }
  }

  async chargeUsage(input: ChargeUsageInput): Promise<BillingTransaction> {
    assertFiniteAmount(input.amount, 'Usage amount')
    if (input.amount <= 0) {
      throw new HttpError(422, 'BILLING_AMOUNT_INVALID', {
        fallbackMessage: 'Usage amount must be positive.',
        messageKey: 'api_error_validation_failed',
      })
    }
    return this.repository.mutateBalance({
      accountId: input.accountId,
      amount: -roundAmount(input.amount),
      currency: input.currency ?? DEFAULT_CURRENCY,
      description: input.description,
      id: createId('billing_txn'),
      idempotencyKey: input.idempotencyKey,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...this.dimensions(input),
      sourceId: input.sourceId,
      sourceType: input.sourceType,
      timestamp: nowIso(),
      type: input.sourceType === 'ai_call' ? 'ai_usage' : 'task_capture',
    })
  }

  async getOverview(accountId: string): Promise<BillingOverview> {
    const [snapshot, storage] = await Promise.all([
      this.repository.getAccountSnapshot(accountId),
      this.storageReader.getStorageOverview(accountId),
    ])
    if (!snapshot) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', {
        fallbackMessage: 'Account not found.',
        messageKey: 'api_error_not_found',
      })
    }
    return {
      accountId,
      billingStatus: 'active',
      creditBalance: snapshot.creditBalance,
      currency: DEFAULT_CURRENCY,
      planName: storage.planName,
      storage,
    }
  }

  async requirePositiveBalance(accountId: string): Promise<void> {
    const snapshot = await this.repository.getAccountSnapshot(accountId)
    if (!snapshot) {
      throw new HttpError(404, 'ACCOUNT_NOT_FOUND', {
        fallbackMessage: 'Account not found.',
        messageKey: 'api_error_not_found',
      })
    }
    if (snapshot.creditBalance <= 0) {
      throw new HttpError(402, 'INSUFFICIENT_CREDITS', {
        fallbackMessage: 'Account credit balance is required for this operation.',
        messageKey: 'api_error_validation_failed',
      })
    }
  }

  async getTrend(accountId: string, range: BillingTrendRange): Promise<BillingTrendResponse> {
    const days = trendDaysForRange(range)
    const to = startOfUtcDay(new Date())
    const from = addUtcDays(to, -(days - 1))
    const window = { accountId, from: from.toISOString(), to: new Date(to.getTime() + dayMs - 1).toISOString() }
    const [rows, models] = await Promise.all([this.repository.listTrend(window), this.repository.listSpendByModel(window)])
    const rowsByDate = new Map(rows.items.map((item) => [item.date, item]))
    const items = Array.from({ length: days }, (_, index) => {
      const date = dayKey(addUtcDays(from, index))
      const row = rowsByDate.get(date)
      return {
        date,
        spent: row ? roundAmount(row.spent) : 0,
        toppedUp: row ? roundAmount(row.toppedUp) : 0,
      }
    })
    return {
      items,
      range,
      summary: {
        spent: roundAmount(items.reduce((total, item) => total + item.spent, 0)),
        toppedUp: roundAmount(items.reduce((total, item) => total + item.toppedUp, 0)),
      },
      models: models.map((model) => ({ ...model, spent: roundAmount(model.spent) })),
    }
  }

  async getTransactionDetail(accountId: string, transactionId: string): Promise<BillingTransactionDetail> {
    const transaction = await this.repository.findTransactionById(accountId, transactionId)
    if (!transaction) {
      throw new HttpError(404, 'BILLING_TRANSACTION_NOT_FOUND', {
        fallbackMessage: 'Billing transaction not found.',
        messageKey: 'api_error_not_found',
      })
    }

    const taskId = transaction.sourceType === 'task' ? transaction.sourceId : undefined
    const task = taskId && this.traceReader.taskRepository
      ? await this.traceReader.taskRepository.findById(taskId)
      : undefined
    const workflowTrace = taskId && this.traceReader.workflowNodeTasks
      ? await this.traceReader.workflowNodeTasks.findTaskRuntimeLink(taskId)
      : undefined

    if (task && task.accountId !== accountId) {
      throw new HttpError(404, 'BILLING_TRANSACTION_NOT_FOUND', {
        fallbackMessage: 'Billing transaction not found.',
        messageKey: 'api_error_not_found',
      })
    }
    if (workflowTrace && workflowTrace.accountId !== accountId) {
      throw new HttpError(404, 'BILLING_TRANSACTION_NOT_FOUND', {
        fallbackMessage: 'Billing transaction not found.',
        messageKey: 'api_error_not_found',
      })
    }

    return {
      ...(task ? { task } : {}),
      transaction,
      ...(workflowTrace
        ? {
          workflowTrace: {
            nodeId: workflowTrace.nodeId,
            taskId: workflowTrace.taskId,
            workflowId: workflowTrace.workflowId,
            workflowRunId: workflowTrace.workflowRunId,
            workflowVersion: workflowTrace.workflowVersion,
          },
        }
        : {}),
    }
  }

  async listTransactions(input: {
    accountId: string
    billingMetric?: string
    createdFrom?: string
    createdTo?: string
    cursor?: string
    includeInternalSettlements?: boolean
    limit: number
    model?: string
    provider?: string
    sourceType?: BillingSourceType
    taskKind?: string
    type?: BillingTransactionType
  }): Promise<BillingTransactionListResponse> {
    assertValidListCursor(input.cursor)
    assertValidDateRange(input.createdFrom, input.createdTo)
    const sourceType = input.sourceType ?? sourceTypeForTransactionType(input.type)
    return this.repository.listTransactions({
      ...input,
      ...(sourceType ? { sourceType } : {}),
    })
  }

  async releaseHold(input: ReleaseHoldInput): Promise<BillingTransaction> {
    const hold = await this.requireHold(input.holdId)
    const timestamp = nowIso()
    try {
      const settled = await this.repository.settleHold({
        captureAmount: 0,
        holdId: hold.id,
        refundedAmount: hold.originalAmount,
        refundTransaction: {
          accountId: hold.accountId,
          amount: hold.originalAmount,
          currency: hold.currency,
          description: input.description,
          holdId: hold.id,
          id: createId('billing_txn'),
          idempotencyKey: `${hold.operationKey}:release`,
          metadata: {
            ...(input.metadata ?? {}),
            reason: input.reason,
          },
          ...this.dimensionsFromHoldMetadata(hold.metadata),
          sourceId: hold.sourceId,
          sourceType: hold.sourceType,
          timestamp,
          type: 'task_refund',
        },
        status: 'released',
        timestamp,
      })
      if (!settled.refund) {
        throw new Error('Billing release transaction was not created.')
      }
      return settled.refund
    } catch (error) {
      if (error instanceof BillingHoldNotActiveError) {
        throw new HttpError(409, 'BILLING_HOLD_NOT_ACTIVE', {
          fallbackMessage: 'Billing hold is not active.',
          messageKey: 'api_error_validation_failed',
        })
      }
      throw error
    }
  }

  async reserveCredits(input: ReserveCreditsInput, tx?: import('../../db/client').MinaDbTransaction): Promise<BillingHold> {
    assertFiniteAmount(input.amount, 'Reserve amount')
    if (input.amount < 0) {
      throw new HttpError(422, 'BILLING_AMOUNT_INVALID', {
        fallbackMessage: 'Reserve amount must not be negative.',
        messageKey: 'api_error_validation_failed',
      })
    }
    const timestamp = nowIso()
    return this.repository.reserveHold({
      accountId: input.accountId,
      amount: roundAmount(input.amount),
      ...this.dimensions(input),
      currency: input.currency ?? DEFAULT_CURRENCY,
      description: input.description,
      id: createId('billing_hold'),
      ...(input.metadata ? { metadata: input.metadata } : {}),
      operationKey: input.operationKey,
      reason: input.reason,
      sourceId: input.sourceId,
      sourceType: input.sourceType,
      timestamp,
      transactionId: createId('billing_txn'),
      transactionIdempotencyKey: `${input.operationKey}:hold`,
    }, tx)
  }

  findUsageHold(accountId: string, operationKey: string) {
    return this.repository.findHoldByOperationKey(accountId, operationKey)
  }

  /** Recover only closed/deleted runs after a grace period for late receipts. */
  async reconcileKnowledgeUsageHolds(cutoff = new Date(Date.now() - 300_000)): Promise<void> {
    const pending = await this.repository.listInterruptedKnowledgeHolds?.(cutoff) ?? []
    for (const { hold, totalTokens } of pending) {
      try {
        if (totalTokens !== null && typeof hold.metadata?.unitPrice === 'number') {
          await this.captureUsageHold({ holdId: hold.id, actualAmount: totalTokens * hold.metadata.unitPrice,
            ...this.dimensionsFromHoldMetadata(hold.metadata), description: 'Knowledge retrieval token usage recovered', metadata: { ...hold.metadata, totalTokens },
          })
        } else await this.releaseHold({ holdId: hold.id, reason: 'interrupted_knowledge_call', description: 'Interrupted knowledge retrieval reservation released' })
      } catch (error) {
        // A concurrent worker or late receipt may have already settled this hold.
        if ((await this.requireHold(hold.id)).status === 'held') throw error
      }
    }
  }

  /** Return the reservation and charge exact AI usage atomically under the account lock. */
  async captureUsageHold(input: CaptureHoldInput): Promise<void> {
    const hold = await this.requireHold(input.holdId)
    assertFiniteAmount(input.actualAmount, 'Actual amount')
    const actual = roundAmount(input.actualAmount), timestamp = nowIso()
    if (hold.sourceType !== 'ai_call' || actual < 0 || actual > hold.originalAmount) throw new HttpError(422, 'BILLING_AMOUNT_INVALID', 'AI usage exceeds its reserved credit bound.')
    const shared = { accountId: hold.accountId, currency: hold.currency, holdId: hold.id, sourceId: hold.sourceId, sourceType: hold.sourceType, timestamp, ...this.dimensions(input), ...(input.metadata ? { metadata: input.metadata } : {}) }
    await this.repository.settleHold({ holdId: hold.id, status: 'captured', timestamp, captureAmount: actual, refundedAmount: roundAmount(hold.originalAmount - actual),
      // Both rows settle atomically; another call cannot spend reserved funds.
      refundTransaction: { ...shared, id: createId('billing_txn'), idempotencyKey: `${hold.operationKey}:release-reservation`, amount: hold.originalAmount, description: 'AI usage reservation settled', type: 'task_refund' },
      captureTransaction: { ...shared, id: createId('billing_txn'), idempotencyKey: `${hold.operationKey}:usage`, amount: -actual, description: input.description, type: 'ai_usage' },
    })
  }

  private async requireHold(holdId: string): Promise<BillingHold> {
    const hold = await this.repository.findHoldById(holdId)
    if (!hold) {
      throw new HttpError(404, 'BILLING_HOLD_NOT_FOUND', {
        fallbackMessage: 'Billing hold not found.',
        messageKey: 'api_error_not_found',
      })
    }
    return hold
  }

  private dimensions(input: BillingDimensions): BillingDimensions {
    return {
      ...(input.billingMetric ? { billingMetric: input.billingMetric } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.taskKind ? { taskKind: input.taskKind } : {}),
    }
  }

  private dimensionsFromHoldMetadata(metadata: BillingTransactionMetadata | undefined): BillingDimensions {
    if (!metadata) {
      return {}
    }
    return {
      ...(typeof metadata.billingMetric === 'string' ? { billingMetric: metadata.billingMetric } : {}),
      ...(typeof metadata.model === 'string' ? { model: metadata.model } : {}),
      ...(typeof metadata.provider === 'string' ? { provider: metadata.provider } : {}),
      ...(typeof metadata.taskKind === 'string' ? { taskKind: metadata.taskKind } : {}),
    }
  }
}
