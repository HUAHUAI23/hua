import {
  type BillingHold,
  type BillingTransaction,
} from '@mina/contracts/modules/billing'

import type {
  AccountBillingSnapshot,
  BillingBalanceMutationInput,
  BillingRepository,
  CreateBillingHoldInput,
  ListBillingTransactionsInput,
  ListBillingTransactionsResult,
  BillingModelSpendRow,
  ListBillingTrendInput,
  ListBillingTrendResult,
  ReserveBillingHoldInput,
  SettleBillingHoldInput,
  SettleBillingHoldResult,
} from '../../../modules/billing/billing.repository'
import { CREDIT_AMOUNT_MAX } from '@mina/contracts/modules/billing'

import { BillingHoldNotActiveError, CreditBalanceLimitError, InsufficientCreditsError } from '../../../modules/billing/billing.repository'
import { clone } from '../shared/clone'

const cursorSeparator = '|'

const cursorFromTransaction = (transaction: BillingTransaction): string =>
  `${transaction.createdAt}${cursorSeparator}${transaction.id}`

const parseCursor = (cursor: string): { createdAt: string; id?: string } => {
  const [createdAt, ...idParts] = cursor.split(cursorSeparator)
  const id = idParts.join(cursorSeparator)
  return id ? { createdAt: createdAt ?? '', id } : { createdAt: createdAt ?? '' }
}

const isBeforeCursor = (transaction: BillingTransaction, cursor: string): boolean => {
  const parsed = parseCursor(cursor)
  if (transaction.createdAt !== parsed.createdAt) {
    return transaction.createdAt < parsed.createdAt
  }
  return parsed.id ? transaction.id < parsed.id : false
}

const transactionIdempotencyMapKey = (accountId: string, idempotencyKey: string): string =>
  `${accountId}\u0000${idempotencyKey}`

export class FakeBillingRepository implements BillingRepository {
  readonly #balances = new Map<string, number>()
  readonly #holds = new Map<string, BillingHold>()
  readonly #transactions = new Map<string, BillingTransaction>()
  readonly #transactionIdsByIdempotencyKey = new Map<string, string>()

  constructor(initialBalances: Record<string, number> = {}) {
    for (const [accountId, balance] of Object.entries(initialBalances)) {
      this.#balances.set(accountId, balance)
    }
  }

  async createHold(input: CreateBillingHoldInput): Promise<BillingHold> {
    const existing = await this.findHoldByOperationKey(input.accountId, input.operationKey)
    if (existing) {
      return existing
    }
    const hold: BillingHold = {
      accountId: input.accountId,
      capturedAmount: 0,
      createdAt: input.timestamp,
      currency: input.currency,
      description: input.description,
      id: input.id,
      ...(input.metadata ? { metadata: clone(input.metadata) } : {}),
      operationKey: input.operationKey,
      originalAmount: input.amount,
      reason: input.reason,
      refundedAmount: 0,
      sourceId: input.sourceId,
      sourceType: input.sourceType,
      status: 'held',
      updatedAt: input.timestamp,
    }
    this.#holds.set(hold.id, hold)
    return clone(hold)
  }

  async findHoldById(holdId: string): Promise<BillingHold | undefined> {
    const hold = this.#holds.get(holdId)
    return hold ? clone(hold) : undefined
  }

  async findHoldByOperationKey(accountId: string, operationKey: string): Promise<BillingHold | undefined> {
    const hold = [...this.#holds.values()].find((item) =>
      item.accountId === accountId && item.operationKey === operationKey)
    return hold ? clone(hold) : undefined
  }

  async findTransactionById(accountId: string, transactionId: string): Promise<BillingTransaction | undefined> {
    const transaction = this.#transactions.get(transactionId)
    return transaction?.accountId === accountId ? clone(transaction) : undefined
  }

  async getAccountSnapshot(accountId: string): Promise<AccountBillingSnapshot | undefined> {
    return {
      accountId,
      creditBalance: this.#balances.get(accountId) ?? 0,
    }
  }

