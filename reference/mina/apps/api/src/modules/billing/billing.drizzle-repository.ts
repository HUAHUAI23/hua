import { CreditBalanceLimitError, InsufficientCreditsError, type BillingModelSpendRow } from './billing.repository'
import type { BillingHold, BillingTransaction } from '@mina/contracts/modules/billing'
import { CREDIT_AMOUNT_MAX } from '@mina/contracts/modules/billing'
import { and, asc, desc, eq, gte, inArray, isNull, lt, lte, not, or, sql } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { accounts, agentLlmCalls, billingHolds, billingTransactions, chatAssistantRuns } from '../../db/schema'
import type {
  AccountBillingSnapshot,
  BillingBalanceMutationInput,
  BillingRepository,
  CreateBillingHoldInput,
  ListBillingTransactionsInput,
  ListBillingTransactionsResult,
  ListBillingTrendInput,
  ListBillingTrendResult,
  ReserveBillingHoldInput,
  SettleBillingHoldInput,
  SettleBillingHoldResult,
} from './billing.repository'
import { settleBillingHoldInTransaction } from './billing.drizzle-settlement'
import { billingHoldFromRow, billingTransactionFromRow } from './billing.drizzle-types'

type BillingTransactionRow = typeof billingTransactions.$inferSelect

const toIso = (value: Date): string => value.toISOString()
const cursorSeparator = '|'

const cursorFromRow = (row: Pick<BillingTransactionRow, 'createdAt' | 'id'>): string =>
  `${toIso(row.createdAt)}${cursorSeparator}${row.id}`

const parseCursor = (cursor: string): { createdAt: Date; id?: string } | undefined => {
  const [createdAtValue, ...idParts] = cursor.split(cursorSeparator)
  if (!createdAtValue) {
    return undefined
  }
  const createdAt = new Date(createdAtValue)
  if (!Number.isFinite(createdAt.getTime())) {
    return undefined
  }
  const id = idParts.join(cursorSeparator)
  return id ? { createdAt, id } : { createdAt }
}

export class DrizzleBillingRepository implements BillingRepository {
  constructor(private readonly db: MinaDbClient) {}

  async listInterruptedKnowledgeHolds(cutoff: Date) {
    const rows = await this.db.select({ hold: billingHolds, totalTokens: agentLlmCalls.totalTokens, finishReason: agentLlmCalls.finishReason, errorCode: agentLlmCalls.errorCode })
      .from(billingHolds)
      .leftJoin(chatAssistantRuns, and(eq(chatAssistantRuns.id, sql`${billingHolds.metadata}->>'runId'`), eq(chatAssistantRuns.accountId, billingHolds.accountId)))
      .leftJoin(agentLlmCalls, and(eq(agentLlmCalls.id, sql`${billingHolds.metadata}->>'llmTraceId'`), eq(agentLlmCalls.accountId, billingHolds.accountId)))
      .where(and(eq(billingHolds.status, 'held'), eq(billingHolds.sourceType, 'ai_call'), eq(billingHolds.reason, 'knowledge_model_call'), lt(billingHolds.createdAt, cutoff),
        or(isNull(chatAssistantRuns.id), and(not(inArray(chatAssistantRuns.status, ['running', 'queued'])), lt(chatAssistantRuns.updatedAt, cutoff)))))
      .orderBy(asc(billingHolds.createdAt), asc(billingHolds.id)).limit(100)
    return rows.map(row => ({ hold: billingHoldFromRow(row.hold), totalTokens: row.finishReason === 'stop' && !row.errorCode ? row.totalTokens : null }))
  }

  async createHold(input: CreateBillingHoldInput): Promise<BillingHold> {
    const [row] = await this.db
      .insert(billingHolds)
      .values({
        accountId: input.accountId,
        currency: input.currency,
        description: input.description,
        id: input.id,
        metadata: input.metadata ?? null,
        operationKey: input.operationKey,
        originalAmount: String(input.amount),
        reason: input.reason,
        sourceId: input.sourceId,
        sourceType: input.sourceType,
        status: 'held',
        createdAt: new Date(input.timestamp),
        updatedAt: new Date(input.timestamp),
      })
      .onConflictDoNothing({ target: [billingHolds.accountId, billingHolds.operationKey] })
      .returning()

    if (row) {
      return billingHoldFromRow(row)
    }
    const existing = await this.findHoldByOperationKey(input.accountId, input.operationKey)
    if (!existing) {
      throw new Error('Billing hold was not created.')
    }
    return existing
  }

  async findHoldById(holdId: string): Promise<BillingHold | undefined> {
    const [row] = await this.db.select().from(billingHolds).where(eq(billingHolds.id, holdId)).limit(1)
    return row ? billingHoldFromRow(row) : undefined
  }

