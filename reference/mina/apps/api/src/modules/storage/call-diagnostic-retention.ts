import { sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { agentLlmCalls, scriptLlmCalls } from '../../db/schema'
import { retainedCallDiagnostics } from '../../lib/ai/diagnostic-retention'
import type { RuntimeRetentionPolicy } from '@mina/contracts/modules/storage'

type Window = { policy: RuntimeRetentionPolicy; newDataFrom: Date; now: number; limit: number }
type Category = 'successfulDiagnostics' | 'failedDiagnostics'

/** Runs inside the settings lease and the shared transaction/batch budget. */
export class CallDiagnosticRetention {
  constructor(private readonly db: Pick<MinaDbClient, 'execute'>) {}

  async collect(window: Window, remove: boolean, timeLeft: () => Promise<void> = async () => {}) {
    const counts = { successfulDiagnostics: 0, failedDiagnostics: 0 }
    for (const category of ['successfulDiagnostics', 'failedDiagnostics'] as const) {
      const rule = window.policy.rules[category]
      if (!rule.enabled || rule.days === 'forever') continue
      const cutoff = new Date(window.now - rule.days * 86_400_000).toISOString()
      for (const kind of ['script', 'agent'] as const) {
        const remaining = window.limit - counts.successfulDiagnostics - counts.failedDiagnostics
        if (remaining <= 0) break
        await timeLeft()
        const table = kind === 'script' ? scriptLlmCalls : agentLlmCalls
        const owner = kind === 'script'
          ? sql`exists (select 1 from script_step_runs step join script_stage_runs stage
              on stage.id = step.stage_run_id and stage.account_id = step.account_id
              where step.id = ${scriptLlmCalls.stepRunId} and step.account_id = ${table.accountId}
              and stage.script_id = ${scriptLlmCalls.scriptId}
              and step.status in ('succeeded','failed','superseded') and stage.status <> 'running'
              and stage.updated_at < ${cutoff}::timestamptz
              and coalesce(step.error_code,'') not in ('AI_BILLING_FAILED','AI_PROVIDER_REQUEST_FAILED','AI_REQUEST_OUTCOME_UNKNOWN'))
              and exists (select 1 from script_llm_call_results r where r.call_id = ${table.id})`
          : sql`exists (select 1 from chat_assistant_runs r where r.id = ${agentLlmCalls.runId}
              and r.account_id = ${table.accountId} and r.status in ('succeeded','failed','cancelled')
              and r.finished_at < ${cutoff}::timestamptz
              and coalesce(r.error_code,'') not in ('AI_BILLING_FAILED','AI_PROVIDER_REQUEST_FAILED','AI_REQUEST_OUTCOME_UNKNOWN'))
              and exists (select 1 from agent_llm_call_results r where r.call_id = ${table.id})`
        const eligible = sql`${table.diagnosticDetailsExpiredAt} is null and ${table.diagnostics} is not null
          and ${table.startedAt} >= ${window.newDataFrom.toISOString()}::timestamptz
          and ${table.startedAt} < ${cutoff}::timestamptz and ${table.finishedAt} < ${cutoff}::timestamptz
          and ${table.finishReason} is not null and ${table.finishReason} <> 'pending'
          and ${category === 'successfulDiagnostics'
            ? sql`${table.errorCode} is null and ${table.finishReason} = 'stop'`
            : sql`(${table.errorCode} is not null or ${table.finishReason} <> 'stop')`}
          and coalesce(${table.errorCode},'') not in ('AI_BILLING_FAILED','AI_PROVIDER_REQUEST_FAILED','AI_REQUEST_OUTCOME_UNKNOWN')
          and coalesce(${table.diagnostics}->>'requestOutcome','') <> 'unknown'
          and coalesce(${table.diagnostics}->>'usageKnown','') <> 'false'
          and ${owner}
          and not exists (select 1 from billing_holds h where h.account_id = ${table.accountId} and h.status = 'held')`
        const selection = sql`select ${table.id} from ${table} where ${eligible}
          order by ${table.startedAt}, ${table.id} limit ${remaining}`
        const rows = remove ? await this.db.execute(sql`with candidates as (${selection} for update skip locked)
          update ${table} set diagnostics = ${retainedCallDiagnostics(table.diagnostics)},
            diagnostic_details_expired_at = ${new Date(window.now).toISOString()}::timestamptz
          where ${table.id} in (select id from candidates) and ${eligible} returning ${table.id}`)
          : await this.db.execute(selection)
        counts[category as Category] += rows.length
      }
    }
    return counts
  }
}
