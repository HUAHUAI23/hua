import type {
  AdminTaskAggregate,
  AdminTaskAggregateQuery,
  AdminTaskFacetBucket,
  AdminTaskListItem,
  AdminTaskListQuery,
} from '@mina/contracts/modules/admin'
import {
  AdminTaskAggregateSchema,
  AdminTaskListItemSchema,
} from '@mina/contracts/modules/admin'
import type { BillingTransaction } from '@mina/contracts/modules/billing'
import { BillingTransactionSchema } from '@mina/contracts/modules/billing'
import type { TaskResource } from '@mina/contracts/modules/tasks'
import { and, asc, desc, eq, gte, lte, sql, type SQL } from 'drizzle-orm'
import { effectiveUpstream } from '@mina/contracts/schemas/ai-upstreams'
import type { PgColumn } from 'drizzle-orm/pg-core'

import type { MinaDbClient } from '../../db/client'
import { accounts, aiProviderCredentialVersions, billingTransactions, tasks, taskResources, users } from '../../db/schema'
import { taskFromRow, taskResourceFromRow } from '../tasks/tasks.drizzle-repository'
import type {
  AdminTaskListResult,
  AdminTaskRecord,
  AdminTasksRepository,
} from './admin-tasks.repository'

/** A facet list is a shortlist for filtering, not a report; the tail is noise. */
const FACET_LIMIT = 12
/** The table shows one line of prompt. Anything longer is detail-sheet material. */
const PROMPT_PREVIEW_LENGTH = 240

const toIso = (value: Date): string => value.toISOString()

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (match) => `\\${match}`)

/**
 * How long the task actually took. Measured from the first timestamp that means
 * "work started" — a sync task never gets `submittedAt`, an async one that
 * failed before submission never gets `startedAt` — so the fallback chain keeps
 * the column populated instead of blank for whole classes of task.
 */
const durationMsSql = sql<number | null>`
  case
    when ${tasks.completedAt} is null then null
    else greatest(
      0,
      round(extract(epoch from (
        ${tasks.completedAt} - coalesce(${tasks.startedAt}, ${tasks.submittedAt}, ${tasks.createdAt})
      )) * 1000)
    )
  end
`

/**
 * The one output resource the table renders as a thumbnail. An image wins over
 * a video of the same index because a video task also stores its cover frame,
 * and a page of 25 rows should not have to load 25 video streams to show what
 * was generated.
 */
const previewSql = sql<{ id: string; kind: string } | null>`(
  select jsonb_build_object('id', ${taskResources.id}, 'kind', ${taskResources.kind})
  from ${taskResources}
  where ${taskResources.taskId} = ${tasks.id}
    and ${taskResources.direction} = 'output'
  order by (case when ${taskResources.kind} = 'image' then 0 else 1 end),
    ${taskResources.outputIndex} asc nulls last,
    ${taskResources.id} asc
  limit 1
)`

/** What a task charged, falling back to the reservation while it is unfinished. */
const effectiveCostSql = sql<string>`coalesce(${tasks.actualCost}, ${tasks.estimatedCost})`