  async findHoldByOperationKey(accountId: string, operationKey: string): Promise<BillingHold | undefined> {
    const [row] = await this.db
      .select()
      .from(billingHolds)
      .where(and(eq(billingHolds.accountId, accountId), eq(billingHolds.operationKey, operationKey)))
      .limit(1)
    return row ? billingHoldFromRow(row) : undefined
  }

  async findTransactionById(accountId: string, transactionId: string): Promise<BillingTransaction | undefined> {
    const [row] = await this.db
      .select()
      .from(billingTransactions)
      .where(and(eq(billingTransactions.accountId, accountId), eq(billingTransactions.id, transactionId)))
      .limit(1)
    return row ? billingTransactionFromRow(row) : undefined
  }

  async getAccountSnapshot(accountId: string): Promise<AccountBillingSnapshot | undefined> {
    const [row] = await this.db
      .select({ accountId: accounts.id, creditBalance: accounts.creditBalance })
      .from(accounts)
      .where(eq(accounts.id, accountId))
      .limit(1)
    return row ? { accountId: row.accountId, creditBalance: Number(row.creditBalance) } : undefined
  }

  async listTrend(input: ListBillingTrendInput): Promise<ListBillingTrendResult> {
    const daySql = sql<string>`to_char(date_trunc('day', ${billingTransactions.createdAt} at time zone 'UTC'), 'YYYY-MM-DD')`
    const rows = await this.db
      .select({
        date: daySql,
        spent: sql<string>`
          coalesce(sum(
            case
              when ${billingTransactions.type} in ('task_hold', 'task_capture', 'ai_usage') and ${billingTransactions.amount} < 0
                then -${billingTransactions.amount}
              when ${billingTransactions.type} = 'task_refund' and ${billingTransactions.amount} > 0
                then -${billingTransactions.amount}
              else 0
            end
          ), 0)
        `,
        toppedUp: sql<string>`
          coalesce(sum(
            case
              when ${billingTransactions.type} = 'top_up' and ${billingTransactions.amount} > 0
                then ${billingTransactions.amount}
              else 0
            end
          ), 0)
        `,
      })
      .from(billingTransactions)
      .where(and(
        eq(billingTransactions.accountId, input.accountId),
        gte(billingTransactions.createdAt, new Date(input.from)),
        lte(billingTransactions.createdAt, new Date(input.to)),
      ))
      .groupBy(daySql)
      .orderBy(daySql)

    return {
      items: rows.map((row) => ({
        date: row.date,
        spent: Math.max(0, Number(row.spent)),
        toppedUp: Math.max(0, Number(row.toppedUp)),
      })),
    }
  }

  async listSpendByModel(input: ListBillingTrendInput): Promise<BillingModelSpendRow[]> {
    const spent = sql<string>`coalesce(sum(case
      when ${billingTransactions.type} in ('task_hold', 'task_capture', 'ai_usage') and ${billingTransactions.amount} < 0 then -${billingTransactions.amount}
      when ${billingTransactions.type} = 'task_refund' and ${billingTransactions.amount} > 0 then -${billingTransactions.amount}
      else 0 end), 0)`
    const tokens = (key: string) => sql<string | null>`sum(case when ${billingTransactions.type} = 'ai_usage'
      then nullif(${billingTransactions.metadata}->>${key}, '')::numeric end)`
    const rows = await this.db
      .select({
        taskKind: billingTransactions.taskKind,
        provider: billingTransactions.provider,
        model: billingTransactions.model,
        spent,
        count: sql<string>`count(*) filter (where ${billingTransactions.type} in ('task_capture', 'ai_usage'))`,
        inputTokens: tokens('inputTokens'),
        outputTokens: tokens('outputTokens'),
      })
      .from(billingTransactions)
      .where(and(
        eq(billingTransactions.accountId, input.accountId),
        gte(billingTransactions.createdAt, new Date(input.from)),
        lte(billingTransactions.createdAt, new Date(input.to)),
        sql`${billingTransactions.model} is not null`,
      ))
      .groupBy(billingTransactions.taskKind, billingTransactions.provider, billingTransactions.model)
      .orderBy(desc(spent))
    return rows.flatMap((row) => {
      const total = Math.max(0, Number(row.spent))
      if (!row.model || total <= 0) return []
      return [{
        ...(row.taskKind ? { taskKind: row.taskKind } : {}),
        ...(row.provider ? { provider: row.provider } : {}),
        model: row.model,
        spent: total,
        count: Number(row.count),
        ...(row.inputTokens !== null ? { inputTokens: Number(row.inputTokens) } : {}),
        ...(row.outputTokens !== null ? { outputTokens: Number(row.outputTokens) } : {}),
      }]
    })
  }

