/**
 * Structure-only upgrade for agents and compositions (docs/design/agent-plaza/04). Repeatable:
 * every statement checks what exists first. Added columns use constant defaults or accept null,
 * so adding them rewrites nothing. Existing business values are preserved.
 * Generated from `schema.ts` so every constraint and index name matches it.
 */
import type { Sql } from 'postgres'
import { upgradeAgentExecution } from './upgrade-agent-execution'

const newTables = [
  `CREATE TABLE IF NOT EXISTS "agent_objectives" (
    "id" text PRIMARY KEY,
    "session_id" text NOT NULL,
    "account_id" text NOT NULL,
    "goal" text NOT NULL,
    "revision" integer DEFAULT 1 NOT NULL,
    "status" text DEFAULT 'active' NOT NULL,
    "stop_reason" text,
    "stop_detail" jsonb,
    "no_progress_count" integer DEFAULT 0 NOT NULL,
    "last_progress_at" timestamp with time zone,
    "last_heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
    "next_wake_at" timestamp with time zone,
    "control_revision" integer DEFAULT 1 NOT NULL,
    "budget_credits" numeric(16,6),
    "spent_credits" numeric(16,6) DEFAULT '0' NOT NULL,
    "reserved_credits" numeric(16,6) DEFAULT '0' NOT NULL,
    "metrics" jsonb DEFAULT '{}' NOT NULL,
    "completed_at" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS "agent_objective_model_calls" (
    "call_id" text PRIMARY KEY,
    "run_id" text NOT NULL,
    "session_id" text NOT NULL,
    "objective_id" text,
    "objective_revision" integer NOT NULL,
    "control_revision" integer NOT NULL,
    "provider" text NOT NULL,
    "model" text NOT NULL,
    "priced" boolean DEFAULT true NOT NULL,
    "status" text DEFAULT 'held' NOT NULL,
    "estimated_credits" numeric(16,6) NOT NULL,
    "input_unit_price" numeric(24,12) NOT NULL,
    "output_unit_price" numeric(24,12) NOT NULL,
    "estimated_input_tokens" integer NOT NULL,
    "estimated_output_tokens" integer NOT NULL,
    "actual_input_tokens" integer,
    "actual_output_tokens" integer,
    "actual_credits" numeric(16,6),
    "lease_until" timestamp with time zone NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "settled_at" timestamp with time zone,
    CONSTRAINT "agent_objective_model_calls_amount_check" CHECK ("estimated_credits" >= 0 and "input_unit_price" >= 0 and "output_unit_price" >= 0 and "estimated_input_tokens" >= 0 and "estimated_output_tokens" >= 0 and "objective_revision" > 0 and "control_revision" > 0 and ("actual_input_tokens" is null or "actual_input_tokens" >= 0) and ("actual_output_tokens" is null or "actual_output_tokens" >= 0) and ("actual_credits" is null or "actual_credits" >= 0)),
    CONSTRAINT "agent_objective_model_calls_state_check" CHECK ("status" in ('held', 'settled', 'released', 'unknown'))
  );`,
  `CREATE TABLE IF NOT EXISTS "agent_objective_steps" (
    "id" text PRIMARY KEY,
    "objective_id" text NOT NULL,
    "step_key" text NOT NULL,
    "title" text NOT NULL,
    "status" text DEFAULT 'pending' NOT NULL,
    "artifact_refs" jsonb DEFAULT '[]' NOT NULL,
    "revision" integer DEFAULT 1 NOT NULL,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "updated_at" timestamp with time zone DEFAULT now() NOT NULL
  );`,
  `CREATE TABLE IF NOT EXISTS "agent_tool_calls" (
    "id" text PRIMARY KEY,
    "session_id" text NOT NULL,
    "objective_id" text,
    "objective_revision" integer DEFAULT 1 NOT NULL,
    "call_id" text NOT NULL,
    "name" text NOT NULL,
    "args" jsonb DEFAULT '{}' NOT NULL,
    "args_hash" text NOT NULL,
    "idempotency_key" text NOT NULL,
    "estimate_credits" numeric(16,6) DEFAULT '0' NOT NULL,
    "status" text DEFAULT 'intent' NOT NULL,
    "intent_at" timestamp with time zone DEFAULT now() NOT NULL,
    "started_at" timestamp with time zone,
    "finished_at" timestamp with time zone,
    "lease_until" timestamp with time zone,
    "leased_by" text,
    "receipt" jsonb,
    "result" jsonb,
    "error_code" text,
    "error_message" text
  );`,
  `CREATE TABLE IF NOT EXISTS "agent_outbox" (
    "id" text PRIMARY KEY,
    "session_id" text NOT NULL,
    "objective_id" text,
    "event_key" text NOT NULL,
    "kind" text NOT NULL,
    "payload" jsonb DEFAULT '{}' NOT NULL,
    "status" text DEFAULT 'pending' NOT NULL,
    "available_at" timestamp with time zone DEFAULT now() NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "claimed_by" text,
    "lease_until" timestamp with time zone,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "sent_at" timestamp with time zone
  );`,
  `CREATE TABLE IF NOT EXISTS "agent_job_targets" (
	"kind" text,
	"ref_id" text,
	"job_id" text NOT NULL,
	"session_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "agent_job_targets_pkey" PRIMARY KEY("kind","ref_id")
);`,
  `CREATE TABLE IF NOT EXISTS "agent_session_gates" (
	"id" text PRIMARY KEY,
	"session_id" text NOT NULL,
	"account_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"pack" text,
	"tool" text,
	"call_id" text,
	"objective_id" text,
	"objective_revision" integer,
	"control_revision" integer,
	"args" jsonb,
	"estimate_credits" numeric(16,6),
	"payload" jsonb NOT NULL,
	"resolution" jsonb,
	"resolved_by_user_id" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE IF NOT EXISTS "agent_session_items" (
	"session_id" text,
	"seq" integer,
	"account_id" text NOT NULL,
	"kind" text NOT NULL,
	"run_id" text,
	"ref_id" text,
	"payload" jsonb NOT NULL,
	"token_estimate" integer DEFAULT 0 NOT NULL,
	"folded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_session_items_pkey" PRIMARY KEY("session_id","seq")
);`,
  `CREATE TABLE IF NOT EXISTS "agent_session_jobs" (
	"id" text PRIMARY KEY,
	"session_id" text NOT NULL,
	"account_id" text NOT NULL,
	"call_id" text NOT NULL,
	"pack" text NOT NULL,
	"tool" text NOT NULL,
	"args" jsonb DEFAULT '{}' NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'running' NOT NULL,
	"total_targets" integer DEFAULT 0 NOT NULL,
	"settled_targets" integer DEFAULT 0 NOT NULL,
	"failed_targets" integer DEFAULT 0 NOT NULL,
	"estimate_credits" numeric(16,6) DEFAULT '0' NOT NULL,
	"result" jsonb,
	"deadline_at" timestamp with time zone,
	"check_at" timestamp with time zone,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone
);`,
  `CREATE TABLE IF NOT EXISTS "agent_sessions" (
	"id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"user_id" text NOT NULL,
	"thread_id" text NOT NULL,
	"agent_key" text NOT NULL,
	"agent_version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'idle' NOT NULL,
	"work_mode" text DEFAULT 'conversation' NOT NULL,
	"work_status" text DEFAULT 'idle' NOT NULL,
	"work_goal" text,
	"work_stop_reason" text,
	"no_progress_count" integer DEFAULT 0 NOT NULL,
	"last_progress_at" timestamp with time zone,
	"paused" boolean DEFAULT false NOT NULL,
	"autonomy" text DEFAULT 'checkpoint' NOT NULL,
	"granted" jsonb DEFAULT '[]' NOT NULL,
	"budget_credits" numeric(16,6),
	"spent_credits" numeric(16,6) DEFAULT '0' NOT NULL,
	"reserved_credits" numeric(16,6) DEFAULT '0' NOT NULL,
	"model" text,
	"locale" text,
	"workspaces" jsonb DEFAULT '{}' NOT NULL,
	"brief" jsonb DEFAULT '{"items":[],"assumptions":[]}' NOT NULL,
	"plan" jsonb DEFAULT '[]' NOT NULL,
	"focus" jsonb,
	"summary" text,
	"summary_through_seq" integer DEFAULT 0 NOT NULL,
	"next_seq" integer DEFAULT 1 NOT NULL,
	"turn_steps" integer DEFAULT 0 NOT NULL,
	"active_run" jsonb,
	"last_run_failed" boolean DEFAULT false NOT NULL,
	"wake_pending" boolean DEFAULT false NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"check_at" timestamp with time zone,
	"parent_session_id" text,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);`,
  `CREATE TABLE IF NOT EXISTS "media_compositions" (
	"id" text PRIMARY KEY,
	"account_id" text NOT NULL,
	"created_by_user_id" text,
	"owner_ref" text NOT NULL,
	"workflow_id" text,
	"client_request_id" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"timeline" jsonb NOT NULL,
	"method" text,
	"output_media_object_id" text,
	"duration_ms" integer,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"error_code" text,
	"error_debug_message" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);`,
]