const listSelection = {
  accountId: tasks.accountId,
  accountName: accounts.name,
  actualCost: tasks.actualCost,
  completedAt: tasks.completedAt,
  createdAt: tasks.createdAt,
  credentialSource: tasks.credentialSource,
  // Use the version pinned at submission, including revoked versions, so key
  // rotation or deletion cannot relabel history. Never select secret columns.
  credentialConnection: sql<{ upstream?: string; baseUrl?: string } | null>`(
    select jsonb_build_object('upstream', ${aiProviderCredentialVersions.providerConfig} ->> 'upstream', 'baseUrl', ${aiProviderCredentialVersions.baseUrl})
    from ${aiProviderCredentialVersions}
    where ${aiProviderCredentialVersions.id} = ${tasks.credentialVersionId}
      and ${aiProviderCredentialVersions.accountId} = ${tasks.accountId}
    limit 1
  )`,
  displayName: users.displayName,
  durationMs: durationMsSql,
  email: users.email,
  errorCode: tasks.errorCode,
  errorDebugMessage: tasks.errorDebugMessage,
  errorMessage: tasks.errorMessage,
  errorMessageKey: tasks.errorMessageKey,
  errorParams: tasks.errorParams,
  estimatedCost: tasks.estimatedCost,
  externalTaskId: tasks.externalTaskId,
  id: tasks.id,
  kind: tasks.kind,
  mode: tasks.mode,
  model: tasks.model,
  outputCount: sql<number>`coalesce(jsonb_array_length(coalesce(${tasks.output} -> 'resources', '[]'::jsonb)), 0)::int`,
  preview: previewSql,
  prompt: sql<string | null>`left(coalesce(${tasks.config} ->> 'prompt', ''), ${PROMPT_PREVIEW_LENGTH})`,
  provider: tasks.provider,
  retryCount: tasks.retryCount,
  startedAt: tasks.startedAt,
  status: tasks.status,
  updatedAt: tasks.updatedAt,
  usageAmount: sql<string>`coalesce(${tasks.actualUsageAmount}, ${tasks.estimatedUsageAmount})`,
  usageMetric: tasks.usageMetric,
  userId: users.id,
  username: users.username,
}

type ListRow = {
  [K in keyof typeof listSelection]: (typeof listSelection)[K] extends SQL<infer V>
    ? V
    : unknown
}

const listItemFromRow = (row: ListRow): AdminTaskListItem =>
  AdminTaskListItemSchema.parse({
    ...(row.actualCost === null ? {} : { actualCost: Number(row.actualCost) }),
    ...(row.completedAt ? { completedAt: toIso(row.completedAt as Date) } : {}),
    createdAt: toIso(row.createdAt as Date),
    credentialSource: row.credentialSource,
    ...(row.credentialSource === 'user' && row.credentialConnection ? {
      credentialUpstream: effectiveUpstream(String(row.provider), row.credentialConnection.upstream, row.credentialConnection.baseUrl),
    } : {}),
    ...(row.durationMs === null || row.durationMs === undefined
      ? {}
      : { durationMs: Number(row.durationMs) }),
    ...(row.errorCode
      ? {
        error: {
          code: row.errorCode,
          message: (row.errorMessage ?? row.errorDebugMessage ?? 'Task execution failed.') as string,
          ...(row.errorMessageKey ? { messageKey: row.errorMessageKey } : {}),
          // The message names the service from these ({provider}); without them it reads "Provider".
          ...(row.errorParams ? { params: row.errorParams } : {}),
          ...(row.errorDebugMessage ? { debugMessage: row.errorDebugMessage } : {}),
        },
      }
      : {}),
    estimatedCost: Number(row.estimatedCost),
    ...(row.externalTaskId ? { externalTaskId: row.externalTaskId } : {}),
    id: row.id,
    kind: row.kind,
    mode: row.mode,
    model: row.model,
    outputCount: Number(row.outputCount),
    owner: {
      accountId: row.accountId,
      ...(row.accountName ? { accountName: row.accountName } : {}),
      ...(row.displayName ? { displayName: row.displayName } : {}),
      ...(row.email ? { email: row.email } : {}),
      ...(row.userId ? { userId: row.userId } : {}),
      ...(row.username ? { username: row.username } : {}),
    },
    ...(row.preview ? { preview: { kind: row.preview.kind, resourceId: row.preview.id } } : {}),
    prompt: row.prompt ?? '',
    provider: row.provider,
    retryCount: Number(row.retryCount),
    ...(row.startedAt ? { startedAt: toIso(row.startedAt as Date) } : {}),
    status: row.status,
    updatedAt: toIso(row.updatedAt as Date),
    usageAmount: Number(row.usageAmount),
    usageMetric: row.usageMetric,
  })