  async listTransactions(input: ListBillingTransactionsInput): Promise<ListBillingTransactionsResult> {
    const limit = input.limit + 1
    const cursor = input.cursor ? parseCursor(input.cursor) : undefined
    const predicates = [
      eq(billingTransactions.accountId, input.accountId),
      ...(cursor
        ? [
          cursor.id
            ? or(
              lt(billingTransactions.createdAt, cursor.createdAt),
              and(eq(billingTransactions.createdAt, cursor.createdAt), lt(billingTransactions.id, cursor.id)),
            )
            : lt(billingTransactions.createdAt, cursor.createdAt),
        ]
        : []),
      ...(input.type ? [eq(billingTransactions.type, input.type)] : []),
      ...(input.sourceType ? [eq(billingTransactions.sourceType, input.sourceType)] : []),
      ...(input.taskKind ? [eq(billingTransactions.taskKind, input.taskKind)] : []),
      ...(input.provider ? [eq(billingTransactions.provider, input.provider)] : []),
      ...(input.model ? [eq(billingTransactions.model, input.model)] : []),
      ...(input.billingMetric ? [eq(billingTransactions.billingMetric, input.billingMetric)] : []),
      ...(input.createdFrom ? [gte(billingTransactions.createdAt, new Date(input.createdFrom))] : []),
      ...(input.createdTo ? [lte(billingTransactions.createdAt, new Date(input.createdTo))] : []),
      ...(!input.includeInternalSettlements && input.type !== 'task_capture'
        ? [or(not(eq(billingTransactions.type, 'task_capture')), not(eq(billingTransactions.amount, '0')))]
        : []),
    ]
    const rows = await this.db
      .select()
      .from(billingTransactions)
      .where(and(...predicates))
      .orderBy(desc(billingTransactions.createdAt), desc(billingTransactions.id))
      .limit(limit)
    const page = rows.slice(0, input.limit)
    const last = page.at(-1)
    return {
      items: page.map(billingTransactionFromRow),
      ...(rows.length > input.limit && last ? { nextCursor: cursorFromRow(last) } : {}),
    }
  }

  async mutateBalance(input: BillingBalanceMutationInput): Promise<BillingTransaction> {
    return this.db.transaction(tx => mutateBalanceInTransaction(tx, input))
  }

  async reserveHold(input: ReserveBillingHoldInput, transaction?: MinaDbTransaction): Promise<BillingHold> {
    const reserve = async (tx: MinaDbTransaction) => {
      const [existingHold] = await tx
        .select()
        .from(billingHolds)
        .where(and(eq(billingHolds.accountId, input.accountId), eq(billingHolds.operationKey, input.operationKey)))
        .limit(1)
      if (existingHold) {
        return billingHoldFromRow(existingHold)
      }

      const [lockedAccount] = await tx
        .select({ id: accounts.id, creditBalance: accounts.creditBalance })
        .from(accounts)
        .where(eq(accounts.id, input.accountId))
        .for('update')
        .limit(1)
      if (!lockedAccount) {
        throw new Error('Billing account was not found.')
      }

      const [holdCreatedWhileWaitingForLock] = await tx
        .select()
        .from(billingHolds)
        .where(and(eq(billingHolds.accountId, input.accountId), eq(billingHolds.operationKey, input.operationKey)))
        .limit(1)
      if (holdCreatedWhileWaitingForLock) {
        return billingHoldFromRow(holdCreatedWhileWaitingForLock)
      }

      const currentBalance = Number(lockedAccount.creditBalance)
      const nextBalance = currentBalance - input.amount
      if (nextBalance < 0) {
        throw new InsufficientCreditsError()
      }

      const [holdRow] = await tx
        .insert(billingHolds)
        .values({
          accountId: input.accountId,
          currency: input.currency,
          description: input.description,
          id: input.id,
          metadata: input.metadata ?? null,
          operationKey: input.operationKey,
          originalAmount: String(input.amount),
          reason: input.reason,
          sourceId: input.sourceId,
          sourceType: input.sourceType,
          status: 'held',
          createdAt: new Date(input.timestamp),
          updatedAt: new Date(input.timestamp),
        })
        .onConflictDoNothing({ target: [billingHolds.accountId, billingHolds.operationKey] })
        .returning()

      if (!holdRow) {
        const [createdByConcurrentTxn] = await tx
          .select()
          .from(billingHolds)
          .where(and(eq(billingHolds.accountId, input.accountId), eq(billingHolds.operationKey, input.operationKey)))
          .limit(1)
        if (!createdByConcurrentTxn) {
          throw new Error('Billing hold was not created.')
        }
        return billingHoldFromRow(createdByConcurrentTxn)
      }

      if (input.amount > 0) {
        await tx
          .update(accounts)
          .set({
            creditBalance: String(nextBalance),
            updatedAt: new Date(input.timestamp),
          })
          .where(eq(accounts.id, input.accountId))

        const [transaction] = await tx
          .insert(billingTransactions)
          .values({
            accountId: input.accountId,
            amount: String(-input.amount),
            balanceAfter: String(nextBalance),
            billingMetric: input.billingMetric ?? null,
            currency: input.currency,
            description: input.description,
            externalProvider: null,
            externalReference: null,
            holdId: holdRow.id,
            id: input.transactionId,
            idempotencyKey: input.transactionIdempotencyKey,
            metadata: input.metadata ?? null,
            model: input.model ?? null,
            provider: input.provider ?? null,
            sourceId: input.sourceId,
            sourceType: input.sourceType,
            status: 'succeeded',
            taskKind: input.taskKind ?? null,
            type: 'task_hold',
            createdAt: new Date(input.timestamp),
          })
          .onConflictDoNothing({ target: [billingTransactions.accountId, billingTransactions.idempotencyKey] })
          .returning({ id: billingTransactions.id })

        if (!transaction) {
          throw new Error('Billing hold transaction was not created.')
        }
      }

      return billingHoldFromRow(holdRow)
    }
    return transaction ? reserve(transaction) : this.db.transaction(reserve)
  }