const newIndexes = [
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_objectives_session_open_uidx" ON "agent_objectives" ("session_id") WHERE "status" in ('active', 'waiting', 'reconciling', 'paused', 'blocked', 'stalled')`,
  `CREATE INDEX IF NOT EXISTS "agent_objectives_wake_idx" ON "agent_objectives" ("status","next_wake_at") WHERE "next_wake_at" is not null`,
  `CREATE INDEX IF NOT EXISTS "agent_objectives_account_recent_idx" ON "agent_objectives" ("account_id","updated_at")`,
  `CREATE INDEX IF NOT EXISTS "agent_objective_model_calls_objective_status_idx" ON "agent_objective_model_calls" ("objective_id","status","created_at")`,
  `CREATE INDEX IF NOT EXISTS "agent_objective_model_calls_session_unsettled_idx" ON "agent_objective_model_calls" ("session_id") WHERE "status" in ('held', 'unknown')`,
  `CREATE INDEX IF NOT EXISTS "agent_objective_model_calls_lease_idx" ON "agent_objective_model_calls" ("status","lease_until") WHERE "status" = 'held'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_objective_steps_key_uidx" ON "agent_objective_steps" ("objective_id","step_key")`,
  `CREATE INDEX IF NOT EXISTS "agent_objective_steps_objective_idx" ON "agent_objective_steps" ("objective_id","updated_at")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_tool_calls_session_call_uidx" ON "agent_tool_calls" ("session_id","call_id")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_tool_calls_idempotency_uidx" ON "agent_tool_calls" ("idempotency_key")`,
  `CREATE INDEX IF NOT EXISTS "agent_tool_calls_objective_status_idx" ON "agent_tool_calls" ("objective_id","status","intent_at")`,
  `CREATE INDEX IF NOT EXISTS "agent_tool_calls_lease_idx" ON "agent_tool_calls" ("status","lease_until") WHERE "status" in ('intent', 'running')`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_outbox_event_uidx" ON "agent_outbox" ("event_key")`,
  `CREATE INDEX IF NOT EXISTS "agent_outbox_claim_idx" ON "agent_outbox" ("status","available_at","created_at")`,
  `CREATE INDEX IF NOT EXISTS "agent_job_targets_job_idx" ON "agent_job_targets" ("job_id")`,
  `CREATE INDEX IF NOT EXISTS "agent_session_gates_session_idx" ON "agent_session_gates" ("session_id","created_at")`,
  `CREATE INDEX IF NOT EXISTS "agent_session_gates_open_idx" ON "agent_session_gates" ("session_id") WHERE "status" = 'open'`,
  `CREATE INDEX IF NOT EXISTS "agent_session_gates_objective_idx" ON "agent_session_gates" ("objective_id","objective_revision")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_session_items_ref_uidx" ON "agent_session_items" ("session_id","kind","ref_id") WHERE "ref_id" is not null`,
  `CREATE INDEX IF NOT EXISTS "agent_session_items_retention_idx" ON "agent_session_items" ("created_at") WHERE "folded" = true`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_session_jobs_call_uidx" ON "agent_session_jobs" ("session_id","call_id")`,
  `CREATE INDEX IF NOT EXISTS "agent_session_jobs_session_status_idx" ON "agent_session_jobs" ("session_id","status")`,
  `CREATE INDEX IF NOT EXISTS "agent_session_jobs_check_idx" ON "agent_session_jobs" ("check_at") WHERE "status" = 'running'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_sessions_thread_uidx" ON "agent_sessions" ("thread_id")`,
  `CREATE INDEX IF NOT EXISTS "agent_sessions_account_activity_idx" ON "agent_sessions" ("account_id","deleted_at","last_activity_at","id")`,
  `CREATE INDEX IF NOT EXISTS "agent_sessions_active_objective_idx" ON "agent_sessions" ("active_objective_id") WHERE "active_objective_id" is not null`,
  `CREATE INDEX IF NOT EXISTS "agent_sessions_objective_recovery_idx" ON "agent_sessions" ("last_activity_at","id") WHERE "work_mode" = 'task' and "work_status" in ('working', 'waiting_jobs', 'waiting_user') and "paused" = false and "active_run" is null and "pending_user_turn" is null and "wake_pending" = false and "deleted_at" is null`,
  `CREATE INDEX IF NOT EXISTS "agent_sessions_check_idx" ON "agent_sessions" ("check_at") WHERE "check_at" is not null and "deleted_at" is null`,
  `CREATE INDEX IF NOT EXISTS "agent_sessions_parent_idx" ON "agent_sessions" ("parent_session_id") WHERE "parent_session_id" is not null`,
  `CREATE INDEX IF NOT EXISTS "agent_sessions_deleted_idx" ON "agent_sessions" ("deleted_at") WHERE "deleted_at" is not null`,
  `CREATE INDEX IF NOT EXISTS "media_compositions_owner_idx" ON "media_compositions" ("account_id","owner_ref","created_at")`,
  `CREATE INDEX IF NOT EXISTS "media_compositions_queue_idx" ON "media_compositions" ("status","created_at") WHERE "status" in ('queued', 'running')`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "media_compositions_request_uidx" ON "media_compositions" ("account_id","client_request_id") WHERE "client_request_id" is not null`,
]

/** Foreign keys of the new tables; each is added only when missing. */
const foreignKeys = [
  `ALTER TABLE "agent_objectives" ADD CONSTRAINT "agent_objectives_session_id_agent_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE`,
  `ALTER TABLE "agent_objectives" ADD CONSTRAINT "agent_objectives_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "agent_objective_model_calls" ADD CONSTRAINT "agent_objective_model_calls_session_id_agent_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE`,
  `ALTER TABLE "agent_objective_model_calls" ADD CONSTRAINT "agent_objective_model_calls_objective_id_agent_objectives_id_fkey" FOREIGN KEY ("objective_id") REFERENCES "agent_objectives"("id") ON DELETE SET NULL`,
  `ALTER TABLE "agent_objective_steps" ADD CONSTRAINT "agent_objective_steps_objective_id_agent_objectives_id_fkey" FOREIGN KEY ("objective_id") REFERENCES "agent_objectives"("id") ON DELETE CASCADE`,
  `ALTER TABLE "agent_tool_calls" ADD CONSTRAINT "agent_tool_calls_session_id_agent_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE`,
  `ALTER TABLE "agent_tool_calls" ADD CONSTRAINT "agent_tool_calls_objective_id_agent_objectives_id_fkey" FOREIGN KEY ("objective_id") REFERENCES "agent_objectives"("id") ON DELETE SET NULL`,
  `ALTER TABLE "agent_outbox" ADD CONSTRAINT "agent_outbox_session_id_agent_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE`,
  `ALTER TABLE "agent_outbox" ADD CONSTRAINT "agent_outbox_objective_id_agent_objectives_id_fkey" FOREIGN KEY ("objective_id") REFERENCES "agent_objectives"("id") ON DELETE SET NULL`,
  `ALTER TABLE "agent_job_targets" ADD CONSTRAINT "agent_job_targets_job_id_agent_session_jobs_id_fkey" FOREIGN KEY ("job_id") REFERENCES "agent_session_jobs"("id") ON DELETE CASCADE`,
  `ALTER TABLE "agent_session_gates" ADD CONSTRAINT "agent_session_gates_session_id_agent_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE`,
  `ALTER TABLE "agent_session_gates" ADD CONSTRAINT "agent_session_gates_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "agent_session_gates" ADD CONSTRAINT "agent_session_gates_resolved_by_user_id_users_id_fkey" FOREIGN KEY ("resolved_by_user_id") REFERENCES "users"("id")`,
  `ALTER TABLE "agent_session_gates" ADD CONSTRAINT "agent_session_gates_objective_id_agent_objectives_id_fkey" FOREIGN KEY ("objective_id") REFERENCES "agent_objectives"("id") ON DELETE SET NULL`,
  `ALTER TABLE "agent_session_items" ADD CONSTRAINT "agent_session_items_session_id_agent_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE`,
  `ALTER TABLE "agent_session_items" ADD CONSTRAINT "agent_session_items_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "agent_session_jobs" ADD CONSTRAINT "agent_session_jobs_session_id_agent_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE`,
  `ALTER TABLE "agent_session_jobs" ADD CONSTRAINT "agent_session_jobs_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id")`,
  `ALTER TABLE "agent_sessions" ADD CONSTRAINT "agent_sessions_thread_id_chat_threads_id_fkey" FOREIGN KEY ("thread_id") REFERENCES "chat_threads"("id") ON DELETE CASCADE`,
  `ALTER TABLE "media_compositions" ADD CONSTRAINT "media_compositions_account_id_accounts_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id")`,
  `ALTER TABLE "media_compositions" ADD CONSTRAINT "media_compositions_created_by_user_id_users_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")`,
]