type FacetRow = {
  actualCost: string | null
  key: string | null
  label?: string | null
  taskCount: number | string
}

const facetsFromRows = (rows: FacetRow[]): AdminTaskFacetBucket[] =>
  rows
    .filter((row): row is FacetRow & { key: string } => Boolean(row.key))
    .map((row) => ({
      actualCost: Math.max(0, Number(row.actualCost ?? 0)),
      key: row.key,
      ...(row.label ? { label: row.label } : {}),
      taskCount: Number(row.taskCount),
    }))

/**
 * Platform-wide task reads for the administration console. Every query joins
 * the owning account and user because the console searches and groups on the
 * person, not only on the task — "every failed Seedance run this week, by
 * account" is one query here rather than a client-side stitch.
 */
export class DrizzleAdminTasksRepository implements AdminTasksRepository {
  constructor(private readonly db: MinaDbClient) {}

  async aggregateTasks(query: AdminTaskAggregateQuery): Promise<AdminTaskAggregate> {
    const where = buildTaskFilter(query)
    const facetSelection = {
      actualCost: sql<string>`coalesce(sum(${tasks.actualCost}), 0)`,
      taskCount: sql<number>`count(*)::int`,
    }

    const [totalsRow, byStatus, byKind, byProvider, byModel, byAccount] = await Promise.all([
      this.db
        .select({
          accountCount: sql<number>`count(distinct ${tasks.accountId})::int`,
          actualCost: sql<string>`coalesce(sum(${tasks.actualCost}), 0)`,
          averageDurationMs: sql<string | null>`avg(${durationMsSql})`,
          estimatedCost: sql<string>`coalesce(sum(${tasks.estimatedCost}), 0)`,
          failedCount: sql<number>`count(*) filter (where ${tasks.status} = 'failed')::int`,
          runningCount: sql<number>`count(*) filter (where ${tasks.status} in ('preparing', 'queued', 'running'))::int`,
          succeededCount: sql<number>`count(*) filter (where ${tasks.status} = 'succeeded')::int`,
          taskCount: sql<number>`count(*)::int`,
        })
        .from(tasks)
        .leftJoin(accounts, eq(accounts.id, tasks.accountId))
        .leftJoin(users, eq(users.id, accounts.ownerUserId))
        .where(where),
      this.facetQuery({ key: tasks.status, where, ...facetSelection }),
      this.facetQuery({ key: tasks.kind, where, ...facetSelection }),
      this.facetQuery({ key: tasks.provider, where, ...facetSelection }),
      this.facetQuery({ key: tasks.model, where, ...facetSelection }),
      this.db
        .select({
          ...facetSelection,
          key: tasks.accountId,
          label: sql<string | null>`coalesce(${users.email}, ${accounts.name})`,
        })
        .from(tasks)
        .leftJoin(accounts, eq(accounts.id, tasks.accountId))
        .leftJoin(users, eq(users.id, accounts.ownerUserId))
        .where(where)
        .groupBy(tasks.accountId, users.email, accounts.name)
        .orderBy(sql`count(*) desc`)
        .limit(FACET_LIMIT),
    ])

    return AdminTaskAggregateSchema.parse({
      byAccount: facetsFromRows(byAccount),
      byKind: facetsFromRows(byKind),
      byModel: facetsFromRows(byModel),
      byProvider: facetsFromRows(byProvider),
      byStatus: facetsFromRows(byStatus),
      totals: {
        accountCount: Number(totalsRow[0]?.accountCount ?? 0),
        actualCost: Math.max(0, Number(totalsRow[0]?.actualCost ?? 0)),
        ...(totalsRow[0]?.averageDurationMs === null || totalsRow[0]?.averageDurationMs === undefined
          ? {}
          : { averageDurationMs: Math.max(0, Number(totalsRow[0].averageDurationMs)) }),
        estimatedCost: Math.max(0, Number(totalsRow[0]?.estimatedCost ?? 0)),
        failedCount: Number(totalsRow[0]?.failedCount ?? 0),
        runningCount: Number(totalsRow[0]?.runningCount ?? 0),
        succeededCount: Number(totalsRow[0]?.succeededCount ?? 0),
        taskCount: Number(totalsRow[0]?.taskCount ?? 0),
      },
    })
  }