  async listSpendByModel(input: ListBillingTrendInput): Promise<BillingModelSpendRow[]> {
    const byModel = new Map<string, BillingModelSpendRow>()
    for (const transaction of this.#transactions.values()) {
      if (transaction.accountId !== input.accountId || transaction.createdAt < input.from || transaction.createdAt > input.to || !transaction.model) continue
      const key = `${transaction.taskKind ?? ''}|${transaction.provider ?? ''}|${transaction.model}`
      const row = byModel.get(key) ?? { ...(transaction.taskKind ? { taskKind: transaction.taskKind } : {}), ...(transaction.provider ? { provider: transaction.provider } : {}), model: transaction.model, spent: 0, count: 0 }
      const charge = ['task_hold', 'task_capture', 'ai_usage'].includes(transaction.type) && transaction.amount < 0
      if (charge) row.spent += -transaction.amount
      if (transaction.type === 'task_refund' && transaction.amount > 0) row.spent -= transaction.amount
      if (transaction.type === 'task_capture' || transaction.type === 'ai_usage') row.count += 1
      if (transaction.type === 'ai_usage') {
        const metadata = transaction.metadata ?? {}
        if (typeof metadata.inputTokens === 'number') row.inputTokens = (row.inputTokens ?? 0) + metadata.inputTokens
        if (typeof metadata.outputTokens === 'number') row.outputTokens = (row.outputTokens ?? 0) + metadata.outputTokens
      }
      byModel.set(key, row)
    }
    return [...byModel.values()].filter(row => row.spent > 0).sort((a, b) => b.spent - a.spent)
  }

  async listTrend(input: ListBillingTrendInput): Promise<ListBillingTrendResult> {
    const totals = new Map<string, { spent: number; toppedUp: number }>()
    for (const transaction of this.#transactions.values()) {
      if (
        transaction.accountId !== input.accountId ||
        transaction.createdAt < input.from ||
        transaction.createdAt > input.to
      ) {
        continue
      }

      const date = transaction.createdAt.slice(0, 10)
      const current = totals.get(date) ?? { spent: 0, toppedUp: 0 }
      if (
        (transaction.type === 'task_hold' || transaction.type === 'task_capture' || transaction.type === 'ai_usage') &&
        transaction.amount < 0
      ) {
        current.spent += Math.abs(transaction.amount)
      }
      if (transaction.type === 'task_refund' && transaction.amount > 0) {
        current.spent -= transaction.amount
      }
      if (transaction.type === 'top_up' && transaction.amount > 0) {
        current.toppedUp += transaction.amount
      }
      totals.set(date, current)
    }

    return {
      items: [...totals.entries()]
        .map(([date, total]) => ({
          date,
          spent: Math.max(0, total.spent),
          toppedUp: Math.max(0, total.toppedUp),
        }))
        .sort((left, right) => left.date.localeCompare(right.date)),
    }
  }

  async listTransactions(input: ListBillingTransactionsInput): Promise<ListBillingTransactionsResult> {
    const rows = [...this.#transactions.values()]
      .filter((transaction) =>
        transaction.accountId === input.accountId &&
        (!input.type || transaction.type === input.type) &&
        (!input.sourceType || transaction.sourceType === input.sourceType) &&
        (!input.taskKind || transaction.taskKind === input.taskKind) &&
        (!input.provider || transaction.provider === input.provider) &&
        (!input.model || transaction.model === input.model) &&
        (!input.billingMetric || transaction.billingMetric === input.billingMetric) &&
        (!input.createdFrom || transaction.createdAt >= input.createdFrom) &&
        (!input.createdTo || transaction.createdAt <= input.createdTo) &&
        (
          input.includeInternalSettlements ||
          input.type === 'task_capture' ||
          transaction.type !== 'task_capture' ||
          transaction.amount !== 0
        ) &&
        (!input.cursor || isBeforeCursor(transaction, input.cursor))
      )
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id))