const constraintName = (statement: string): string => /ADD CONSTRAINT "([^"]+)"/.exec(statement)![1]!

export const upgradeAgentPlaza = async (client: Sql): Promise<void> => {
  for (const statement of newTables) await client.unsafe(statement)
  // A constant default: PostgreSQL records it in the catalogue and rewrites no row.
  await client.unsafe('ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "listed" boolean DEFAULT true NOT NULL')
  // Work supervision is opt-in per session. Existing sessions remain ordinary conversations
  // until the caller explicitly starts them in task mode.
  await client.unsafe('ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "work_mode" text DEFAULT \'conversation\' NOT NULL')
  await client.unsafe('ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "work_status" text DEFAULT \'idle\' NOT NULL')
  await client.unsafe('ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "work_goal" text')
  await client.unsafe('ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "work_stop_reason" text')
  await client.unsafe('ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "no_progress_count" integer DEFAULT 0 NOT NULL')
  await client.unsafe('ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "last_progress_at" timestamp with time zone')
  await client.unsafe('ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "last_heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL')
  await client.unsafe('ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "active_objective_id" text')
  await client.unsafe('ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "pending_user_turn" jsonb')
  await client.unsafe('ALTER TABLE "agent_sessions" ADD COLUMN IF NOT EXISTS "settings" jsonb DEFAULT \'{}\' NOT NULL')
  await client.unsafe('ALTER TABLE "agent_objectives" ADD COLUMN IF NOT EXISTS "last_heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL')
  await client.unsafe('ALTER TABLE "agent_objectives" ADD COLUMN IF NOT EXISTS "metrics" jsonb DEFAULT \'{}\' NOT NULL')
  await client.unsafe('ALTER TABLE "agent_tool_calls" ADD COLUMN IF NOT EXISTS "estimate_credits" numeric(16,6) DEFAULT \'0\' NOT NULL')
  await client.unsafe('ALTER TABLE "agent_objective_model_calls" ADD COLUMN IF NOT EXISTS "priced" boolean DEFAULT true NOT NULL')
  // Native tool calls are opt-in evidence. Existing routes remain on the compatibility envelope
  // until a bounded probe records a positive result. Older isolated schemas may not have the
  // routing table yet, so this upgrade stays independent of that optional subsystem.
  const [capabilityTable] = await client`SELECT to_regclass('ai_model_capabilities') IS NOT NULL AS present`
  if (capabilityTable?.present) await client.unsafe('ALTER TABLE "ai_model_capabilities" ADD COLUMN IF NOT EXISTS "tool_calling" boolean')
  await client.unsafe('ALTER TABLE "agent_session_gates" ADD COLUMN IF NOT EXISTS "objective_id" text')
  await client.unsafe('ALTER TABLE "agent_session_gates" ADD COLUMN IF NOT EXISTS "objective_revision" integer')
  await client.unsafe('ALTER TABLE "agent_session_gates" ADD COLUMN IF NOT EXISTS "control_revision" integer')
  // Unknown provider results are still open objectives. Rebuild the partial unique index so an
  // interrupted call cannot be hidden by a second objective for the same session.
  const [openIndex] = await client`SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = 'agent_objectives_session_open_uidx'`
  if (openIndex && !String(openIndex.indexdef).includes('reconciling')) await client.begin(async tx => {
    await tx.unsafe('DROP INDEX "agent_objectives_session_open_uidx"')
    await tx.unsafe(`CREATE UNIQUE INDEX "agent_objectives_session_open_uidx" ON "agent_objectives" ("session_id") WHERE "status" in ('active', 'waiting', 'reconciling', 'paused', 'blocked', 'stalled')`)
  })
  const [workflowRuns] = await client`SELECT to_regclass('workflow_runs') IS NOT NULL AS present`
  if (workflowRuns?.present) {
    await client.unsafe('ALTER TABLE "workflow_runs" ADD COLUMN IF NOT EXISTS "idempotency_key" text')
    await client.unsafe('CREATE UNIQUE INDEX IF NOT EXISTS "workflow_runs_account_idempotency_uidx" ON "workflow_runs" ("account_id", "idempotency_key")')
  }
  for (const statement of newIndexes) await client.unsafe(statement)
  for (const statement of foreignKeys) {
    const [existing] = await client`select 1 from pg_constraint where conname = ${constraintName(statement)} and connamespace = current_schema()::regnamespace`
    if (!existing) await client.unsafe(statement)
  }
  await upgradeAgentExecution(client)
}