  async findTask(taskId: string): Promise<AdminTaskRecord | undefined> {
    const [row] = await this.db
      .select({
        accountName: accounts.name,
        displayName: users.displayName,
        email: users.email,
        task: tasks,
        userId: users.id,
        username: users.username,
      })
      .from(tasks)
      .leftJoin(accounts, eq(accounts.id, tasks.accountId))
      .leftJoin(users, eq(users.id, accounts.ownerUserId))
      .where(eq(tasks.id, taskId))
      .limit(1)

    if (!row) {
      return undefined
    }
    return {
      owner: {
        accountId: row.task.accountId,
        ...(row.accountName ? { accountName: row.accountName } : {}),
        ...(row.displayName ? { displayName: row.displayName } : {}),
        ...(row.email ? { email: row.email } : {}),
        ...(row.userId ? { userId: row.userId } : {}),
        ...(row.username ? { username: row.username } : {}),
      },
      task: taskFromRow(row.task),
    }
  }

  async listTaskResources(taskId: string): Promise<TaskResource[]> {
    const rows = await this.db
      .select()
      .from(taskResources)
      .where(eq(taskResources.taskId, taskId))
      .orderBy(asc(taskResources.direction), asc(taskResources.outputIndex), asc(taskResources.id))
    return rows.map(taskResourceFromRow)
  }

  /**
   * The ledger entries a task produced. `sourceId` is the task id for every
   * task-sourced transaction, so the hold, its capture and any refund all come
   * back together and the operator sees what the run actually cost.
   */
  async listTaskTransactions(taskId: string): Promise<BillingTransaction[]> {
    const rows = await this.db
      .select()
      .from(billingTransactions)
      .where(and(eq(billingTransactions.sourceType, 'task'), eq(billingTransactions.sourceId, taskId)))
      .orderBy(asc(billingTransactions.createdAt), asc(billingTransactions.id))

    return rows.map((row) =>
      BillingTransactionSchema.parse({
        accountId: row.accountId,
        amount: Number(row.amount),
        balanceAfter: Number(row.balanceAfter),
        ...(row.billingMetric ? { billingMetric: row.billingMetric } : {}),
        createdAt: toIso(row.createdAt),
        currency: row.currency,
        description: row.description,
        ...(row.externalProvider ? { externalProvider: row.externalProvider } : {}),
        ...(row.externalReference ? { externalReference: row.externalReference } : {}),
        ...(row.holdId ? { holdId: row.holdId } : {}),
        id: row.id,
        idempotencyKey: row.idempotencyKey,
        ...(row.metadata ? { metadata: row.metadata } : {}),
        ...(row.model ? { model: row.model } : {}),
        ...(row.provider ? { provider: row.provider } : {}),
        ...(row.sourceId ? { sourceId: row.sourceId } : {}),
        sourceType: row.sourceType,
        status: row.status,
        ...(row.taskKind ? { taskKind: row.taskKind } : {}),
        type: row.type,
      }),
    )
  }