  async settleHold(input: SettleBillingHoldInput): Promise<SettleBillingHoldResult> {
    return this.db.transaction((tx) => settleBillingHoldInTransaction(tx, input))
  }
}

/**
 * Moves one account's balance and writes its ledger row, under that account's row lock, inside
 * the caller's transaction. Idempotent on `(account, idempotency key)`: a repeat returns the row
 * already written. Market purchases, settlements and credit-paid memberships use it so the money
 * and what it pays for commit together.
 */
export const mutateBalanceInTransaction = async (tx: MinaDbTransaction, input: BillingBalanceMutationInput): Promise<BillingTransaction> => {
  const [lockedAccount] = await tx
    .select({ id: accounts.id, creditBalance: accounts.creditBalance })
    .from(accounts)
    .where(eq(accounts.id, input.accountId))
    .for('update')
    .limit(1)

  if (!lockedAccount) {
    throw new Error('Billing account was not found.')
  }

  const [existing] = await tx
    .select()
    .from(billingTransactions)
    .where(and(eq(billingTransactions.accountId, input.accountId), eq(billingTransactions.idempotencyKey, input.idempotencyKey)))
    .limit(1)
  if (existing) {
    return billingTransactionFromRow(existing)
  }

  const currentBalance = Number(lockedAccount.creditBalance)
  const nextBalance = Math.round((currentBalance + input.amount) * 1_000_000) / 1_000_000
  if (nextBalance < 0) {
    throw new InsufficientCreditsError()
  }
  // Each amount can be in range while their sum is not. This is the only
  // place that knows the resulting balance, and it runs under the row lock,
  // so it is the only check a concurrent write cannot slip past.
  if (nextBalance > CREDIT_AMOUNT_MAX) {
    throw new CreditBalanceLimitError(nextBalance)
  }

  await tx
    .update(accounts)
    .set({
      creditBalance: String(nextBalance),
      updatedAt: new Date(input.timestamp),
    })
    .where(eq(accounts.id, input.accountId))

  const [inserted] = await tx
    .insert(billingTransactions)
    .values({
      accountId: input.accountId,
      amount: String(input.amount),
      balanceAfter: String(nextBalance),
      currency: input.currency,
      description: input.description,
      externalProvider: input.externalProvider ?? null,
      externalReference: input.externalReference ?? null,
      holdId: input.holdId ?? null,
      id: input.id,
      idempotencyKey: input.idempotencyKey,
      metadata: input.metadata ?? null,
      billingMetric: input.billingMetric ?? null,
      model: input.model ?? null,
      provider: input.provider ?? null,
      sourceId: input.sourceId ?? null,
      sourceType: input.sourceType,
      taskKind: input.taskKind ?? null,
      status: 'succeeded',
      type: input.type,
      createdAt: new Date(input.timestamp),
    })
    .onConflictDoNothing({ target: [billingTransactions.accountId, billingTransactions.idempotencyKey] })
    .returning()

  if (inserted) {
    return billingTransactionFromRow(inserted)
  }
  throw new Error('Billing transaction was not created.')
}
