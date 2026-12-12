import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { DrizzleAgentPlansRepository } from './drizzle-agent-plans.repository'
import { buildCreateAgentPlanInput } from '../../../test/builders/agent/agent-plan-builder'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schema = `video_plan_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('video plan replacement transactions', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, repository: DrizzleAgentPlansRepository
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schema}"`)
    client = postgres(url!, { max: 1, onnotice: () => {}, connection: { search_path: schema } })
    repository = new DrizzleAgentPlansRepository(drizzle({ client }))
    await client.unsafe(`CREATE TABLE chat_assistant_runs (id text primary key, account_id text, status text, attempt_count integer);
      CREATE TABLE agent_plans (id text primary key, account_id text, assistant_message_id text, assistant_run_id text unique,
        chain_key text, created_at timestamptz, updated_at timestamptz, error_code text, error_debug_message text,
        error_message_key text, error_params jsonb, plan_graph jsonb, project_id text, source_text text, status text,
        thread_id text, workflow_id text);
      CREATE TABLE agent_plan_items (id text primary key, plan_id text references agent_plans(id), item_index integer,
        title text not null, status text, source_text text, generated_text text, duration_seconds integer, compile_report jsonb,
        error_code text, error_debug_message text, created_at timestamptz, updated_at timestamptz, unique(plan_id,item_index));`)
    await client.unsafe(`CREATE TABLE story_asset_variants (id text primary key, account_id text, updated_at timestamptz, production_context jsonb);`)
    await client`INSERT INTO chat_assistant_runs VALUES ('run', 'account_test', 'running', 2)`
  })
  afterAll(async () => {
    await client?.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await admin.end() }
  })
  test('refreshes graph, status and item records together; rejects stale attempts and rolls back failed replacements', async () => {
    const initial = { ...buildCreateAgentPlanInput({ status: 'partial', errorCode: 'OLD', errorDebugMessage: 'old failure',
      planGraph: { items: [{ key: 'shot-1', title: 'Shot 1', status: 'failed', nodes: [], edges: [],
        report: { adjustments: [], blockedRefs: [], issues: [{ code: 'shot_validation_failed', severity: 'error', params: {} }] } }] },
    }), assistantRunId: 'run' }
    const plan = await repository.createPlan(initial)
    const replacement = { ...initial, expectedUpdatedAt: plan.updatedAt, attempt: 2, status: 'planned' as const,
      timestamp: '2026-01-01T00:00:01.000Z', items: [{ ...initial.items[0]!, id: 'replacement', generatedText: 'repaired' }],
      planGraph: { items: [{ ...initial.planGraph!.items[0]!, status: 'planned' as const,
        report: { adjustments: [], blockedRefs: [], issues: [] } }] } }
    await expect(repository.replacePlan({ ...replacement, attempt: 1 })).rejects.toThrow()
    await expect(repository.replacePlan({ ...replacement, accountId: 'another-account' })).rejects.toThrow()
    // Fail after updating the parent and deleting its details: neither change may survive.
    await expect(repository.replacePlan({ ...replacement, items: [replacement.items[0]!, { ...replacement.items[0]!, id: 'duplicate-index' }] })).rejects.toThrow()
    expect(await repository.findPlanById({ accountId: 'account_test', planId: plan.id })).toEqual(plan)
    const updated = await repository.replacePlan(replacement)
    expect(updated).toMatchObject({ id: plan.id, createdAt: plan.createdAt, status: 'planned', updatedAt: replacement.timestamp })
    expect(updated.errorCode).toBeUndefined()
    expect(updated.errorDebugMessage).toBeUndefined()
    expect(updated.items.map(item => item.generatedText)).toEqual(['repaired'])
    expect(updated.planGraph).toEqual(replacement.planGraph)
    await expect(repository.replacePlan(replacement)).rejects.toThrow()
    expect(await repository.findPlanById({ accountId: 'account_test', planId: plan.id })).toEqual(updated)
  })
  test('asset reference and plan repairs commit atomically and reject concurrent edits', async () => {
    const initial = buildCreateAgentPlanInput({ id: 'asset-plan', chainKey: 'assets.extract', status: 'failed',
      items: [{ id: 'asset-item', itemIndex: 0, status: 'failed', sourceText: 'source', generatedText: 'saved prompt', title: 'Asset' }] })
    const before = await repository.createPlan(initial)
    await client`INSERT INTO story_asset_variants VALUES ('asset-variant', 'account_test', ${initial.timestamp}, ${JSON.stringify({population:{mode:'subjects',subjects:[{assetRef:'char_pending-bad'}]}})}::jsonb)`
    const productionContext = { population: { mode: 'subjects' as const, subjects: [{ assetRef: 'char_1' }] } }
    const replacement = { ...initial, expectedUpdatedAt: before.updatedAt, timestamp: '2026-01-01T00:00:03.000Z',
      status: 'planned' as const, items: [{ ...initial.items[0]!, status: 'planned' as const }],
      assetVariantRepairs: [{ variantId: 'asset-variant', expectedUpdatedAt: initial.timestamp, productionContext }] }
    await expect(repository.replacePlan({ ...replacement, expectedUpdatedAt: '2025-01-01T00:00:00.000Z' })).rejects.toThrow()
    expect((await client`SELECT production_context FROM story_asset_variants WHERE id='asset-variant'`)[0]!.production_context.population.subjects[0].assetRef).toBe('char_pending-bad')
    await expect(repository.replacePlan({ ...replacement, assetVariantRepairs: [{ ...replacement.assetVariantRepairs[0]!, expectedUpdatedAt: '2025-01-01T00:00:00.000Z' }] })).rejects.toThrow()
    expect(await repository.findPlanById({ accountId: initial.accountId, planId: initial.id })).toEqual(before)
    const updated = await repository.replacePlan(replacement)
    expect(updated.status).toBe('planned')
    expect(updated.items[0]!.generatedText).toBe('saved prompt')
    expect((await client`SELECT production_context FROM story_asset_variants WHERE id='asset-variant'`)[0]!.production_context).toEqual(productionContext)
  })

})