  async listTasks(query: AdminTaskListQuery): Promise<AdminTaskListResult> {
    const where = buildTaskFilter(query)
    const [totalRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(tasks)
      .leftJoin(accounts, eq(accounts.id, tasks.accountId))
      .leftJoin(users, eq(users.id, accounts.ownerUserId))
      .where(where)

    const rows = await this.db
      .select(listSelection)
      .from(tasks)
      .leftJoin(accounts, eq(accounts.id, tasks.accountId))
      .leftJoin(users, eq(users.id, accounts.ownerUserId))
      .where(where)
      .orderBy(...listOrderBy(query.sort))
      .limit(query.limit)
      .offset(query.offset)

    return {
      items: rows.map((row) => listItemFromRow(row as ListRow)),
      totalCount: totalRow?.count ?? 0,
    }
  }

  private facetQuery(input: {
    actualCost: SQL<string>
    key: PgColumn
    taskCount: SQL<number>
    where: SQL | undefined
  }) {
    return this.db
      .select({ actualCost: input.actualCost, key: input.key, taskCount: input.taskCount })
      .from(tasks)
      .leftJoin(accounts, eq(accounts.id, tasks.accountId))
      .leftJoin(users, eq(users.id, accounts.ownerUserId))
      .where(input.where)
      .groupBy(input.key)
      .orderBy(sql`count(*) desc`)
      .limit(FACET_LIMIT)
  }
}

/**
 * One filter for both the page and its facet counts. Keeping them on the same
 * builder is what makes the aggregation honest: the numbers above the table
 * always describe the rows inside it.
 */
export const buildTaskFilter = (query: AdminTaskAggregateQuery): SQL | undefined => {
  const conditions: SQL[] = []

  if (query.search) {
    const pattern = `%${escapeLike(query.search)}%`
    conditions.push(sql`(
      ${tasks.id} ilike ${pattern} escape '\\'
      or ${tasks.externalTaskId} ilike ${pattern} escape '\\'
      or ${tasks.model} ilike ${pattern} escape '\\'
      or ${tasks.provider} ilike ${pattern} escape '\\'
      or ${tasks.config} ->> 'prompt' ilike ${pattern} escape '\\'
      or ${tasks.accountId} ilike ${pattern} escape '\\'
      or ${users.email} ilike ${pattern} escape '\\'
      or ${users.username} ilike ${pattern} escape '\\'
      or ${users.displayName} ilike ${pattern} escape '\\'
    )`)
  }
  if (query.accountId) {
    conditions.push(eq(tasks.accountId, query.accountId))
  }
  if (query.userId) {
    conditions.push(eq(accounts.ownerUserId, query.userId))
  }
  if (query.kind) {
    conditions.push(eq(tasks.kind, query.kind))
  }
  if (query.status) {
    conditions.push(eq(tasks.status, query.status))
  }
  if (query.mode) {
    conditions.push(eq(tasks.mode, query.mode))
  }
  if (query.credentialSource) {
    conditions.push(eq(tasks.credentialSource, query.credentialSource))
  }
  if (query.provider) {
    conditions.push(sql`${tasks.provider} ilike ${`%${escapeLike(query.provider)}%`} escape '\\'`)
  }
  if (query.model) {
    conditions.push(sql`${tasks.model} ilike ${`%${escapeLike(query.model)}%`} escape '\\'`)
  }
  if (query.createdFrom) {
    conditions.push(gte(tasks.createdAt, new Date(query.createdFrom)))
  }
  if (query.createdTo) {
    conditions.push(lte(tasks.createdAt, new Date(query.createdTo)))
  }
  if (query.costMin !== undefined) {
    conditions.push(sql`${effectiveCostSql} >= ${String(query.costMin)}`)
  }
  if (query.costMax !== undefined) {
    conditions.push(sql`${effectiveCostSql} <= ${String(query.costMax)}`)
  }

  return conditions.length > 0 ? and(...conditions) : undefined
}

const listOrderBy = (sort: AdminTaskListQuery['sort']): SQL[] => {
  switch (sort) {
    case 'created_asc':
      return [asc(tasks.createdAt), asc(tasks.id)]
    case 'cost_desc':
      return [sql`${effectiveCostSql} desc`, desc(tasks.id)]
    case 'cost_asc':
      return [sql`${effectiveCostSql} asc`, asc(tasks.id)]
    case 'duration_desc':
      return [sql`${durationMsSql} desc nulls last`, desc(tasks.id)]
    case 'updated_desc':
      return [desc(tasks.updatedAt), desc(tasks.id)]
    default:
      return [desc(tasks.createdAt), desc(tasks.id)]
  }
}
