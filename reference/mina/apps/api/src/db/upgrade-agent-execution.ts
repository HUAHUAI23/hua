import type { Sql } from 'postgres'

/** Additive schema. No legacy approval is translated into a plan using today's canvas. */
const structure = [
  `CREATE TABLE IF NOT EXISTS editroom_materials (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id text NOT NULL CONSTRAINT editroom_materials_session_id_agent_sessions_id_fkey REFERENCES agent_sessions(id) ON DELETE CASCADE,
    media text NOT NULL, task text NOT NULL DEFAULT '', node text NOT NULL DEFAULT '',
    output integer NOT NULL DEFAULT -1, name text)`,
  'CREATE UNIQUE INDEX IF NOT EXISTS editroom_materials_origin_uidx ON editroom_materials(session_id,media,task,node,output)',
  'CREATE INDEX IF NOT EXISTS editroom_materials_version_idx ON editroom_materials(session_id,node,id)',
  'CREATE INDEX IF NOT EXISTS editroom_materials_page_idx ON editroom_materials(session_id,id)',
  'ALTER TABLE agent_sessions ADD COLUMN IF NOT EXISTS permission_revision integer NOT NULL DEFAULT 1',
  `ALTER TABLE agent_tool_calls
    ADD COLUMN IF NOT EXISTS plan_id text,
    ADD COLUMN IF NOT EXISTS actor text,
    ADD COLUMN IF NOT EXISTS tool_version integer,
    ADD COLUMN IF NOT EXISTS permission_revision integer,
    ADD COLUMN IF NOT EXISTS control_revision integer,
    ADD COLUMN IF NOT EXISTS decision jsonb,
    ADD COLUMN IF NOT EXISTS reserved_at timestamp with time zone`,
  `ALTER TABLE agent_session_gates
    ADD COLUMN IF NOT EXISTS plan_id text,
    ADD COLUMN IF NOT EXISTS permission_revision integer,
    ADD COLUMN IF NOT EXISTS tool_version integer`,
  'CREATE UNIQUE INDEX IF NOT EXISTS agent_tool_calls_plan_uidx ON agent_tool_calls (plan_id) WHERE plan_id IS NOT NULL',
  'CREATE UNIQUE INDEX IF NOT EXISTS agent_session_gates_plan_uidx ON agent_session_gates (plan_id) WHERE plan_id IS NOT NULL',
  `CREATE TABLE IF NOT EXISTS "agent_execution_plans" (
    "id" text PRIMARY KEY,
    "session_id" text NOT NULL,
    "account_id" text NOT NULL,
    "actor" text NOT NULL,
    "request_key" text NOT NULL,
    "tool" text NOT NULL,
    "tool_version" integer NOT NULL,
    "input_hash" text NOT NULL,
    "plan_hash" text NOT NULL,
    "scope" jsonb NOT NULL,
    "body" jsonb NOT NULL,
    "quote" jsonb NOT NULL,
    "confirmation_required" boolean NOT NULL,
    "status" text DEFAULT 'proposed' NOT NULL,
    "call_id" text,
    "decision" jsonb,
    "reason" text,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "sealed_at" timestamp with time zone,
    "closed_at" timestamp with time zone,
    "next_check_at" timestamp with time zone,
    "lease_until" timestamp with time zone,
    "lease_token" text
)`,
  `CREATE TABLE IF NOT EXISTS "agent_execution_targets" (
    "plan_id" text,
    "target_key" text,
    "ordinal" integer NOT NULL,
    "admission_key" text NOT NULL,
    "status" text DEFAULT 'pending' NOT NULL,
    "kind" text,
    "ref_id" text,
    "settlement" text,
    "reason" text,
    "reserved" numeric(16,6) DEFAULT '0' NOT NULL,
    "spent" numeric(16,6),
    "receipt" jsonb,
    "cancellation_requested" boolean DEFAULT false NOT NULL,
    "admitted_at" timestamp with time zone,
    "settled_at" timestamp with time zone,
    CONSTRAINT "agent_execution_targets_pk" PRIMARY KEY("plan_id","target_key")
)`,
  `ALTER TABLE "agent_execution_targets" ADD COLUMN IF NOT EXISTS "cancel_after" timestamp with time zone,
    ADD COLUMN IF NOT EXISTS "cancel_attempt" integer DEFAULT 0 NOT NULL,
    ADD COLUMN IF NOT EXISTS "cancel_sent_at" timestamp with time zone`,
  `CREATE INDEX IF NOT EXISTS "agent_execution_targets_cancel_idx" ON "agent_execution_targets" ("cancel_after") WHERE "cancellation_requested" AND "spent" is null`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_execution_plans_request_uidx" ON "agent_execution_plans" ("session_id","actor","request_key")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_execution_plans_call_uidx" ON "agent_execution_plans" ("session_id","call_id")`,
  `CREATE INDEX IF NOT EXISTS "agent_execution_plans_session_idx" ON "agent_execution_plans" ("session_id","created_at")`,
  `CREATE INDEX IF NOT EXISTS "agent_execution_plans_expiry_idx" ON "agent_execution_plans" ("status","expires_at")`,
  `CREATE INDEX IF NOT EXISTS agent_execution_plans_compact_idx ON agent_execution_plans(closed_at)
    WHERE closed_at is not null and sealed_at is not null and status='committed' and decision is not null and not (body ? 'compacted')`,
  `CREATE INDEX IF NOT EXISTS "agent_execution_plans_prune_idx" ON "agent_execution_plans" ("closed_at")
    WHERE "closed_at" is not null and "decision" is null and "body" ? 'args'`,
  `CREATE INDEX IF NOT EXISTS "agent_execution_plans_due_idx" ON "agent_execution_plans" ("next_check_at","lease_until") WHERE "closed_at" is null`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_execution_targets_admission_uidx" ON "agent_execution_targets" ("admission_key")`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "agent_execution_targets_ordinal_uidx" ON "agent_execution_targets" ("plan_id","ordinal")`,
  `CREATE INDEX IF NOT EXISTS "agent_execution_targets_status_idx" ON "agent_execution_targets" ("plan_id","status","settlement")`,
  `CREATE INDEX IF NOT EXISTS "agent_execution_targets_ref_idx" ON "agent_execution_targets" ("kind","ref_id")`,
]

const keys = [
  `ALTER TABLE "agent_execution_plans" ADD CONSTRAINT "agent_execution_plans_session_id_agent_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id") ON DELETE CASCADE`,
  `ALTER TABLE "agent_execution_targets" ADD CONSTRAINT "agent_execution_targets_plan_id_agent_execution_plans_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "agent_execution_plans"("id") ON DELETE CASCADE`,
]

