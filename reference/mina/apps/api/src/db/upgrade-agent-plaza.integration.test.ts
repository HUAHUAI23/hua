import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'

import { createSchemaTables } from '../test/db/create-schema-tables'
import { normalizePostgresUrl } from './database-url'
import { upgradeAgentExecution } from './upgrade-agent-execution'
import { upgradeAgentPlaza } from './upgrade-agent-plaza'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const id = crypto.randomUUID().replaceAll('-', '')
const base = ['accounts', 'users', 'chat_threads', 'projects']
const added = ['agent_sessions', 'agent_session_items', 'agent_session_jobs', 'agent_job_targets', 'agent_session_gates', 'media_compositions', 'agent_objectives', 'agent_objective_model_calls', 'agent_objective_steps', 'agent_tool_calls', 'agent_outbox']

/** What a schema looks like, independent of the order it was built in. */
const shape = async (sql: postgres.Sql) => ({
  columns: (await sql`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = current_schema() ORDER BY table_name, column_name`).map(row => Object.values(row).join('|')),
  indexes: (await sql`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() ORDER BY indexname`)
    .map(row => `${row.indexname}|${String(row.indexdef).replaceAll(/"?[a-z_0-9]*agent_plaza_upgrade_[a-z0-9_]+"?\./g, '')}`),
  constraints: (await sql`SELECT conname FROM pg_constraint WHERE connamespace = current_schema()::regnamespace ORDER BY conname`).map(row => row.conname as string),
})

