import type {
  BillingHoldStatus,
  BillingHold,
  BillingModelSpend,
  BillingPaymentProvider,
  BillingSourceType,
  BillingTrendPoint,
  BillingTransaction,
  BillingTransactionMetadata,
  BillingTransactionType,
} from '@mina/contracts/modules/billing'

export interface AccountBillingSnapshot {
  accountId: string
  creditBalance: number
}

export interface BillingBalanceMutationInput {
  accountId: string
  amount: number
  currency: string
  description: string
  externalProvider?: BillingPaymentProvider
  externalReference?: string
  holdId?: string
  id: string
  idempotencyKey: string
  metadata?: BillingTransactionMetadata
  billingMetric?: string
  model?: string
  provider?: string
  sourceId?: string
  sourceType: BillingSourceType
  taskKind?: string
  timestamp: string
  type: BillingTransactionType
}

export interface CreateBillingHoldInput {
  accountId: string
  amount: number
  currency: string
  description: string
  id: string
  metadata?: BillingTransactionMetadata
  operationKey: string
  reason: string
  sourceId: string
  sourceType: BillingSourceType
  timestamp: string
}

export interface ReserveBillingHoldInput extends CreateBillingHoldInput {
  billingMetric?: string
  model?: string
  provider?: string
  taskKind?: string
  transactionId: string
  transactionIdempotencyKey: string
}

export interface SettleBillingHoldInput {
  captureAmount: number
  captureTransaction?: BillingBalanceMutationInput
  holdId: string
  refundTransaction?: BillingBalanceMutationInput
  refundedAmount: number
  status: Extract<BillingHoldStatus, 'captured' | 'released'>
  timestamp: string
}

export interface SettleBillingHoldResult {
  captured?: BillingTransaction
  hold: BillingHold
  refund?: BillingTransaction
}

export interface ListBillingTransactionsInput {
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
}

export interface ListBillingTransactionsResult {
  items: BillingTransaction[]
  nextCursor?: string
}

export interface ListBillingTrendInput {
  accountId: string
  from: string
  to: string
}

export interface ListBillingTrendResult {
  items: BillingTrendPoint[]
}

export type BillingModelSpendRow = BillingModelSpend

/**
 * The resulting balance would not fit the ledger's `numeric(16, 6)` columns.
 * Raised under the balance row lock, which is the only point that can see the
 * sum of a concurrent top-up and this one.
 */
export class CreditBalanceLimitError extends Error {
  constructor(readonly attemptedBalance: number) {
    super(`Account credit balance limit exceeded: ${attemptedBalance}`)
    this.name = 'CreditBalanceLimitError'
  }
}

export class InsufficientCreditsError extends Error {
  constructor() { super('Insufficient account credits.'); this.name = 'InsufficientCreditsError' }
}

export class BillingHoldNotActiveError extends Error {
  constructor(readonly holdStatus: BillingHoldStatus) {
    super(`Billing hold is not active: ${holdStatus}`)
    this.name = 'BillingHoldNotActiveError'
  }
}

export interface BillingRepository {
  listInterruptedKnowledgeHolds?(cutoff: Date): Promise<{ hold: BillingHold; totalTokens: number | null }[]>
  createHold(input: CreateBillingHoldInput): Promise<BillingHold>
  findHoldById(holdId: string): Promise<BillingHold | undefined>
  findHoldByOperationKey(accountId: string, operationKey: string): Promise<BillingHold | undefined>
  findTransactionById(accountId: string, transactionId: string): Promise<BillingTransaction | undefined>
  getAccountSnapshot(accountId: string): Promise<AccountBillingSnapshot | undefined>
  listTrend(input: ListBillingTrendInput): Promise<ListBillingTrendResult>
  /** Spend by model over the window: charges net of their refunds, with the tokens they used. */
  listSpendByModel(input: ListBillingTrendInput): Promise<BillingModelSpendRow[]>
  listTransactions(input: ListBillingTransactionsInput): Promise<ListBillingTransactionsResult>
  mutateBalance(input: BillingBalanceMutationInput): Promise<BillingTransaction>
  reserveHold(input: ReserveBillingHoldInput, tx?: import('../../db/client').MinaDbTransaction): Promise<BillingHold>
  settleHold(input: SettleBillingHoldInput): Promise<SettleBillingHoldResult>
}
