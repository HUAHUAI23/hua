import { sql } from 'drizzle-orm'
import { knowledgePlatformCalls as calls } from '../../../db/knowledge-schema'

export const knowledgeUnsettledCost = sql`${calls.state} = 'pending' or (${calls.state} = 'unknown' and ${calls.costReconciledAt} is null)`
export const knowledgeChargedCost = sql`case when (${knowledgeUnsettledCost}) then greatest(${calls.reservedUsd},coalesce(${calls.costEstimate},0)) else coalesce(${calls.costEstimate},${calls.reservedUsd}) end`
export const knowledgeToday = sql`${calls.startedAt} >= date_trunc('day',clock_timestamp() at time zone 'UTC') at time zone 'UTC'`
export const knowledgeDailyBudgetWindow = sql`(${knowledgeToday}) or (${knowledgeUnsettledCost})`
export const lockKnowledgeBudget = sql`select pg_advisory_xact_lock(hashtext(current_schema()), hashtext('knowledge:platform-budget'))`