describe.skipIf(!url)('agent sessions and compositions structure upgrade', () => {
  let admin: postgres.Sql, upgraded: postgres.Sql, fresh: postgres.Sql
  const open = async (name: string) => {
    await admin.unsafe(`CREATE SCHEMA "${name}"`)
    const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', name)
    return postgres(scoped.toString(), { max: 1, onnotice: () => {} })
  }
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, onnotice: () => {} })
    upgraded = await open(`agent_plaza_upgrade_old_${id}`)
    fresh = await open(`agent_plaza_upgrade_new_${id}`)
    await createSchemaTables(fresh, [...base, ...added])
    // The shape before agents: the tables they reference, without the one column they add.
    await createSchemaTables(upgraded, base)
    await upgraded.unsafe('ALTER TABLE projects DROP COLUMN "listed"')
    await upgraded`INSERT INTO accounts (id, name, type) VALUES ('acct', 'Account', 'personal')`.catch(() => undefined)
  })
  afterAll(async () => {
    await upgraded?.end({ timeout: 1 }); await fresh?.end({ timeout: 1 })
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "agent_plaza_upgrade_old_${id}" CASCADE`)
      await admin.unsafe(`DROP SCHEMA IF EXISTS "agent_plaza_upgrade_new_${id}" CASCADE`)
      await admin.end({ timeout: 1 })
    }
  })

  test('an upgraded database has the structure a fresh one has, and running it again changes nothing', async () => {
    await upgradeAgentPlaza(upgraded)
    const once = await shape(upgraded)
    expect(once).toEqual(await shape(fresh))
    await upgradeAgentPlaza(upgraded)
    expect(await shape(upgraded)).toEqual(once)
  })

  test('existing projects stay listed', async () => {
    const [column] = await upgraded`SELECT column_default, is_nullable FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'projects' AND column_name = 'listed'`
    expect(column).toMatchObject({ column_default: 'true', is_nullable: 'NO' })
  })

  test('an existing session keeps its pause and plan when task supervision columns are added', async () => {
    await upgraded`INSERT INTO users (id) VALUES ('legacy-user')`
    await upgraded`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('legacy-account', 'legacy-user', 'Legacy', 'test/legacy')`
    await upgraded`INSERT INTO chat_threads (id, account_id) VALUES ('legacy-thread', 'legacy-account')`
    await upgraded`INSERT INTO agent_sessions (id, account_id, user_id, thread_id, agent_key, status, paused, plan)
      VALUES ('legacy-session', 'legacy-account', 'legacy-user', 'legacy-thread', 'demo', 'paused', true,
        '[{"id":"draft","title":"Draft","status":"active"}]'::jsonb)`
    await upgraded.unsafe('ALTER TABLE agent_sessions DROP COLUMN work_mode, DROP COLUMN work_status, DROP COLUMN work_goal, DROP COLUMN work_stop_reason, DROP COLUMN no_progress_count, DROP COLUMN last_progress_at, DROP COLUMN active_objective_id, DROP COLUMN pending_user_turn')
    await upgradeAgentPlaza(upgraded)
    const [session] = await upgraded`SELECT status, paused, plan, work_mode, work_status, work_goal, no_progress_count, active_objective_id, pending_user_turn FROM agent_sessions WHERE id = 'legacy-session'`
    expect(session).toMatchObject({ status: 'paused', paused: true, plan: [{ id: 'draft', title: 'Draft', status: 'active' }],
      work_mode: 'conversation', work_status: 'idle', work_goal: null, no_progress_count: 0, active_objective_id: null, pending_user_turn: null })
    expect(await shape(upgraded)).toEqual(await shape(fresh))
  })

  test('rerunning the upgrade preserves objective metrics from a legacy row', async () => {
    await upgraded`INSERT INTO agent_objectives (id, session_id, account_id, goal, metrics)
      VALUES ('legacy-objective', 'legacy-session', 'legacy-account', 'Keep working', '{"turnCount":9,"progressCount":2}'::jsonb)`
    await upgradeAgentPlaza(upgraded)
    const [objective] = await upgraded`SELECT metrics FROM agent_objectives WHERE id = 'legacy-objective'`
    expect(objective?.metrics).toMatchObject({ turnCount: 9, progressCount: 2 })
    const [count] = await upgraded`SELECT count(*)::int AS count FROM agent_objectives WHERE id = 'legacy-objective'`
    expect(count?.count).toBe(1)
  })

  test('A19: the additive execution upgrade preserves in-flight jobs and never fabricates approval terms', async () => {
    // Can run in isolation with -t A19. The optional platform tables may already
    // contain real runs, so compare their upgraded shape with the fresh schema too.
    await upgradeAgentPlaza(upgraded)
    const platform = ['chat_assistant_runs', 'tasks', 'workflow_runs']
    await createSchemaTables(upgraded, platform)
    await createSchemaTables(fresh, platform)
    await upgraded.unsafe('ALTER TABLE chat_assistant_runs DROP COLUMN budget_delegation')
    await upgraded.unsafe('ALTER TABLE tasks DROP COLUMN execution_authorization, DROP COLUMN quota_refunded_at')
    await upgraded.unsafe('ALTER TABLE workflow_runs DROP COLUMN execution_constraints')
    await upgraded.unsafe('ALTER TABLE agent_objective_model_calls DROP COLUMN request_thread_id, DROP COLUMN platform_billed, DROP COLUMN parent_call_id, DROP COLUMN run_attempt, DROP COLUMN logical_step_id, DROP COLUMN call_attempt')
    await upgraded`INSERT INTO users (id) VALUES ('execution-user')`
    await upgraded`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('execution-account','execution-user','Existing','test/existing')`
    await upgraded`INSERT INTO chat_threads (id, account_id) VALUES ('execution-thread','execution-account')`
    await upgraded`INSERT INTO agent_sessions (id, account_id, user_id, thread_id, agent_key)
      VALUES ('execution-session','execution-account','execution-user','execution-thread','demo')`
    await upgraded.unsafe('DROP TABLE agent_execution_targets, agent_execution_plans')
    await upgraded.unsafe('ALTER TABLE agent_sessions DROP COLUMN permission_revision')
    await upgraded.unsafe('ALTER TABLE agent_session_gates DROP COLUMN plan_id, DROP COLUMN permission_revision, DROP COLUMN tool_version')
    await upgraded.unsafe('ALTER TABLE agent_tool_calls DROP COLUMN plan_id, DROP COLUMN reserved_at, DROP COLUMN actor')
    await upgraded`INSERT INTO agent_session_gates (id, session_id, account_id, kind, payload, tool, args)
      VALUES ('old-gate','execution-session','execution-account','approval','{"title":"Existing"}','generate_shot_videos','{"shots":"all"}'),
        ('old-image','execution-session','execution-account','approval','{"title":"Image"}','generate_asset_images','{}'),
        ('old-edit','execution-session','execution-account','approval','{"title":"Edit"}','edit_asset_image','{}'),
        ('old-cut','execution-session','execution-account','approval','{"title":"Cut"}','render_final_cut','{}'),
        ('old-review','execution-session','execution-account','review','{"title":"Review"}','generate_asset_images','{}'),
        ('unrelated','execution-session','execution-account','approval','{"title":"Legacy"}','different','{}')`
    await upgraded`INSERT INTO agent_session_jobs (id, session_id, account_id, pack, tool, call_id, title)
      VALUES ('old-job', 'execution-session', 'execution-account', 'production', 'generate_shot_videos', 'old-call', 'Clips')`
    await upgradeAgentExecution(upgraded)
    await upgradeAgentExecution(upgraded)
    expect(await shape(upgraded)).toEqual(await shape(fresh))
    expect((await upgraded`SELECT plan_id, args, status, resolution FROM agent_session_gates WHERE id = 'old-gate'`)[0])
      .toEqual({ plan_id: null, args: { shots: 'all' }, status: 'superseded', resolution: { requote: true } })
    expect(await upgraded`SELECT id FROM agent_session_gates WHERE status='superseded' AND resolution->>'requote'='true'`).toHaveLength(4)
    expect(await upgraded`SELECT id FROM agent_session_gates WHERE status='open' AND id IN ('old-review','unrelated')`).toHaveLength(2)
    expect((await upgraded`SELECT status FROM agent_session_jobs WHERE id = 'old-job'`)[0]?.status).toBe('running')
    expect(await upgraded`SELECT * FROM agent_execution_targets`).toHaveLength(0)
  })

  test('an existing model capability table gains the opt-in tool protocol flag additively', async () => {
    await createSchemaTables(upgraded, ['ai_model_capabilities'])
    await upgraded.unsafe('ALTER TABLE ai_model_capabilities DROP COLUMN IF EXISTS tool_calling')
    await upgradeAgentPlaza(upgraded)
    const [column] = await upgraded`SELECT data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'ai_model_capabilities' AND column_name = 'tool_calling'`
    expect(column).toMatchObject({ data_type: 'boolean', is_nullable: 'YES' })
    await upgraded`INSERT INTO ai_model_capabilities (route_id, model, tool_calling) VALUES ('route', 'model', true)`
    expect((await upgraded`SELECT tool_calling FROM ai_model_capabilities WHERE route_id = 'route' AND model = 'model'`)[0]?.tool_calling).toBe(true)
  })
})