export const upgradeAgentExecution = async (client: Sql): Promise<void> => {
  for (const statement of structure) await client.unsafe(statement)
  for (const statement of keys) {
    const name = statement.match(/CONSTRAINT "([^"]+)"/)![1]!
    const [existing] = await client`SELECT 1 FROM pg_constraint WHERE connamespace = current_schema()::regnamespace AND conname = ${name}`
    if (!existing) await client.unsafe(statement)
  }
  await client.unsafe('ALTER TABLE IF EXISTS chat_assistant_runs ADD COLUMN IF NOT EXISTS budget_delegation jsonb')
  await client.unsafe(`ALTER TABLE IF EXISTS agent_objective_model_calls
    ADD COLUMN IF NOT EXISTS request_thread_id text, ADD COLUMN IF NOT EXISTS platform_billed boolean,
    ADD COLUMN IF NOT EXISTS parent_call_id text, ADD COLUMN IF NOT EXISTS run_attempt integer,
    ADD COLUMN IF NOT EXISTS logical_step_id text, ADD COLUMN IF NOT EXISTS call_attempt integer`)
  const [room] = await client`SELECT to_regclass('agent_session_jobs') IS NOT NULL AS jobs,
    to_regclass('agent_session_items') IS NOT NULL AS items, to_regclass('media_objects') IS NOT NULL AS media`
  if (room?.jobs) await client.begin(async tx => {
    await tx`ALTER TABLE agent_session_jobs ADD COLUMN IF NOT EXISTS room_sync_at timestamptz`
    await tx`CREATE INDEX IF NOT EXISTS agent_session_jobs_room_idx ON agent_session_jobs(room_sync_at,id)
      WHERE room_sync_at IS NOT NULL`
    if (!room.items) return
    await tx`UPDATE agent_session_jobs j SET room_sync_at=now()
      WHERE tool IN ('generate_shot_videos','render_final_cut') AND status <> 'running' AND room_sync_at IS NULL
        AND EXISTS (SELECT 1 FROM agent_sessions e WHERE e.agent_key='editroom' AND e.deleted_at IS NULL
          AND j.account_id=e.account_id AND j.settled_at>=e.created_at
          AND j.session_id=CASE WHEN j.tool='render_final_cut' THEN e.id ELSE e.parent_session_id END
          AND NOT EXISTS (SELECT 1 FROM agent_session_items i WHERE i.session_id=e.id AND i.kind='notice'
            AND i.ref_id='room:receipt:'||j.id))`
    if (!room.media) return
    // Restore takes even if the original workflow links have already expired.
    await tx`INSERT INTO editroom_materials(session_id,media,task,node,output,name)
      SELECT i.session_id, a->>'media', coalesce(a->>'task',''), coalesce(a->>'node',''),
        coalesce((a->>'output')::int,-1), a->>'name'
      FROM agent_session_items i JOIN agent_sessions e ON e.id=i.session_id
      CROSS JOIN LATERAL (
        SELECT i.payload->'archived' AS a
        UNION ALL SELECT jsonb_build_object('media',i.payload->'event'->>'mediaObjectId','name',i.payload->'event'->>'name')
          WHERE i.payload->'event'->>'action'='add'
        UNION ALL SELECT jsonb_build_object('media',s->>'mediaObjectId','name',s->>'name')
          FROM jsonb_array_elements(i.payload->'sources') s
          JOIN media_objects m ON m.id=s->>'mediaObjectId' AND m.account_id=e.account_id AND m.kind IN ('image','audio','video')
      ) items WHERE i.kind='notice' AND e.agent_key='editroom' AND a->>'media' IS NOT NULL
      ORDER BY i.seq ON CONFLICT DO NOTHING`
  })
  const [taskTable] = await client`SELECT to_regclass('tasks') IS NOT NULL AS present`
  if (taskTable?.present) await client.unsafe('ALTER TABLE tasks ADD COLUMN IF NOT EXISTS execution_authorization jsonb, ADD COLUMN IF NOT EXISTS quota_refunded_at timestamp with time zone')
  const [runs] = await client`SELECT to_regclass('workflow_runs') IS NOT NULL AS present`
  if (runs?.present) await client.unsafe('ALTER TABLE workflow_runs ADD COLUMN IF NOT EXISTS execution_constraints jsonb')
  // Rerunnable during the compatibility rollout. Never touch a decided gate, work
  // already in flight, a different kind of decision or an approval backed by a plan.
  await client`UPDATE agent_session_gates
    SET status='superseded', resolved_at=now(), resolution=jsonb_build_object('requote',true)
    WHERE status='open' AND kind='approval' AND plan_id IS NULL
      AND tool IN ('generate_shot_videos','generate_asset_images','render_final_cut','edit_asset_image')`
}