    const page = rows.slice(0, input.limit)
    const next = rows[input.limit]
    const last = page.at(-1)
    return {
      items: page.map(clone),
      ...(next && last ? { nextCursor: cursorFromTransaction(last) } : {}),
    }
  }

  async mutateBalance(input: BillingBalanceMutationInput): Promise<BillingTransaction> {
    const existingId = this.#transactionIdsByIdempotencyKey.get(transactionIdempotencyMapKey(input.accountId, input.idempotencyKey))
    if (existingId) {
      const existing = this.#transactions.get(existingId)
      if (existing) {
        return clone(existing)
      }
    }

    const currentBalance = this.#balances.get(input.accountId) ?? 0
    const nextBalance = currentBalance + input.amount
    if (nextBalance < 0) {
      throw new InsufficientCreditsError()
    }
    if (nextBalance > CREDIT_AMOUNT_MAX) {
      throw new CreditBalanceLimitError(nextBalance)
    }
    this.#balances.set(input.accountId, nextBalance)

    const transaction: BillingTransaction = {
      accountId: input.accountId,
      amount: input.amount,
      balanceAfter: nextBalance,
      createdAt: input.timestamp,
      currency: input.currency,
      description: input.description,
      ...(input.billingMetric ? { billingMetric: input.billingMetric } : {}),
      ...(input.externalProvider ? { externalProvider: input.externalProvider } : {}),
      ...(input.externalReference ? { externalReference: input.externalReference } : {}),
      ...(input.holdId ? { holdId: input.holdId } : {}),
      id: input.id,
      idempotencyKey: input.idempotencyKey,
      ...(input.metadata ? { metadata: clone(input.metadata) } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.sourceId ? { sourceId: input.sourceId } : {}),
      sourceType: input.sourceType,
      status: 'succeeded',
      ...(input.taskKind ? { taskKind: input.taskKind } : {}),
      type: input.type,
    }
    this.#transactions.set(transaction.id, transaction)
    this.#transactionIdsByIdempotencyKey.set(transactionIdempotencyMapKey(transaction.accountId, transaction.idempotencyKey), transaction.id)
    return clone(transaction)
  }

  async reserveHold(input: ReserveBillingHoldInput): Promise<BillingHold> {
    const existing = await this.findHoldByOperationKey(input.accountId, input.operationKey)
    if (existing) {
      return existing
    }

    const currentBalance = this.#balances.get(input.accountId) ?? 0
    const nextBalance = currentBalance - input.amount
    if (nextBalance < 0) {
      throw new InsufficientCreditsError()
    }

    const hold = await this.createHold(input)
    if (input.amount > 0) {
      await this.mutateBalance({
        accountId: input.accountId,
        amount: -input.amount,
        ...(input.billingMetric ? { billingMetric: input.billingMetric } : {}),
        currency: input.currency,
        description: input.description,
        holdId: hold.id,
        id: input.transactionId,
        idempotencyKey: input.transactionIdempotencyKey,
        ...(input.metadata ? { metadata: input.metadata } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.provider ? { provider: input.provider } : {}),
        sourceId: input.sourceId,
        sourceType: input.sourceType,
        ...(input.taskKind ? { taskKind: input.taskKind } : {}),
        timestamp: input.timestamp,
        type: 'task_hold',
      })
    }
    return hold
  }

  async settleHold(input: SettleBillingHoldInput): Promise<SettleBillingHoldResult> {
    const hold = this.#holds.get(input.holdId)
    if (!hold) {
      throw new Error('Billing hold was not found.')
    }

    if (hold.status !== 'held') {
      const captured = input.captureTransaction
        ? [...this.#transactions.values()].find((transaction) =>
            transaction.accountId === input.captureTransaction?.accountId &&
            transaction.idempotencyKey === input.captureTransaction.idempotencyKey)
        : undefined
      const refund = input.refundTransaction
        ? [...this.#transactions.values()].find((transaction) =>
            transaction.accountId === input.refundTransaction?.accountId &&
            transaction.idempotencyKey === input.refundTransaction.idempotencyKey)
        : undefined
      if (
        hold.status === input.status &&
        (!input.captureTransaction || captured) &&
        (!input.refundTransaction || refund)
      ) {
        return {
          ...(captured ? { captured: clone(captured) } : {}),
          hold: clone(hold),
          ...(refund ? { refund: clone(refund) } : {}),
        }
      }
      throw new BillingHoldNotActiveError(hold.status)
    }

    const refundFirst = hold.sourceType === 'ai_call' && input.captureTransaction?.type === 'ai_usage'
    let refund = refundFirst && input.refundTransaction ? await this.mutateBalance(input.refundTransaction) : undefined
    const captured = input.captureTransaction
      ? await this.mutateBalance(input.captureTransaction)
      : undefined
    if (!refundFirst && input.refundTransaction) refund = await this.mutateBalance(input.refundTransaction)

    const updated: BillingHold = {
      ...hold,
      capturedAmount: input.captureAmount,
      ...(input.status === 'captured' ? { capturedAt: input.timestamp } : {}),
      refundedAmount: input.refundedAmount,
      ...(input.refundedAmount > 0 || input.status === 'released' ? { releasedAt: input.timestamp } : {}),
      status: input.status,
      updatedAt: input.timestamp,
    }
    this.#holds.set(updated.id, updated)
    return {
      ...(captured ? { captured } : {}),
      hold: clone(updated),
      ...(refund ? { refund } : {}),
    }
  }

  readBalance(accountId: string): number {
    return this.#balances.get(accountId) ?? 0
  }

  seedBalance(accountId: string, balance: number): void {
    this.#balances.set(accountId, balance)
  }

  /** Every account's ledger, for the doubles that read across accounts. */
  snapshotTransactions(): BillingTransaction[] {
    return [...this.#transactions.values()].map(clone)
  }

  seedTransaction(transaction: BillingTransaction): void {
    this.#transactions.set(transaction.id, clone(transaction))
    this.#transactionIdsByIdempotencyKey.set(transactionIdempotencyMapKey(transaction.accountId, transaction.idempotencyKey), transaction.id)
  }
}
