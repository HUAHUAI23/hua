import { EditingService } from '../modules/production-editing/editing.service'
import { EditingRepository } from '../modules/production-editing/editing.repository'
import { ExecutionRefusal } from '../modules/agent-kernel/public/execution'
import { executionObserver, measureExecution, percentiles, type ExecutionObservation } from '../modules/agent-kernel/execution-observations'
import { measureModelInput } from '../lib/ai/prepared-model-request'
import { HttpError } from '../lib/http/http-error'
import { productionTiming } from './agent-adapters/production-timing'
import { executionDiagnostics } from '../modules/agent-kernel/execution-diagnostics'
import { DrizzleAgentLlmCallsRepository } from '../modules/agent/repositories/drizzle-llm-calls.repository'
import { withMandatoryOutputLanguage } from '../lib/ai/output-language'
import { actionProtocol, actionReminder, parseActionReply, renderNativeEntries, renderEntries } from '../modules/agent/chains/agent/turn/protocol'
import { executionRollout, watchRollout } from './agent-execution-rollout'
import { verifyModelDelegation } from './agent-adapters/model-delegation'
import { beforeAll, afterAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { sql } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import { createSchemaTables } from '../test/db/create-schema-tables'
import { DrizzleAgentKernelRepository } from '../modules/agent-kernel/agent-kernel.drizzle-repository'
import { DrizzleObjectiveModelBudget } from '../modules/agent-kernel/objective-model-budget'
import { createAgentKernel } from '../modules/agent-kernel/agent-kernel'
import { createCapabilityPacks } from '../modules/agent-capabilities'
import { editroomManifest } from '../modules/agent-apps/editroom/manifest'
import { createAgentCatalog } from '../modules/agent-apps/catalog'
import { aigcManifest } from '../modules/agent-apps/aigc/manifest'
import { resolveAgent } from '../modules/agent-kernel/public/manifest'
import type {
  ProductionPorts,
  WorkspaceOverview,
  ShotFact,
} from '../modules/agent-capabilities/video-studio/ports'
import type { KernelDeps } from '../modules/agent-kernel/services/kernel-deps'
import { decisionScope } from '../modules/agent-kernel/services/decision-scope'
import type { MinaDbClient, MinaDbTransaction } from '../db/client'

// Real transactions and session state. Platform calls are deterministic and never use credentials.
const testUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schema = 'execution_' + crypto.randomUUID().replaceAll('-', '')
let db: ReturnType<typeof postgres>, admin: ReturnType<typeof postgres>
let counter = 0
const shot = (index: number, video?: string): ShotFact => ({
  id: 's' + index,
  index,
  title: 'Shot ' + index,
  seconds: 5,
  target: 'n' + index,
  status: video ? 'succeeded' : 'ready',
  ...(video ? { videoMediaObjectId: video } : {}),
})
const workspace = { projectId: 'p', episodeId: 'e', workflowId: 'w' }
const setup = async (
  autonomy: 'auto' | 'checkpoint' | 'step' = 'auto',
  editing: 'advanced' | 'simple' = 'simple',
  budget = 10,
  editor = false,
) => {
  const id = 's_' + ++counter,
    threadId = 't_' + counter,
    runId = 'run_' + counter
  const overview: WorkspaceOverview = { assets: [], shots: [shot(1)] }
  const timings: ExecutionObservation[] = []
  const observe = (value: ExecutionObservation) => { timings.push(value) }
  let queries = 0
  const createRepository = () => new DrizzleAgentKernelRepository(drizzle({
    client: db, logger: { logQuery() { queries++ } },
  }) as MinaDbClient, observe)
  const repository = createRepository()
  const submitted: string[][] = [],
    quoted: string[][] = [],
    seconds: number[] = []
  const captured = new Map<string, string>()
  const backend = {
    cost: 10, payer: 'platform', input: '', cancellationFailures: 0,
    unavailable: new Set<string>(), spent: new Map<string, number>(), cancellations: [] as string[],
    pending: new Map<string, 'failed' | 'succeeded' | 'cancelled'>(),
    afterQuote: undefined as (() => Promise<void>) | undefined,
    afterInsert: undefined as ((target: string) => Promise<void>) | undefined,
    afterPublish: undefined as ((target: string) => Promise<void>) | undefined,
  }
  let reads = 0,
    views = 0,
    saves = 0
  const ports = {
    reader: {
      overview: async () => {
        views++
        return overview
      },
    },
    workspaces: {
      provision: async () => workspace,
      setTargetLength: async (_s: unknown, _w: unknown, n: number) => {
        seconds.push(n)
      },
    },
    canvas: {
      prepareRuns: async (_s: unknown, _w: unknown, targets: string[]) => {
        quoted.push([...targets])
        const cost = backend.cost, payer = backend.payer, input = backend.input
        await backend.afterQuote?.()
        return targets.map(target => ({
          terms: { key: target, label: target, automatic: false, dependsOn: [], selection: { target }, semanticHash: input || 'unchanged',
            charges: [{ key: target, pricing: payer, credits: payer === 'byok' ? 0 : cost, usageHash: payer }] },
          accept: async (tx: MinaDbTransaction, request: string) => {
            const refId = id + '-' + target
            await tx.execute(sql`INSERT INTO fake_runs(admission_key,session_id,ref_id) values(${request},${id},${refId})`)
            await backend.afterInsert?.(target)
            return { kind: 'workflow_run', refId, publish: async () => {
              submitted.push([target])
              captured.set(request, refId)
              await backend.afterPublish?.(target)
            } }
          },
        }))
      },
      runReceipt: async (_s: unknown, _w: unknown, refId: string) => backend.unavailable.has(refId) ? undefined
        : { spent: backend.spent.get(refId) ?? backend.cost, evidence: { refId } },
      cancelRun: async (_s: unknown, refId: string) => {
        backend.cancellations.push(refId)
        if (backend.cancellationFailures-- > 0) throw new Error('cancellation unavailable')
      },
      estimate: async (_s: unknown, _w: unknown, targets: string[]) => {
        quoted.push([...targets])
        return { credits: targets.length * 10 }
      },
      run: async (_s: unknown, _w: unknown, targets: string[], key: string) => {
        submitted.push([...targets])
        return {
          runIds: targets.map((t) => {
            const ref = id + '-' + t
            captured.set(key + ':node:' + t, ref)
            return ref
          }),
        }
      },
      findRunByIdempotencyKey: async (_s: unknown, _w: unknown, key: string) => captured.get(key),
      runStatus: async (_s: unknown, refId: string) => backend.pending.get(refId) ?? 'pending',
    },
    editing: {
      takes: async () => {
        reads++
        return { items: [] }
      },
      get: async () => ({}),
      save: async (_s: unknown, _w: unknown, a: { edit: unknown }) => {
        saves++
        return { current: { edit: a.edit, documentId: 'doc', state: 'draft', version: 1, hash: 'h1' } }
      },
    },
  } as unknown as ProductionPorts
  const packs = createCapabilityPacks({ production: ports, room: async () => ({}) })
  const pack = packs[editor ? 1 : 0]!
  const agent = resolveAgent(editor ? editroomManifest : aigcManifest, [pack])
  const deps: KernelDeps = {
    repository, observe,
    catalog: { list: () => [agent], get: () => agent },
    runner: {
      createConversation: async () => ({ threadId }),
      userTurn: async () => ({ messageId: 'message' }),
      noticeTurn: async () => ({ runId: 'notice', messageId: 'message', status: 'queued' }),
      inspectRun: async () => undefined,
      rename: async () => {},
      chooseModel: async () => {},
      cancel: async () => {},
      purge: async () => {},
    },
    transcript: { post: async () => {}, signal: () => {} },
    defer: () => {},
  }
  const kernel = createAgentKernel(deps)
  await db`INSERT INTO chat_threads(id,account_id) VALUES (${threadId}, 'acct')`
  const session = await repository.createSession({
    id,
    threadId,
    accountId: 'acct',
    userId: 'user',
    agentKey: agent.manifest.key,
    agentVersion: agent.manifest.version,
    autonomy,
    settings: { editing, ...(editor ? { editingOwner: 'editor' as const } : {}) },
    locale: 'zh-Hans',
    budgetCredits: budget,
    workMode: 'task',
    workGoal: '根据当前分镜做一条成片',
  })
  await repository.updateSession(id, { workspaces: { production: { ref: workspace } } })
  const turn = await kernel.turns.open({
    threadId,
    runId,
    assistantMessageId: 'a_' + id,
    locale: 'zh-Hans',
    trigger: { role: 'user', messageId: 'user_' + id, text: '根据当前分镜做一条成片', attachments: [] },
  })
  if (!turn) throw new Error('Expected an active turn')
  const state = () => repository.findSessionById(id)
  const objective = () => repository.findObjective(session.activeObjectiveId!)
  const items = () => repository.listItems(id, 0)
  const act = (name: string, args: Record<string, unknown>, key = crypto.randomUUID() as string) =>
    turn.advance({ text: '', native: true, calls: [{ id: key, name, args }] })
  const settle = () => kernel.turns.settle({ threadId, runId, status: 'succeeded' })
  return {
    settle,
    id,
    threadId,
    runId,
    agent,
    pack,
    turn,
    act,
    kernel,
    deps,
    repository,
    overview,
    submitted,
    quoted,
    seconds,
    state,
    items,
    objective,
    ports,
    backend,
    timings, queries: () => queries,
    replica: () => createAgentKernel({ ...deps, repository: createRepository() }),
    runs: () => db`select ref_id from fake_runs where session_id=${id} order by ref_id`,
    click: async (key: string) => {
      const input = { tool: 'generate_shot_videos', args: { shots: 'all' }, clientRequestId: key }
      const { executionPlan } = await kernel.actions.estimate('acct', id, input)
      if (!executionPlan) throw new Error('quote missing')
      return { ...input, executionPlan, generationGateId: executionPlan.generation!.gateId }
    },
    observations: () => ({ reads, views, saves }),
  }
}

describe.skipIf(!testUrl)('agent execution invariants', () => {
  beforeAll(async () => {
    admin = postgres(testUrl!, { max: 1, onnotice() {} })
    await admin.unsafe('CREATE SCHEMA "' + schema + '"')
    const url = new URL(testUrl!)
    url.searchParams.set('search_path', schema)
    db = postgres(url.toString(), { max: 8, onnotice() {} })
    await db`create table fake_runs(admission_key text primary key, session_id text not null, ref_id text not null)`
    await createSchemaTables(db, [
      'chat_threads',
      'chat_assistant_runs',
      'agent_sessions',
      'agent_objectives',
      'agent_objective_steps',
      'agent_objective_model_calls',
      'agent_llm_calls', 'agent_llm_call_payloads', 'agent_llm_call_results',
      'agent_tool_calls',
      'agent_outbox',
      'agent_session_items',
      'agent_session_jobs',
      'agent_job_targets',
      'agent_session_gates',
      'media_objects', 'story_documents', 'story_document_revisions', 'canvas_media_references',
      'workflows', 'workflow_runs', 'tasks', 'task_events', 'workflow_run_node_tasks',
    ])
  })
  beforeEach(async () => {
    await db`TRUNCATE agent_sessions, agent_execution_plans, agent_execution_targets, agent_session_jobs,
      agent_job_targets, agent_objectives, agent_session_items, agent_session_gates, agent_tool_calls, agent_outbox, fake_runs CASCADE`
  })
  afterAll(async () => {
    await db.end()
    await admin.unsafe('DROP SCHEMA "' + schema + '" CASCADE')
    await admin.end()
  })

  test('V4 advanced edit pass and finalization commit once, roll back together and reject stale footage', async () => {
    const h = await setup('checkpoint', 'advanced', 10, true)
    await db`insert into workflows(id,account_id,name,version) values(${workspace.workflowId},'acct','editing',1)`
    const media = 'media_f44a8798-2194-4e1c-9467-ab119f3afa99'
    await db`insert into media_objects(id, account_id, kind, status, bucket, storage_key, url, origin, purpose, retention, duration_seconds)
      values (${media}, 'acct', 'video', 'ready', 'offline', 'file', 'fixture', 'generated', 'generated', 'permanent', 8)`
    h.overview.shots = [shot(1, media)]
    const editing = new EditingService(new EditingRepository(drizzle({ client: db }) as MinaDbClient))
    const scope = { ...workspace, accountId: 'acct' }
    let published = 0
    h.ports.editing!.get = () => editing.get(scope)
    h.ports.editing!.save = async (_session, _workspace, input, by, id, guard) => {
      const result = await editing.save(scope, input, by, 'user', id, guard)
      const e = result.current
      h.overview.edit = { documentId: e.documentId, version: e.version, hash: e.hash, by: 'agent', state: e.state, clips: 1, durationMs: 4000, missing: [], unusedNewTakes: 0 }
      return result
    }
    h.ports.editing!.acceptReview = async (_session, _workspace, input, commit) => ({
      ...await editing.finalize(scope, input.version, 'person', 'user', input.hash, commit, input.documentId),
      afterCommit: async () => { published++ },
    })
    const args = { baseVersion: 0, finalize: true, request: '', edit: { mode: 'storyboard',
      clips: [{ id: 'clip1', take: { mediaObjectId: media }, in: 0, out: 4000, note: '' }] } }
    const act = () => h.act('write_edit', args)
    // An editor reviews the edit directly. The parent owns the shot review.
    const result = await act()
    expect(result.calls?.[0]).toMatchObject({ status: 'ok' })
    expect(result.continue).toBe(false)
    expect((await editing.get(scope)).current).toMatchObject({ state: 'review', version: 1 })
    const gates = await h.repository.listOpenGates(h.id)
    expect(gates).toHaveLength(1)
    const gate = gates[0]!
    const pass = (kernel = h.kernel) => kernel.gates.resolve('acct', 'user', h.id, gate.id, { decision: 'pass' })
    await db`update media_objects set deleted_at=now() where id=${media}`
    await expect(pass()).rejects.toMatchObject({ status: 409 })
    await db`update media_objects set deleted_at=null where id=${media}`
    const original = h.repository.appendItems.bind(h.repository)
    h.repository.appendItems = async () => { throw new Error('after finalize') }
    await expect(pass()).rejects.toThrow('after finalize')
    h.repository.appendItems = original
    expect((await editing.get(scope)).current).toMatchObject({ state: 'review', version: 1 })
    expect((await h.repository.findGate(h.id, gate.id))?.status).toBe('open')
    expect(published).toBe(0)
    const results = await Promise.allSettled([pass(), pass(h.replica())])
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(published).toBe(1)
    expect((await editing.get(scope)).current).toMatchObject({ state: 'finalized', version: 2, finalizedBy: 'person', hash: gate.payload.artifact!.hash })
    expect((await h.repository.findGate(h.id, gate.id))?.resolution?.applied).toMatchObject({ version: 2, hash: gate.payload.artifact!.hash })
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect((await editing.export(scope)).sourceEdit.version).toBe(2)
  })

  test('V4 an automatic BYOK run with an old grant waits for this batch and shares one decision with the panel', async () => {
    const h = await setup('auto', 'simple', 0)
    h.backend.payer = 'byok'
    await h.repository.updateSession(h.id, { granted: ['generate_shot_videos'] })
    const [panel, model] = await Promise.all([h.click('review-video'), h.act('generate_shot_videos', { shots: 'all', basis: '8 镜预览' })])
    expect(model.calls?.[0]?.status).toBe('awaiting_approval')
    expect(h.submitted).toHaveLength(0)
    const gates = await h.repository.listOpenGates(h.id)
    expect(gates).toHaveLength(1)
    const gate = gates[0]!
    expect(panel.executionPlan.planId).toBe(gate.planId!)
    expect(panel.executionPlan).toMatchObject({ generation: { kind: 'video', count: 1, platformItems: 0, gateId: gate.id } })
    const approve = () => h.replica().gates.resolve('acct', 'user', h.id, gate.id, { decision: 'approve', executionPlan: gate.payload.executionPlan! })
    await Promise.all([approve(), approve()])
    expect(await h.runs()).toHaveLength(1)
    expect(await h.state()).toMatchObject({ reservedCredits: 0, spentCredits: 0, budgetCredits: 0 })
    expect((await h.click('same-batch-open')).executionPlan.status).toBe('committed')
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
  })

  for (const autonomy of ['auto', 'checkpoint', 'step'] as const) test(`V4 ${autonomy} requires explicit consent for free video and refuses the old quote-only action`, async () => {
    const h = await setup(autonomy, 'simple', 0)
    h.backend.cost = 0
    h.backend.payer = 'free'
    const { generationGateId, ...legacy } = await h.click('free-batch')
    expect(legacy.executionPlan).toMatchObject({ generation: { count: 1, platformItems: 0 }, quote: { credits: 0 } })
    await expect(h.kernel.actions.run('acct', h.id, legacy)).rejects.toMatchObject({ code: 'AGENT_PLAN_REQUIRED' })
    await expect(h.kernel.actions.run('acct', h.id, { ...legacy, generationGateId: 'another-gate' })).rejects.toMatchObject({ code: 'AGENT_PLAN_REQUIRED' })
    expect(await h.runs()).toHaveLength(0)
    await h.replica().gates.resolve('acct', 'user', h.id, generationGateId, { decision: 'approve', executionPlan: legacy.executionPlan })
    expect(await h.runs()).toHaveLength(1)
    expect(await h.state()).toMatchObject({ reservedCredits: 0, spentCredits: 0, budgetCredits: 0 })
  })

  test('V4 only the platform part of a mixed media batch counts towards budget and settlement', async () => {
    const h = await setup('auto', 'simple', 10)
    h.overview.shots.push(shot(2), shot(3))
    const prepare = h.ports.canvas.prepareRuns!
    h.ports.canvas.prepareRuns = async (...args) => (await prepare(...args)).map(item => {
      if (item.terms.key === 'n1') return item
      const pricing = item.terms.key === 'n2' ? 'byok' as const : 'free' as const
      return { ...item, terms: { ...item.terms, charges: item.terms.charges.map(charge => ({ ...charge, pricing, credits: 0, usageHash: pricing })) } }
    })
    const batch = await h.click('mixed-batch')
    expect(batch.executionPlan).toMatchObject({ generation: { count: 3, platformItems: 1 }, quote: { credits: 10 } })
    expect(await h.runs()).toHaveLength(0)
    await h.kernel.gates.resolve('acct', 'user', h.id, batch.generationGateId, { decision: 'approve', executionPlan: batch.executionPlan })
    expect(await h.runs()).toHaveLength(3)
    expect(await h.state()).toMatchObject({ reservedCredits: 10, spentCredits: 0 })
    for (const n of ['n1', 'n2', 'n3']) {
      const ref = h.id + '-' + n
      h.backend.spent.set(ref, n === 'n1' ? 7 : 0)
      h.backend.pending.set(ref, 'succeeded')
      await h.replica().signals.targetSettled('workflow_run', ref, 'succeeded')
    }
    expect(await h.state()).toMatchObject({ reservedCredits: 0, spentCredits: 7, budgetCredits: 10 })
  })

  for (const pass of [true, false]) test(`V4 a panel selection ${pass ? 'leads to a separate generation card after review' : 'is forgotten on feedback'}`, async () => {
    const h = await setup('checkpoint')
    h.overview.assets.push({ name: '人物', ref: 'hero', type: 'character', states: [{ ref: 'hero_state', title: '主状态', images: 0 }] })
    h.ports.canvas.prepareAssetRuns = async (s, w, args) => {
      expect(args.planId).toBe('intended-plan')
      return { title: '人物参考图', summary: '一张', timeoutMs: 60_000, targets: await h.ports.canvas.prepareRuns!(s, w, ['image']) }
    }
    const selection = { tool: 'generate_asset_images', args: { planId: 'intended-plan' }, clientRequestId: 'select-before-review',
      expected: (await h.kernel.sessions.get('acct', h.id)).control! }
    const response = await h.kernel.actions.estimate('acct', h.id, selection)
    expect(response.refusalCode).toBe('review_required')
    expect(h.quoted).toHaveLength(0)
    expect((await h.state())?.workspaces.production?.generationSelection?.gateId).toBe(response.gateId!)
    const accept = () => h.replica().gates.resolve('acct', 'user', h.id, response.gateId!, { decision: 'pass' })
    if (pass) {
      await accept()
      const open = await h.repository.listOpenGates(h.id)
      expect(open.map(gate => gate.kind)).toEqual(['approval'])
      expect(open[0]?.payload.executionPlan?.generation).toMatchObject({ count: 1, kind: 'image' })
      expect(h.quoted).toHaveLength(1)
    } else {
      await (drizzle({ client: db }) as MinaDbClient).transaction(tx => h.replica().turns.receive({
        threadId: h.threadId, runId: 'new', assistantMessageId: 'reply',
        trigger: { messageId: 'feedback', role: 'user', text: '这部分讲的是什么？', attachments: [] },
      }, tx))
      await expect(accept()).rejects.toThrow()
      expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
      expect(h.quoted).toHaveLength(0)
      await expect(h.replica().actions.estimate('acct', h.id, selection)).rejects.toMatchObject({ code: 'AGENT_CONTROL_CHANGED' })
    }
    expect((await h.state())?.workspaces.production?.generationSelection).toBeUndefined()
    expect(await h.runs()).toHaveLength(0)
    expect(await h.state()).toMatchObject({ spentCredits: 0, reservedCredits: 0 })
  })

  test('V4 a slow panel read cannot reopen a review after the next input has already been consumed', async () => {
    const h = await setup('checkpoint')
    h.overview.assets.push({ name: '人物', ref: 'hero', type: 'character', states: [{ ref: 'hero_state', title: '主状态', images: 0 }] })
    const expected = (await h.kernel.sessions.get('acct', h.id)).control!
    const original = h.ports.reader.overview
    let changed = false
    h.ports.reader.overview = async (...args) => {
      if (!changed) {
        changed = true
        // The same goal is still active but the user has already moved it forward.
        await h.repository.updateObjective(expected.objectiveId!, { controlRevision: expected.controlRevision! + 1 })
      }
      return original(...args)
    }
    const old = await h.kernel.actions.estimate('acct', h.id, { tool: 'generate_asset_images',
      args: { planId: 'old-plan' }, clientRequestId: 'old-selection', expected })
    expect(changed).toBe(true)
    expect(old.refusalCode).toBe('control_changed')
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect(h.quoted).toHaveLength(0)
    expect(await h.runs()).toHaveLength(0)
  })

  test('V4 a second selection overlapping an admitted batch can only buy the remaining shots', async () => {
    const h = await setup('auto', 'simple', 20)
    h.overview.shots.push(shot(2))
    const subset = await h.kernel.actions.estimate('acct', h.id, {
      tool: 'generate_shot_videos', args: { shots: ['s1'] }, clientRequestId: 'subset-batch',
    })
    await h.kernel.gates.resolve('acct', 'user', h.id, subset.gateId!, { decision: 'approve', executionPlan: subset.executionPlan! })
    const rest = await h.click('remaining-batch')
    expect(rest.executionPlan.generation?.count).toBe(1)
    expect(rest.executionPlan.quote.credits).toBe(10)
    await h.replica().gates.resolve('acct', 'user', h.id, rest.generationGateId, { decision: 'approve', executionPlan: rest.executionPlan })
    expect(h.submitted.flat().sort()).toEqual(['n1', 'n2'])
    expect(await h.state()).toMatchObject({ reservedCredits: 20 })
  })

  test('V4 a partially admitted image section is rebuilt with its remaining nodes before confirmation', async () => {
    const h = await setup('auto', 'simple', 20)
    h.overview.assets.push({ name: '人物', ref: 'hero', type: 'character', states: [{ ref: 'hero_state', title: '主状态', images: 0 }] })
    const accepted: string[][] = []
    h.ports.canvas.prepareAssetRuns = async (s, w, args, fixed) => {
      const rebuild = async (ids: string[]) => {
        const [base] = await h.ports.canvas.prepareRuns!(s, w, ['section'])
        return { title: '人物参考图', summary: ids.join(', '), timeoutMs: 60_000,
          targets: [{ ...base!, terms: { ...base!.terms, charges: ids.map(key => ({ ...base!.terms.charges[0]!, key })) } }],
        }
      }
      const ids = fixed?.[0]?.charges.map(charge => charge.key) ?? (args.planId === 'one' ? ['face'] : ['face', 'clothes'])
      return { ...await rebuild(ids), withoutRunning: async excluded => {
        accepted.push([...excluded])
        return rebuild(ids.filter(key => !excluded.includes(key)))
      } }
    }
    for (const planId of ['one', 'both']) {
      const selected = await h.replica().actions.estimate('acct', h.id, {
        tool: 'generate_asset_images', args: { planId }, clientRequestId: 'asset-plan-' + planId,
      })
      expect(selected.executionPlan?.generation?.count).toBe(1)
      expect(selected.executionPlan?.quote.credits).toBe(10)
      expect(selected.executionPlan?.scopeSummary).toBe(planId === 'one' ? 'face' : 'clothes')
      await h.replica().gates.resolve('acct', 'user', h.id, selected.gateId!, { decision: 'approve', executionPlan: selected.executionPlan! })
    }
    expect(accepted).toEqual([['face']])
    expect(await h.state()).toMatchObject({ reservedCredits: 20 })
  })

  test('V4 an active video on the workbench has a running status and no second confirmation', async () => {
    const h = await setup()
    h.overview.shots[0]!.status = 'running'
    const selection = await h.kernel.actions.estimate('acct', h.id, {
      tool: 'generate_shot_videos', args: { shots: ['s1'] }, clientRequestId: 'already-running-shot',
    })
    expect(selection.refusalCode).toBe('already_running')
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect(h.quoted).toEqual([])
  })

  test('V4 approving media never raises the budget or grants consent to other batches', async () => {
    const h = await setup('checkpoint', 'simple', 2)
    const panel = await h.click('insufficient')
    expect(panel.executionPlan.quote.overBudgetBy).toBe(8)
    await expect(h.kernel.actions.run('acct', h.id, panel)).rejects.toMatchObject({ code: 'AGENT_BUDGET_EXCEEDED' })
    expect(await h.state()).toMatchObject({ budgetCredits: 2, reservedCredits: 0, granted: [] })
    expect(await h.objective()).toMatchObject({ budgetCredits: 2, reservedCredits: 0 })
    expect(await h.runs()).toHaveLength(0)
  })

  test('V4 an unchanged media scope survives internal expiry and rejection holds the batch', async () => {
    const h = await setup('checkpoint')
    const first = await h.click('defer-batch')
    const [gate] = await h.repository.listOpenGates(h.id)
    expect(gate).toBeDefined()
    h.deps.now = () => Date.parse(first.executionPlan.expiresAt) + 60_000
    await h.kernel.maintenance.advance()
    expect((await h.repository.listOpenGates(h.id))[0]?.id).toBe(gate!.id)
    await h.kernel.gates.resolve('acct', 'user', h.id, gate!.id, { decision: 'reject' })
    await h.act('generate_shot_videos', { shots: 'all' })
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect(await h.runs()).toHaveLength(0)
    const second = await h.click('explicitly-resume')
    expect(second.executionPlan.planId).not.toBe(first.executionPlan.planId)
    await h.kernel.actions.run('acct', h.id, second)
    expect(await h.runs()).toHaveLength(1)
  })

  test('V4 read-only media preview never creates a card, plan, reservation or job', async () => {
    const h = await setup('checkpoint')
    h.backend.payer = 'byok'
    const read = () => h.replica().actions.estimate('acct', h.id, { tool: 'generate_shot_videos', args: { shots: 'all' }, previewOnly: true })
    const [a,b] = await Promise.all([read(),read()])
    expect(a.preview).toEqual(b.preview)
    expect(a.preview).toMatchObject({ count: 1, platformItems: 0 })
    expect(a.preview?.credits).toBeUndefined()
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect(await h.repository.execution.recent(h.id, 'user')).toHaveLength(0)
    expect(await h.runs()).toHaveLength(0)
    expect((await h.state())?.reservedCredits).toBe(0)
  })

  test('V4 an explicitly requested stale video node is refused before any submission', async () => {
    const h = await setup()
    h.overview.shots[0]!.stale = true
    const result = await h.kernel.actions.estimate('acct', h.id, { tool: 'generate_shot_videos', args: { shots: ['s1'] }, clientRequestId: 'named-stale' })
    expect(result.refusalCode).toBe('nothing_to_do')
    expect(h.quoted).toHaveLength(0)
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
  })

  test("A01/A02/A03: hidden and person-only tools cannot be read, written or suggested to a model", async () => {
    const h = await setup()
    for (const name of ['list_takes', 'write_edit', 'set_real_person_mode']) {
      expect(h.turn.tools.some(t => t.name === name)).toBe(false)
      expect(h.turn.system).not.toContain(name)
    }
    expect((await h.turn.advance({ text: '', calls: [{ name: 'list_takes', args: {} }] })).calls?.[0]?.status).toBe('error')
    expect((await h.act('set_real_person_mode', { on: true })).calls?.[0]?.status).toBe('error')
    const advanced = await setup('auto', 'advanced', 10, true)
    const offer = await advanced.turn.prepareStep!()
    expect(offer!.tools.some(t => t.name === 'write_edit')).toBe(true)
    // Editor ownership pins advanced mode. A pause revokes the outstanding offer.
    await advanced.kernel.sessions.update('acct', advanced.id, { paused: true })
    await advanced.turn.advance({ stepId: offer!.stepId, text: '', calls: [{ name: 'write_edit', args: {
      baseVersion: 0, edit: { clips: [{ id: 'clip1', take: { mediaObjectId: 'v_current' }, in: 0, out: 4000, note: 'cut' }] }, request: '',
    } }] })
    expect(h.observations().reads).toBe(0)
    expect(advanced.observations().saves).toBe(0)
  })

  test("A04: provider ids are not logical call ids", async () => {
    const h = await setup()
    const first = await h.act('set_target_length', { seconds: 15, basis: '用户指定' }, 'provider_1')
    const second = await h.act('set_target_length', { seconds: 30, basis: '用户改动' }, 'provider_1')
    expect(first.calls?.[0]?.id).not.toBe('provider_1')
    expect(second.calls?.[0]?.id).not.toBe(first.calls?.[0]?.id)
    expect(h.seconds).toEqual([15, 30])
  })

  test("A05/A06: a late quote and an old step cannot cross a control change", async () => {
    for (const change of ['goal', 'policy', 'stale'] as const) {
      const h = await setup()
      const step = await h.turn.prepareStep!()
      const revise = async () => { await h.kernel.sessions.update('acct', h.id,
        change === 'policy' ? { autonomy: 'checkpoint' } : { workGoal: '先只输出脚本' }) }
      if (change === 'stale') await revise()
      else h.backend.afterQuote = revise
      await h.turn.advance({ stepId: step!.stepId, text: '', calls: [{ name: 'generate_shot_videos', args: { shots: 'all' } }] })
      expect(await h.runs()).toHaveLength(0)
      expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
      expect((await h.state())?.reservedCredits).toBe(0)
    }
  })

  test("A08/A10: semantic changes, payer changes and higher prices invalidate a quote without reserving", async () => {
    for (const change of ['input', 'duration', 'cost', 'payer'] as const) {
      const h = await setup('checkpoint', 'simple', 30)
      const quote = await h.click('change-' + change)
      if (change === 'input') h.backend.input = 'new prompt'
      if (change === 'duration') h.overview.shots[0]!.seconds = 6
      if (change === 'cost') h.backend.cost++
      if (change === 'payer') h.backend.payer = 'byok'
      await expect(h.kernel.actions.run('acct', h.id, quote)).rejects.toMatchObject({ code: 'AGENT_PLAN_CHANGED' })
      expect(await h.runs()).toHaveLength(0)
      expect((await h.state())?.reservedCredits).toBe(0)
      const current = await h.repository.listOpenGates(h.id)
      expect(current).toHaveLength(1)
      const next = current[0]!
      expect(next.planId).not.toBe(quote.executionPlan.planId)
      expect(next.payload.executionPlan?.generation?.change).toBe(change === 'cost' ? 'cost' : change === 'payer' ? 'source' : 'inputs')
      await expect(h.kernel.actions.run('acct', h.id, quote)).rejects.toMatchObject({ code: 'AGENT_PLAN_CHANGED' })
      expect(await h.runs()).toHaveLength(0)
      expect((await h.repository.listOpenGates(h.id)).map(g => g.id)).toEqual([next.id])
      await h.replica().gates.resolve('acct', 'user', h.id, next.id, { decision: 'approve', executionPlan: next.payload.executionPlan! })
      expect(await h.runs()).toHaveLength(1)
    }
  })

  test('V4 a lower platform price reduces the reservation without changing the approved identity', async () => {
    const h = await setup('checkpoint', 'simple', 15)
    const proposal = await h.click('lower-price')
    h.backend.cost = 4
    await h.replica().actions.run('acct', h.id, proposal)
    expect(await h.state()).toMatchObject({ reservedCredits: 4, budgetCredits: 15 })
    expect(await h.objective()).toMatchObject({ reservedCredits: 4 })
    const stored = await h.repository.execution.find(h.id, proposal.executionPlan.planId)
    expect(stored?.planHash).toBe(proposal.executionPlan.planHash)
    expect(Number((await h.repository.execution.rows(stored!.id))[0]?.reserved)).toBe(4)
    expect((await h.repository.execution.page(stored!, 0, 1)).items[0]?.credits).toBe(4)
    expect(await h.runs()).toHaveLength(1)
  })

  test("A09: an unrendered predecessor is in the price and in the admission order", async () => {
    const h = await setup('auto', 'simple', 30)
    h.overview.shots.push({ ...shot(2), continues: { shot: 's1' } })
    const input = { tool: 'generate_shot_videos', args: { shots: ['s2'] }, clientRequestId: 'follow-1' }
    const { executionPlan } = await h.kernel.actions.estimate('acct', h.id, input)
    expect(executionPlan!.quote.credits).toBe(20)
    expect(h.quoted[0]).toEqual(['n1', 'n2'])
    await h.kernel.actions.run('acct', h.id, { ...input, executionPlan: executionPlan!, generationGateId: executionPlan!.generation!.gateId })
    expect(h.submitted.flat()).toEqual(['n1', 'n2'])
  })

  test("A09: when a collaborator satisfies a missing predecessor at admission, only the remaining shot is purchased", async () => {
    const h = await setup('auto', 'simple', 30)
    h.overview.shots.push({ ...shot(2), continues: { shot: 's1' } })
    const input = { tool: 'generate_shot_videos', args: { shots: ['s2'] }, clientRequestId: 'follow-race' }
    const { executionPlan } = await h.kernel.actions.estimate('acct', h.id, input)
    h.backend.afterInsert = async target => {
      if (target !== 'n1') return
      h.overview.shots[0] = shot(1, 'collaborator-take')
      throw new ExecutionRefusal('plan_changed', 'The source changed before the insert committed.')
    }
    await h.kernel.actions.run('acct', h.id, { ...input, executionPlan: executionPlan!, generationGateId: executionPlan!.generation!.gateId })
    expect(h.submitted.flat()).toEqual(['n2'])
    expect(await h.runs()).toHaveLength(1)
    expect((await h.state())?.reservedCredits).toBe(10)
    const rows = await db`select target_key,status,reason from agent_execution_targets order by ordinal`
    expect([...rows]).toEqual([
      { target_key: 'n1', status: 'skipped', reason: 'already_satisfied' },
      { target_key: 'n2', status: 'accepted', reason: null },
    ])
  })

  test("A07: approval only buys the original shots", async () => {
    const h = await setup('checkpoint')
    await h.act('generate_shot_videos', { shots: 'all' })
    await h.settle()
    const gate = (await h.repository.listOpenGates(h.id))[0]!
    h.overview.shots.push(shot(2))
    await h.kernel.gates.resolve('acct', 'user', h.id, gate.id, { decision: 'approve', executionPlan: gate.payload.executionPlan! })
    expect(gate.estimateCredits).toBe(10)
    expect(h.submitted.flat()).toEqual(['n1'])
    expect((await h.repository.listRunningJobs(h.id))[0]?.totalTargets).toBe(1)
    expect(await h.state()).toMatchObject({ budgetCredits: 10, reservedCredits: 10 })
  })

  test("A11: concurrent panel retries keep the ceiling and reserve once", async () => {
    const h = await setup('auto', 'simple', 10)
    const input = await h.click('one-request')
    const results = await Promise.all([h.kernel, h.replica(), h.replica()].map(k => k.actions.run('acct', h.id, input)))
    expect(new Set(results.map(result => result.callId)).size).toBe(1)
    expect(await h.runs()).toHaveLength(1)
    expect(await h.state()).toMatchObject({ budgetCredits: 10, reservedCredits: 10 })
    expect(await h.objective()).toMatchObject({ budgetCredits: 10, reservedCredits: 10 })
  })

  test("A11/A19: repeated id with different content, wrong user, stale material and missing references cannot submit", async () => {
    const h = await setup()
    const quote = await h.click('conflict')
    const { executionPlan: plan, ...request } = quote
    await expect(h.kernel.actions.estimate('acct', h.id, { ...request, args: { shots: ['s1'] } })).rejects.toThrow()
    await expect(h.kernel.actions.run('acct', h.id, request)).rejects.toMatchObject({ code: 'AGENT_PLAN_REQUIRED' })
    await expect(h.kernel.actions.run('acct', h.id, quote, 'other')).rejects.toThrow()
    await expect(h.kernel.actions.page('other', 'user', h.id, plan.planId, 0, 10)).rejects.toThrow()
    h.deps.now = () => Date.parse(plan.expiresAt) + 60_000
    h.backend.input = 'changed-after-internal-expiry'
    await expect(h.kernel.actions.run('acct', h.id, quote)).rejects.toMatchObject({ code: 'AGENT_PLAN_CHANGED' })
    expect(await h.runs()).toHaveLength(0)
    expect((await h.state())?.reservedCredits).toBe(0)
  })

  test("A12: a failed approval notice rolls back gate, grant, budgets, intent and reservation", async () => {
    const h = await setup('checkpoint', 'simple', 10)
    await h.act('generate_shot_videos', { shots: 'all' })
    await h.settle()
    const gate = (await h.repository.listOpenGates(h.id))[0]!
    const resolve = () => h.kernel.gates.resolve('acct', 'user', h.id, gate.id, {
      decision: 'approve', grant: true, executionPlan: gate.payload.executionPlan!,
    })
    const original = h.repository.appendItems.bind(h.repository)
    h.repository.appendItems = async () => { throw new Error('injected notice failure') }
    await expect(resolve()).rejects.toThrow('injected')
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(1)
    expect(await h.state()).toMatchObject({ budgetCredits: 10, reservedCredits: 0, granted: [] })
    expect(await db`select id from agent_tool_calls where session_id=${h.id}`).toHaveLength(0)
    expect(await h.runs()).toHaveLength(0)
    h.repository.appendItems = original
    await resolve()
    await resolve()
    expect((await h.state())?.granted).toEqual([])
    expect(await h.runs()).toHaveLength(1)
  })

  test("A13: two proposals competing for the last credits cannot expand the confirmed increase", async () => {
    const h = await setup()
    const [one, two] = await Promise.all([h.click('compete-1'), h.click('compete-2')])
    const results = await Promise.allSettled([one, two].map(q => h.replica().actions.run('acct', h.id, q)))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect(await h.runs()).toHaveLength(1)
    expect(await h.state()).toMatchObject({ reservedCredits: 10, budgetCredits: 10 })
  })

  test("A14: a completion event can never submit new work after pause", async () => {
    const h = await setup()
    await h.act('generate_shot_videos', { shots: 'all' })
    await h.settle()
    const [gate] = await h.repository.listOpenGates(h.id)
    await h.kernel.gates.resolve('acct', 'user', h.id, gate!.id, { decision: 'approve', executionPlan: gate!.payload.executionPlan! })
    await h.kernel.sessions.stop('acct', h.id, { cancelJobs: false })
    h.overview.shots.splice(0, 1, shot(1, 'v_current'), shot(2))
    const done = () => h.replica().signals.targetSettled('workflow_run', h.id + '-n1', 'succeeded')
    await Promise.all([done(), done()])
    expect(await h.runs()).toHaveLength(1)
    expect(await h.state()).toMatchObject({ paused: true, spentCredits: 10, reservedCredits: 0 })
  })

  test("A14 and A18: cancel while the first admission has committed without a job and retry an offline cancel", async () => {
    const h = await setup('auto', 'simple', 30)
    h.overview.shots.push(shot(2))
    const plan = await h.click('cancel-after-1')
    h.backend.cancellationFailures = 1
    h.backend.afterPublish = async () => {
      expect(await h.repository.listRunningJobs(h.id)).toHaveLength(0)
      await h.replica().sessions.stop('acct', h.id, { cancelJobs: true })
    }
    await h.kernel.actions.run('acct', h.id, plan)
    expect(await h.runs()).toHaveLength(1)
    expect((await h.state())?.reservedCredits).toBe(10)
    h.deps.now = () => Date.now() + 10 * 60_000
    await h.replica().maintenance.advance()
    expect(h.backend.cancellations).toEqual([h.id + '-n1', h.id + '-n1'])
    expect(await h.runs()).toHaveLength(1)
  })

  test("A15: T2 rolls back an interrupted local insertion, two workers seal the same intent once", async () => {
    const h = await setup('auto', 'simple', 30)
    h.overview.shots.push(shot(2))
    const q = await h.click('failure-2')
    h.backend.afterInsert = async key => { if (key === 'n2') throw new Error('injected rollback') }
    expect((await h.kernel.actions.run('acct', h.id, q)).status).toBe('pending')
    expect(await h.runs()).toHaveLength(1)
    expect(await h.state()).toMatchObject({ reservedCredits: 20 })
    h.backend.afterInsert = undefined
    h.deps.now = () => Date.now() + 3 * 60_000
    await Promise.all([h.replica().maintenance.advance(), h.replica().maintenance.advance()])
    expect(await h.runs()).toHaveLength(2)
    expect(await h.repository.listRunningJobs(h.id)).toHaveLength(1)
    expect((await h.kernel.actions.run('acct', h.id, q)).status).toBe('started')
    expect(await h.runs()).toHaveLength(2)
  })

  test("A15/A16: loss of publication and job insertion recover without recreating runs, early completion is picked up", async () => {
    const h = await setup()
    const q = await h.click('lost-publication')
    h.backend.afterPublish = async () => {
      h.backend.pending.set(h.id + '-n1', 'succeeded')
      await h.replica().signals.targetSettled('workflow_run', h.id + '-n1', 'succeeded')
      throw new Error('publication lost')
    }
    h.repository.insertJob = async () => { throw new Error('crash before seal') }
    expect((await h.kernel.actions.run('acct', h.id, q)).status).toBe('pending')
    expect(await h.runs()).toHaveLength(1)
    expect(await h.repository.listRunningJobs(h.id)).toHaveLength(0)
    let now = Date.now() + 3 * 60_000
    h.deps.now = () => now
    await h.replica().maintenance.advance()
    now += 3 * 60_000
    await h.replica().maintenance.advance()
    expect(await h.runs()).toHaveLength(1)
    expect(await h.state()).toMatchObject({ spentCredits: 10, reservedCredits: 0 })
    expect(await db`select id from agent_session_jobs where session_id=${h.id}`).toHaveLength(1)
    const page = () => h.kernel.actions.page('acct', 'user', h.id, q.executionPlan.planId, 0, 1)
    const settled = await page()
    await h.repository.execution.compactSettled(new Date(now + 1), 100)
    expect((await db`select body->'compacted' as compacted from agent_execution_plans where id=${q.executionPlan.planId}`)[0]?.compacted).toBe(true)
    expect(await page()).toEqual(settled)
    await h.replica().actions.run('acct', h.id, q)
    expect(await h.runs()).toHaveLength(1)
  })

  test("A17: settle individual receipts and keep the missing one reserved across deletion", async () => {
    const h = await setup('auto', 'simple', 20)
    h.overview.shots.push(shot(2))
    await h.kernel.actions.run('acct', h.id, await h.click('partial'))
    const one = h.id + '-n1', two = h.id + '-n2'
    h.backend.spent.set(one, 6)
    h.backend.unavailable.add(two)
    await h.kernel.signals.targetSettled('workflow_run', one, 'succeeded')
    expect(await h.state()).toMatchObject({ reservedCredits: 10, spentCredits: 6 })
    await h.kernel.signals.targetSettled('workflow_run', two, 'failed')
    await h.kernel.sessions.remove('acct', h.id)
    const read = async () => (await db`select reserved_credits::int held,spent_credits::int spent from agent_sessions where id=${h.id}`)[0]
    expect(await read()).toEqual({ held: 10, spent: 6 })
    h.backend.unavailable.clear()
    h.backend.spent.set(two, 2)
    h.deps.now = () => Date.now() + 10 * 60_000
    await h.replica().maintenance.advance()
    expect(await read()).toEqual({ held: 0, spent: 8 })
  })

  test("A21: stable ordinals across a plan with more than 60 targets", async () => {
    const h = await setup()
    for (let i = 2; i <= 85; i++) h.overview.shots.push(shot(i))
    const { executionPlan: plan } = await h.click('large')
    const page = (offset: number) => h.kernel.actions.page('acct', 'user', h.id, plan.planId, offset, 60)
    const first = await page(0)
    expect(first.nextOffset).toBe(60)
    h.overview.shots.reverse()
    const last = await page(first.nextOffset!)
    expect((await page(100)).items).toEqual([])
    const rows = first.items.concat(last.items)
    expect(rows.map(r => r.ordinal)).toEqual(Array.from({ length: 85 }, (_, i) => i))
    expect(last.items.at(-1)!.label).toContain('#85')
    expect(rows.reduce((n, item) => n + item.credits, 0)).toBe(plan.quote.credits!)
  })

  test('checkpoint enforces script, style and catalogue in the same model response and after a replica takes over', async () => {
    const h = await setup('checkpoint')
    const invoked: string[] = []
    h.ports.chains = {
      invoke: async (_ctx: unknown, _ws: unknown, { chain }: { chain: string }) => {
        invoked.push(chain)
        return { runId: chain }
      },
      outcome: async () => ({ status: 'succeeded', text: 'ok', styleVersion: 2 }),
    } as unknown as ProductionPorts['chains']
    const write = { request: '' }
    expect((await h.act('set_style', write)).calls?.[0]?.summary).toContain('needs something')
    expect((await h.act('extract_assets', write)).calls?.[0]?.summary).toContain('style')
    h.overview.script = { id: 'doc', version: 3, updatedAt: new Date().toISOString(), characters: 42 }
    expect((await h.act('set_style', write)).calls?.[0]?.status).toBe('awaiting_review')
    expect(invoked).toEqual([])
    const [script] = await h.repository.listOpenGates(h.id)
    expect(script?.payload.artifact).toMatchObject({ id: 'doc', version: 3 })
    // Sending a message closes the open review card immediately, without granting approval for downstream steps.
    const discussion = { threadId: h.threadId, runId: 'run_discuss', assistantMessageId: 'msg_assistant_discuss',
      trigger: { messageId: 'msg_discuss', role: 'user' as const, text: '这段节奏合适吗？', attachments: [] } }
    await (drizzle({ client: db }) as MinaDbClient).transaction(tx => h.kernel.turns.receive(discussion, tx))
    expect(await h.repository.listOpenGates(h.id)).toEqual([])
    expect((await h.repository.findGate(h.id, script!.id))?.status).toBe('superseded')
    expect((await h.act('set_style', write)).calls?.[0]).toMatchObject({ status: 'error', summary: expect.stringContaining('superseded') })
    await h.settle()
    // Only the new turn owns the task after the user message. It must still obtain approval.
    const next = await h.replica().turns.open({ ...discussion, locale: 'zh-Hans' })
    if (!next) throw new Error('Expected the discussion turn to open')
    const act = (name: string, args: Record<string, unknown>) => next.advance({ text: '', native: true, calls: [{ name, args }] })
    expect((await act('set_style', write)).calls?.[0]?.status).toBe('awaiting_review')
    const [reopenedScript] = await h.repository.listOpenGates(h.id)
    expect(reopenedScript?.id).not.toBe(script!.id)
    await h.replica().gates.resolve('acct', 'user', h.id, reopenedScript!.id, { decision: 'pass' })
    const batch = await next.advance({ text: '', native: true, calls: [
      { id: 'style', name: 'set_style', args: write }, { id: 'extract', name: 'extract_assets', args: write },
    ] })
    expect(batch.calls?.map(call => call.status)).toEqual(['started', 'waiting_dependency'])
    expect(invoked).toEqual(['style'])
    h.overview.style = { version: 2 }
    await h.replica().signals.targetSettled('chain_run', 'style', 'succeeded')
    const [style] = await h.repository.listOpenGates(h.id)
    expect(style?.payload.reviewKey).toBe('style')
    expect((await act('extract_assets', write)).calls?.[0]?.status).toBe('awaiting_review')
    expect(invoked).toEqual(['style'])
    await h.replica().gates.resolve('acct', 'user', h.id, style!.id, { decision: 'pass' })
    expect((await act('extract_assets', write)).calls?.[0]?.status).toBe('started')
    h.overview.assets.push({ ref: 'a1', name: 'A', type: 'actor', states: [{ ref: 'v1', title: 'One', images: 0 }] })
    await h.replica().signals.targetSettled('chain_run', 'assets_extract', 'succeeded')
    const [assets] = await h.repository.listOpenGates(h.id)
    expect(assets?.payload).toMatchObject({ reviewKey: 'assets', artifact: { kind: 'assets', hash: expect.any(String) } })
    expect((await act('write_storyboard', write)).calls?.[0]?.status).toBe('awaiting_review')
    expect((await act('generate_asset_images', { planId: 'img' })).calls?.[0]?.status).toBe('awaiting_review')
    expect(await h.runs()).toHaveLength(0)
    expect(invoked).toEqual(['style', 'assets_extract'])
  })

  test('an empty catalogue and a compile with no targets leave no empty review blocking the storyboard', async () => {
    const h = await setup('checkpoint')
    h.ports.chains = {
      invoke: async (_ctx: unknown, _ws: unknown, { chain }: { chain: string }) => ({ runId: chain }),
      outcome: async () => ({ status: 'succeeded', text: 'No reusable assets.' }),
    } as unknown as ProductionPorts['chains']
    h.overview.script = { id: 'doc', version: 1, updatedAt: new Date().toISOString(), characters: 42 }
    h.overview.style = { version: 1 }
    const write = { request: '' }
    for (const key of ['script', 'style']) {
      expect((await h.act('extract_assets', write)).calls?.[0]?.status).toBe('awaiting_review')
      const [gate] = await h.repository.listOpenGates(h.id)
      expect(gate?.payload.reviewKey).toBe(key)
      await h.replica().gates.resolve('acct', 'user', h.id, gate!.id, { decision: 'pass' })
    }
    expect((await h.act('extract_assets', write)).calls?.[0]?.status).toBe('started')
    await h.replica().signals.targetSettled('chain_run', 'assets_extract', 'succeeded')
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect((await h.act('write_storyboard', write)).calls?.[0]?.status).toBe('started')
    h.overview.storyboard = { id: 'board', version: 1, updatedAt: new Date().toISOString() }
    h.ports.chains.outcome = async () => ({ status: 'succeeded', text: 'Done.', document: { id: 'board', kind: 'storyboard', version: 1, characters: 42 } })
    await h.replica().signals.targetSettled('chain_run', 'storyboard', 'succeeded')
    const [board] = await h.repository.listOpenGates(h.id)
    expect(board?.payload.reviewKey).toBe('storyboard')
    await h.replica().gates.resolve('acct', 'user', h.id, board!.id, { decision: 'pass' })
    expect((await h.act('compile_shots', { ...write, scope: 'missing' })).calls?.[0]?.status).toBe('ok')
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
  })

  test('V4 read queue rollout is independent of media permissions and stable by account', () => {
    expect(watchRollout()('account')).toBeTrue()
    expect(watchRollout('{"accounts":["pilot"]}')('pilot')).toBeTrue()
    expect(watchRollout('{"accounts":["pilot"]}')('account')).toBeFalse()
    expect(watchRollout('{"percent":0}')('account')).toBeFalse()
    expect(watchRollout('{"percent":100}')('account')).toBeTrue()
    expect(() => watchRollout('{"percent":101}')).toThrow()
  })

  test('V4 watch of a room permits a disjoint person shot and another asset, but protects the watched state', async () => {
    const h = await setup('auto', 'advanced')
    h.overview.script = { id: 'doc', version: 1, updatedAt: new Date().toISOString(), characters: 100 }
    h.overview.storyboard = { id: 'board', version: 1, updatedAt: new Date().toISOString() }
    h.overview.style = { version: 1 }
    h.overview.assets = ['person', 'room'].map(name => ({ name, type: 'object', ref: name,
      states: [{ ref: name + '_state', title: 'state', images: 1 }] }))
    h.overview.shots[0]!.refs = ['person_state']
    const started: Array<{ chain: string; intent: unknown }> = []
    h.ports.chains = { ...h.ports.chains, invoke: async (_s, _w, { chain, intent }) => {
      started.push({ chain, intent })
      return { runId: chain + started.length }
    }, outcome: async () => ({ status: 'succeeded', text: 'ok' }), retry: async () => undefined }
    h.ports.editing!.resolve = async () => ({ items: [{ id: 'room_state', mediaObjectId: 'media_room' }], problems: [] })
    expect((await h.act('watch', { request: '', targets: [{ asset: 'room_state' }] })).calls?.[0]).toMatchObject({ status: 'started' })
    expect((await h.act('revise_assets', { request: '修改房间', editRefs: ['room'] })).calls?.[0]).toMatchObject({ status: 'waiting_dependency' })
    expect((await h.act('compile_shots', { scope: 'revise', shots: [h.overview.shots[0]!.id], request: '修改视频提示词' })).calls?.[0]).toMatchObject({ status: 'started' })
    expect(started.map(row => row.chain)).toEqual(['watch', 'shots_compile'])
    await h.replica().signals.targetSettled('chain_run', 'shots_compile2', 'succeeded')
    expect((await h.act('revise_assets', { request: '修改人物', editRefs: ['person'] })).calls?.[0]).toMatchObject({ status: 'started' })
    expect(started[2]).toMatchObject({ chain: 'assets_revise', intent: { kind: 'revise', assetEdits: ['person'] } })
    expect((await h.act('watch', { request: '', targets: [{ asset: 'person_state' }] })).calls?.[0]?.status).toBe('waiting_dependency')
    expect((await h.repository.listRunningJobs(h.id)).map(job => job.tool).sort()).toEqual(['revise_assets', 'watch'])
    expect((await h.state())?.wakePending).toBe(false)
    await h.replica().signals.targetSettled('chain_run', 'watch1', 'succeeded')
    expect((await h.repository.listRunningJobs(h.id)).map(job => job.tool)).toEqual(['revise_assets'])
    expect((await h.state())?.wakePending).toBe(true)
  })

  const watchRoom = { name: 'watch', args: { request: '', targets: [{ asset: 'room_state' }] } }
  const compileRoom = { name: 'compile_shots', args: { scope: 'revise', shots: ['s1'], request: '调整镜头提示词' } }
  const generateRoom = { name: 'generate_shot_videos', args: { shots: ['s1'] } }
  const roomSession = async (mode: 'auto' | 'checkpoint' = 'checkpoint') => {
    const h = await setup(mode, 'advanced')
    h.overview.script = { id: 'doc', version: 1, updatedAt: new Date().toISOString(), characters: 100 }
    h.overview.storyboard = { id: 'board', version: 1, updatedAt: new Date().toISOString() }
    h.overview.style = { version: 1 }
    h.overview.assets = [{ name: '房间', ref: 'room', type: 'object', states: [{ ref: 'room_state', title: '房间', images: 1, bound: 'img_room' }] }]
    h.overview.shots[0] = { ...shot(1), refs: ['room'], bound: [{ ref: 'room_state', media: 'media_room' }], inputDigest: 'v1' }
    const item = { id: 'room_state', mediaObjectId: 'media_room' }
    const observation = { ...item, range: [0, 1000], method: 'frames', cached: false, tokens: 1,
      result: { picture: [{ from: 0, to: 1, place: '房间', people: '无人', action: '静止', expression: '无', camera: '固定' }],
        defects: [], usable: [], sound: { speech: [], pauses: [], recognized: false }, summary: '房间缺少要求的窗户。' } }
    const invoked: string[] = []
    h.ports.chains = { ...h.ports.chains,
      invoke: async (_s, _w, { chain }) => { invoked.push(chain); return { runId: chain + invoked.length } },
      outcome: async (_c, id) => id.startsWith('watch')
        ? { status: 'succeeded', text: JSON.stringify({ observations: [observation] }), media: [item] }
        : { status: 'succeeded', text: 'saved' }, retry: async () => undefined }
    h.ports.editing!.resolve = async () => ({ items: [item], problems: [] })
    h.ports.editing!.record = async () => {}
    const gates = () => h.repository.listOpenGates(h.id)
    const pass = (id: string) => h.replica().gates.resolve('acct', 'user', h.id, id, { decision: 'pass' })
    const watch = () => h.act(watchRoom.name, watchRoom.args)
    const compile = () => h.act(compileRoom.name, compileRoom.args)
    const done = (id: string) => h.replica().signals.targetSettled('chain_run', id, 'succeeded')
    const panel = (key: string) => h.replica().actions.estimate('acct', h.id,
      { tool: generateRoom.name, args: generateRoom.args, clientRequestId: key })
    const read = async (budget?: number) => {
      const step = (await h.turn.prepareStep!())!
      const entries = await h.turn.entries(budget ? { budget } : undefined)
      return { entries, reply: (calls: { name: string; args: unknown }[]) =>
        h.turn.advance({ stepId: step.stepId, text: '处理当前素材', native: true, calls }) }
    }
    if (mode !== 'auto') for (const key of ['script', 'storyboard', 'style', 'assets', 'images']) {
      if (key === 'script') await h.act('extract_assets', { request: '' })
      else await compile()
      const [gate] = await gates()
      expect(gate?.payload.reviewKey).toBe(key)
      await pass(gate!.id)
    }
    return { ...h, invoked, gates, pass, watch, compile, done, panel, read }
  }

  test('watch before compilation blocks the model, direct panel and replies based on an earlier read until a fresh decision', async () => {
    const h = await roomSession()
    expect((await h.watch()).calls?.[0]?.status).toBe('started')
    expect((await h.compile()).calls?.[0]?.status).toBe('waiting_dependency')
    const direct = { tool: compileRoom.name, args: compileRoom.args, clientRequestId: 'direct-compile-room' }
    expect(await h.replica().actions.run('acct', h.id, direct)).toMatchObject({ status: 'error', code: 'busy' })
    expect(await h.panel('while-watching')).toMatchObject({ refusalCode: 'busy' })
    const stale = await h.read()
    await h.done('watch1')
    expect((await stale.reply([compileRoom])).calls?.[0]?.status).toBe('waiting_dependency')
    expect(await h.panel('after-watch')).toMatchObject({ refusalCode: 'busy' })
    expect(await h.gates()).toHaveLength(0)
    expect(h.invoked).toEqual(['watch'])
    const next = await h.read()
    expect(JSON.stringify(next.entries)).toContain('房间缺少要求的窗户')
    expect(await h.panel('during-assessment')).toMatchObject({ refusalCode: 'busy' })
    expect((await next.reply([compileRoom])).calls?.[0]?.status).toBe('started')
    expect(h.invoked).toEqual(['watch', 'shots_compile'])
    await h.done('shots_compile2')
    expect((await h.gates()).map(g => g.payload.reviewKey)).toEqual(['compilation'])
    expect(await h.runs()).toHaveLength(0)
  })

  test('a same-step look takes precedence over a related compilation or video proposal in either call order', async () => {
    for (const calls of [[compileRoom, watchRoom], [watchRoom, compileRoom], [generateRoom, watchRoom], [watchRoom, generateRoom]]) {
      const h = await roomSession('auto')
      const result = await (await h.read()).reply(calls)
      expect(result.calls?.map(row => row.status)).toEqual(calls.map(c => c === watchRoom ? 'started' : 'waiting_dependency'))
      expect(h.invoked).toEqual(['watch'])
      expect(await h.gates()).toHaveLength(0)
      expect(h.quoted).toEqual([])
    }
  })

  test('the gap between claiming a watch and inserting its job is protected from another replica', async () => {
    const h = await roomSession('auto')
    const invoke = h.ports.chains.invoke
    let ready!: () => void, release!: () => void
    const claimed = new Promise<void>(resolve => { ready = resolve })
    const hold = new Promise<void>(resolve => { release = resolve })
    h.ports.chains.invoke = async (...args) => {
      if (args[2].chain === 'watch') { ready(); await hold }
      return invoke(...args)
    }
    const direct = { tool: compileRoom.name, args: compileRoom.args, clientRequestId: 'claim-race' }
    const watch = h.watch()
    await claimed
    try {
      expect(await h.repository.listRunningJobs(h.id)).toHaveLength(0)
      expect(await h.replica().actions.run('acct', h.id, direct)).toMatchObject({ status: 'error', code: 'busy' })
      expect(await h.panel('claim-race-video')).toMatchObject({ refusalCode: 'busy' })
      expect(await h.gates()).toHaveLength(0)
      expect(h.invoked).toEqual([])
    } finally { release(); await watch }
    expect(h.invoked).toEqual(['watch'])
    expect((await h.state())?.reservedCredits).toBe(0)
    await h.done('watch1')
    await (await h.read()).reply([])
    expect(await h.replica().actions.run('acct', h.id, direct)).toMatchObject({ status: 'started' })
    expect(h.invoked).toEqual(['watch', 'shots_compile'])
  })

  test('a video proposal that began before a watch is rechecked after preparation', async () => {
    const h = await roomSession('auto')
    h.backend.afterQuote = async () => { expect((await h.watch()).calls?.[0]?.status).toBe('started') }
    expect((await h.panel('start-during-quote')).refusalCode).toBe('busy')
    expect(await h.gates()).toHaveLength(0)
    expect(await h.runs()).toHaveLength(0)
  })

  test('a decision to recompile protects the old node before claim and before job registration', async () => {
    for (const stage of ['preflight', 'invocation']) {
      const h = await roomSession('auto')
      await h.watch()
      await h.done('watch1')
      const response = await h.read()
      let entered!: () => void, release!: () => void
      const paused = new Promise<void>(resolve => { entered = resolve })
      const hold = new Promise<void>(resolve => { release = resolve })
      if (stage === 'preflight') {
        const original = h.ports.reader.overview
        h.ports.reader.overview = async (...args) => {
          h.ports.reader.overview = original
          entered()
          await hold
          return original(...args)
        }
      } else {
        const original = h.ports.chains.invoke
        h.ports.chains.invoke = async (...args) => { entered(); await hold; return original(...args) }
      }
      const running = response.reply([compileRoom])
      try {
        await Promise.race([paused, running])
        expect(await h.repository.listRunningJobs(h.id)).toHaveLength(0)
        expect((await h.panel('during-recompile')).refusalCode).toBe('busy')
        expect(await h.gates()).toHaveLength(0)
        expect(await h.runs()).toHaveLength(0)
      } finally { release() }
      expect((await running).calls?.[0]?.status).toBe('started')
      await h.done('shots_compile2')
      expect((await h.panel('after-recompile')).executionPlan?.generation).toBeDefined()
    }
  })

  test('a failed viewing cannot silently release sibling work or make the session wait forever', async () => {
    const h = await roomSession('auto')
    const resolve = h.ports.editing!.resolve
    h.ports.editing!.resolve = async () => ({ items: [], problems: ['Image unavailable.'] })
    const immediate = await (await h.read()).reply([watchRoom, compileRoom])
    expect(immediate.calls?.map(row => row.status)).toEqual(['error', 'waiting_dependency'])
    expect(immediate.continue).toBeTrue()
    expect((await h.panel('failure-before-registration')).refusalCode).toBe('busy')
    h.ports.editing!.resolve = resolve
    h.ports.chains.outcome = async () => ({ status: 'failed', text: '', error: 'Failed to load the image.' })
    expect((await (await h.read()).reply([watchRoom])).calls?.[0]?.status).toBe('started')
    await h.replica().signals.targetSettled('chain_run', 'watch1', 'failed')
    expect((await h.panel('after-failure')).refusalCode).toBe('busy')
    const next = await h.read()
    expect(JSON.stringify(next.entries)).toContain('Failed to load the image.')
    expect((await next.reply([compileRoom])).calls?.[0]?.status).toBe('started')
    expect(h.invoked).toEqual(['watch', 'shots_compile'])
  })

  test('one read cannot release a later observation, including a result from another worker', async () => {
    const h = await roomSession('auto')
    await h.watch()
    await h.watch()
    await h.done('watch1')
    const old = await h.read()
    await h.done('watch2')
    expect((await old.reply([generateRoom])).calls?.[0]?.status).toBe('waiting_dependency')
    expect((await h.panel('second-notice-unseen')).refusalCode).toBe('busy')
    expect((await (await h.read()).reply([generateRoom])).calls?.[0]?.status).toBe('awaiting_approval')
    expect(await h.gates()).toHaveLength(1)
    expect(await h.runs()).toHaveLength(0)
  })

  test('asking for the full observation is still investigation and cannot release a separate panel', async () => {
    const h = await roomSession('auto')
    const watch = await h.watch()
    await h.done('watch1')
    const read = { name: 'read_result', args: { callId: watch.calls![0]!.id } }
    expect((await (await h.read()).reply([read])).calls?.[0]?.status).toBe('ok')
    expect((await h.panel('during-read-back')).refusalCode).toBe('busy')
    expect(await h.gates()).toHaveLength(0)
    expect((await (await h.read()).reply([compileRoom])).calls?.[0]?.status).toBe('started')
  })

  test('a follow-up during this task cannot bypass a running or unread observation', async () => {
    for (const finished of [false, true]) {
      const h = await roomSession('auto')
      await h.watch()
      if (finished) await h.done('watch1')
      const next = { threadId: h.threadId, runId: 'next-' + h.id, assistantMessageId: 'answer-' + h.id,
        trigger: { messageId: 'continue-' + h.id, role: 'user' as const, text: '留意房间的窗户。', attachments: [] } }
      await (drizzle({ client: db }) as MinaDbClient).transaction(tx => h.kernel.turns.receive(next, tx))
      await h.settle()
      const active = (await h.replica().turns.open({ ...next, locale: 'zh-Hans' }))!
      expect((await h.panel('during-followup')).refusalCode).toBe('busy')
      if (!finished) await h.done('watch1')
      expect((await h.panel('awaiting-followup')).refusalCode).toBe('busy')
      const step = (await active.prepareStep!())!
      expect(JSON.stringify(await active.entries())).toContain('房间缺少要求的窗户')
      const reply = await active.advance({ stepId: step.stepId, text: '处理补充要求', native: true, calls: [compileRoom] })
      expect(reply.calls?.[0]?.status).toBe('started')
      expect(await h.gates()).toHaveLength(0)
    }
  })

  test('pending observations survive a handoff and pressure from unrelated results without duplicating the notices', async () => {
    const h = await roomSession('auto')
    await h.watch()
    await h.done('watch1')
    const seq = (await h.items()).at(-1)!.seq
    await h.repository.updateSession(h.id, { summary: '先前进度。', summaryThroughSeq: seq })
    await h.watch()
    await h.done('watch2')
    await h.repository.appendItems({ id: h.id, accountId: 'acct' }, Array.from({ length: 18 }, () => ({
      kind: 'notice' as const, payload: { text: '无关的执行进度。'.repeat(256) },
    })))
    const decision = await h.read(4096)
    expect(JSON.stringify(decision.entries).match(/房间缺少要求的窗户/g)).toHaveLength(2)
    expect((await h.panel('after-handoff')).refusalCode).toBe('busy')
    expect((await decision.reply([compileRoom])).calls?.[0]?.status).toBe('started')
  })

  test('a replacement goal with the same objective id does not inherit the old viewing decision', async () => {
    const h = await roomSession('auto')
    await h.watch()
    await h.done('watch1')
    const prior = (await h.objective())!
    await h.kernel.sessions.update('acct', h.id, { workGoal: '按新要求只调整分镜节点' })
    expect(await h.objective()).toMatchObject({ id: prior.id, revision: prior.revision + 1 })
    expect(await h.replica().actions.run('acct', h.id, { tool: compileRoom.name, args: compileRoom.args,
      clientRequestId: 'new-objective-compile' })).toMatchObject({ status: 'started' })
    expect(h.invoked).toEqual(['watch', 'shots_compile'])
  })

  test('a small window pages through simultaneous results before releasing dependent work', async () => {
    const h = await roomSession('auto')
    for (let i = 1; i <= 4; i++) await h.watch()
    for (let i = 1; i <= 4; i++) await h.done('watch' + i)
    const seen = new Set<string>()
    for (let i = 0; i < 4; i++) {
      const response = await h.read(640)
      const shown = JSON.stringify(response.entries).match(/Background work finished: watch \([^)]+\)/g) ?? []
      expect(shown.length).toBeGreaterThan(0)
      shown.forEach(item => seen.add(item))
      const next = await response.reply([compileRoom])
      if (seen.size === 4) {
        expect(next.calls?.[0]?.status).toBe('started')
        break
      }
      expect(next.calls?.[0]?.status).toBe('waiting_dependency')
      expect(next.continue).toBeTrue()
      expect((await h.panel('partial-context')).refusalCode).toBe('busy')
    }
    expect(seen.size).toBe(4)
    expect(h.invoked).toEqual(['watch', 'watch', 'watch', 'watch', 'shots_compile'])
  })

  test('after finding a defect the agent can revise the input without releasing the earlier draft for review or payment', async () => {
    const h = await roomSession()
    await h.compile()
    await h.watch()
    await h.done('shots_compile1')
    await h.done('watch2')
    const fix = { name: 'revise_assets', args: { request: '修订房间', editRefs: ['room'] } }
    expect((await (await h.read()).reply([fix])).calls?.[0]?.status).toBe('started')
    expect(await h.gates()).toHaveLength(0)
    expect((await h.panel('during-fix')).refusalCode).toBe('busy')
    h.overview.assets[0]!.sourceDigest = 'with-window'
    await h.done('assets_revise3')
    expect(await h.gates()).toHaveLength(0)
    await (await h.read()).reply([])
    expect((await h.gates()).map(g => g.payload.reviewKey)).toEqual(['assets'])
    expect(await h.runs()).toHaveLength(0)
  })

  test('a compilation already running stays a draft until both results have informed a decision, in either completion order', async () => {
    for (const watchFirst of [false, true]) {
      const h = await roomSession()
      expect((await h.compile()).calls?.[0]?.status).toBe('started')
      expect((await h.watch()).calls?.[0]?.status).toBe('started')
      h.overview.shots[0]!.inputDigest = 'v2'
      await h.done(watchFirst ? 'watch2' : 'shots_compile1')
      expect(await h.gates()).toHaveLength(0)
      if (watchFirst) await (await h.read()).reply([])
      await h.done(watchFirst ? 'shots_compile1' : 'watch2')
      expect(await h.gates()).toHaveLength(0)
      expect((await h.panel('before-judgment')).refusalCode).toBe('busy')
      expect((await h.state())?.wakePending).toBeTrue()
      const response = await h.read()
      expect(JSON.stringify(response.entries)).toContain('房间缺少要求的窗户')
      await response.reply([])
      const [review] = await h.gates()
      expect(review?.payload.reviewKey).toBe('compilation')
      await h.pass(review!.id)
      expect((await h.panel('after-judgment')).executionPlan?.generation).toBeDefined()
      expect(await h.runs()).toHaveLength(0)
    }
  })

  test('a pending observation retires a stale compilation card and an uncommitted video authorization across replicas', async () => {
    const h = await roomSession()
    await h.compile()
    await h.done('shots_compile1')
    const [review] = await h.gates()
    expect(review?.payload.reviewKey).toBe('compilation')
    expect((await h.watch()).calls?.[0]?.status).toBe('started')
    expect(await h.gates()).toHaveLength(0)
    await expect(h.pass(review!.id)).rejects.toMatchObject({ code: 'AGENT_GATE_SETTLED' })
    await h.done('watch2')
    await (await h.read()).reply([generateRoom])
    const [fresh] = await h.gates()
    expect(fresh?.payload.reviewKey).toBe('compilation')
    await h.pass(fresh!.id)
    const other = await roomSession('auto')
    const old = await other.click('old-approval')
    const [approval] = await other.gates()
    expect((await other.watch()).calls?.[0]?.status).toBe('started')
    expect(await other.gates()).toHaveLength(0)
    await expect(other.replica().gates.resolve('acct', 'user', other.id, approval!.id, { decision: 'approve',
      executionPlan: old.executionPlan })).rejects.toMatchObject({ code: 'AGENT_GATE_SETTLED' })
    await expect(other.replica().actions.run('acct', other.id, old)).rejects.toMatchObject({ code: 'AGENT_PLAN_CHANGED' })
    expect(await other.runs()).toHaveLength(0)
    expect((await other.state())?.reservedCredits).toBe(0)
  })

  test('auto mode rejects a reply that saw the observation but missed the finished draft', async () => {
    const h = await roomSession('auto')
    await h.compile()
    await h.watch()
    await h.done('watch2')
    const beforeDraft = await h.read()
    h.overview.shots[0]!.inputDigest = 'v2'
    await h.done('shots_compile1')
    expect((await beforeDraft.reply([generateRoom])).calls?.[0]?.status).toBe('waiting_dependency')
    expect(await h.gates()).toHaveLength(0)
    expect((await h.panel('missed-draft')).refusalCode).toBe('busy')
    const afterDraft = await h.read()
    expect(JSON.stringify(afterDraft.entries)).toContain('房间缺少要求的窗户')
    expect((await afterDraft.reply([generateRoom])).calls?.[0]?.status).toBe('awaiting_approval')
    expect(await h.runs()).toHaveLength(0)
  })

  test('a withdrawn compilation card returns only after assessment and never inherits the video selection', async () => {
    const h = await roomSession()
    expect((await h.panel('first-selection')).refusalCode).toBe('review_required')
    const [old] = await h.gates()
    expect(old?.payload.reviewKey).toBe('compilation')
    await h.watch()
    expect(await h.gates()).toHaveLength(0)
    expect((await h.state())?.workspaces.production?.generationSelection).toBeUndefined()
    await h.done('watch1')
    const decision = await h.read()
    expect(await h.gates()).toHaveLength(0)
    await decision.reply([])
    const [fresh] = await h.gates()
    expect(fresh?.payload.reviewKey).toBe('compilation')
    expect(fresh?.id).not.toBe(old?.id)
    await h.pass(fresh!.id)
    expect(await h.gates()).toHaveLength(0)
    expect(await h.runs()).toHaveLength(0)
  })

  test('a later observation leaves an already accepted video and its unique receipt alone', async () => {
    const h = await roomSession('auto')
    const accepted = await h.click('already-accepted')
    await h.kernel.actions.run('acct', h.id, accepted)
    expect((await h.watch()).calls?.[0]?.status).toBe('started')
    await h.done('watch1')
    await h.replica().actions.run('acct', h.id, accepted)
    expect(await h.runs()).toHaveLength(1)
    expect(h.submitted).toEqual([['n1']])
    expect(h.backend.cancellations).toEqual([])
  })

  test('V4 slow model response cannot revive a decision opened and resolved on a second page', async () => {
    const h = await setup('checkpoint')
    const offer = (await h.turn.prepareStep!())!
    await h.turn.entries()
    const request = await h.click('other-page')
    const [approval] = await h.repository.listOpenGates(h.id)
    await h.replica().gates.resolve('acct', 'user', h.id, approval!.id, { decision: 'approve', executionPlan: request.executionPlan })
    const late = await h.turn.advance({ stepId: offer.stepId, text: '仍在等待确认', native: true,
      calls: [{ name: 'generate_shot_videos', args: { shots: 'all' } }] })
    expect(late).toMatchObject({ superseded: true, continue: false })
    expect((await h.items()).find(item => item.refId === offer.stepId)?.payload).toMatchObject({ text: '', superseded: true })
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect(await h.runs()).toHaveLength(1)
  })

  const acceptedCatalogue = async () => {
    const h = await setup('checkpoint')
    h.overview.script = { id: 'doc', version: 5, updatedAt: new Date().toISOString(), characters: 42 }
    h.overview.style = { version: 3 }
    const subject = { name: '布景', type: 'object', ref: 'room', sourceDigest: 'original',
      states: [{ ref: 'room_state', title: '初始', images: 0 }] }
    h.overview.assets.push(subject)
    let serial = 0
    h.ports.chains = { ...h.ports.chains,
      invoke: async () => ({ runId: 'fix-' + ++serial }),
      retry: async () => undefined,
      outcome: async () => ({ status: 'succeeded', text: 'saved' }),
    }
    for (const key of ['script', 'style', 'assets']) {
      await h.act('write_storyboard', { request: '' })
      const [review] = await h.repository.listOpenGates(h.id)
      expect(review?.payload.reviewKey).toBe(key)
      await h.replica().gates.resolve('acct', 'user', h.id, review!.id, { decision: 'pass' })
    }
    const revise = () => h.act('revise_assets', { request: '修改布景描述', editRefs: ['room'] })
    const written = async (text: string) => {
      subject.sourceDigest = text
      await h.replica().signals.targetSettled('chain_run', 'fix-' + serial, 'succeeded')
    }
    return { h, revise, written, subject }
  }

  for (const askFirst of [true, false]) test('a visual question and dependent storyboard cannot race in one reply, ask first=' + askFirst, async () => {
    const { h } = await acceptedCatalogue()
    const write = { name: 'write_storyboard', args: { request: '', visualImpact: 'independent' } }
    const ask = { name: 'decide_visual_inputs', args: { action: 'ask', scope: 'storyboard', refs: ['room'],
      question: '房间没有参考图，布局可能无法保持一致。如何处理？' } }
    const batch = await h.turn.advance({ text: '', native: true, calls: askFirst ? [ask, write] : [write, ask] })
    expect(batch.calls?.find(call => call.name === write.name)?.status).toBe('waiting_dependency')
    expect(batch.calls?.find(call => call.name === ask.name)?.status).toBe('awaiting_answer')
    expect(batch.continue).toBe(false)
    const gates = await h.repository.listOpenGates(h.id)
    expect(gates).toHaveLength(1)
    expect(gates[0]?.payload.options?.map(option => option.id)).toEqual(['generate', 'upload', 'ignore'])
    expect(await h.repository.listRunningJobs(h.id)).toHaveLength(0)
    await h.replica().gates.resolve('acct', 'user', h.id, gates[0]!.id, { decision: 'answer', optionId: 'ignore' })
    expect((await h.act('write_storyboard', { request: '' })).calls?.[0]?.status).toBe('started')
    expect(h.submitted).toEqual([])
    expect((await h.state())?.workspaces.production?.state).toMatchObject({ visuals: {
      choices: [{ scope: 'storyboard', ref: 'room_state', decision: 'ignore', evidence: { gate: gates[0]!.id } }],
    } })
  })

  test('a wake can cite the latest text for this task but not after the goal is changed in place', async () => {
    const h = await setup()
    const latest = async () => decisionScope(h.deps, (await h.state())!, h.pack.tools.find(tool => tool.name === 'decide_visual_inputs')!,
      'check', 'worker', 'wake', h.pack.key).latestInput!()
    expect((await latest())?.id).toBe('user_' + h.id)
    await h.kernel.sessions.update('acct', h.id, { workGoal: '改成只调整房间的主图' })
    expect(await latest()).toBeUndefined()
  })

  test('a closed visual gap invalidates the old question before its answer can be used', async () => {
    const { h, subject } = await acceptedCatalogue()
    await h.act('decide_visual_inputs', { action: 'ask', scope: 'objective', refs: ['room_state'], question: '房间布局缺少依据，是否补图？' })
    const [question] = await h.repository.listOpenGates(h.id)
    subject.states[0]!.images = 1
    await expect(h.replica().gates.resolve('acct', 'user', h.id, question!.id, { decision: 'answer', optionId: 'ignore' }))
      .rejects.toMatchObject({ code: 'AGENT_QUESTION_CHANGED' })
    expect((await h.repository.findGate(h.id, question!.id))?.status).toBe('superseded')
    expect((await h.state())?.workspaces.production?.state).toBeUndefined()
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect(h.submitted).toEqual([])
  })

  test('a button choice cannot be reversed with an older user quote, but a later message can change it', async () => {
    const { h } = await acceptedCatalogue()
    const args = { scope: 'objective', refs: ['room'] }
    await h.act('decide_visual_inputs', { ...args, action: 'ask', question: '房间布局缺少依据，是否补图？' })
    const [question] = await h.repository.listOpenGates(h.id)
    await h.replica().gates.resolve('acct', 'user', h.id, question!.id, { decision: 'answer', optionId: 'ignore' })
    const stale = await h.act('decide_visual_inputs', { ...args, action: 'generate', quote: '根据当前分镜做一条成片' })
    expect(stale.calls?.[0]?.status).toBe('error')
    expect((await h.state())?.workspaces.production?.state).toMatchObject({ visuals: { choices: [{ decision: 'ignore' }] } })
    const text = '我改主意了，房间还是让 AI 出图。'
    await h.repository.appendItems({ id: h.id, accountId: 'acct' }, [{ kind: 'user', refId: 'later', runId: h.runId, payload: { text } }])
    const changed = await h.act('decide_visual_inputs', { ...args, action: 'generate', quote: text })
    expect(changed.calls?.[0]?.status).toBe('ok')
    expect((await h.state())?.workspaces.production?.state).toMatchObject({ visuals: { choices: [{ decision: 'generate' }] } })
    expect(h.submitted).toEqual([])
  })

  test('explicit use of a supplied primary survives a fresh read without a second review or generation', async () => {
    const { h, subject } = await acceptedCatalogue()
    const text = '这张图原样做布景的主图。'
    const attachment = { handle: 'message:0', kind: 'image' as const, name: '布景.png' }
    h.deps.materials = { read: async () => undefined, describe: async () => ({ ...attachment, ref: 'media' }) }
    await h.repository.appendItems({ id: h.id, accountId: 'acct' }, [{ kind: 'user', refId: 'message', runId: h.runId,
      payload: { text, objectiveId: (await h.state())!.activeObjectiveId, attachments: [attachment] } }])
    h.ports.assets = { ...h.ports.assets, useImage: async (session, _workspace, input) => {
      expect(input).toEqual({ asset: 'room_state', imageRef: 'media' })
      await session.commit!(async () => Object.assign(subject.states[0]!, { images: 1, supplied: true, bound: 'photo',
        selection: 'primary', pictures: [{ ref: 'photo', hash: 'image' }] }))
      return { assetRef: 'room', assetName: '布景', stateRef: 'room_state', selection: 'primary', picture: 'image', created: false }
    } }
    const bound = await h.act('use_attached_image', { attachment: attachment.handle, asset: 'room_state', useQuote: text })
    expect(bound.calls?.[0]?.status).toBe('ok')
    expect((await h.state())?.workspaces.production?.state).toMatchObject({ visuals: { adoptions: [
      { ref: 'room_state', attachment: attachment.handle, message: 'message', selection: 'primary', picture: 'image' },
    ] } })
    expect((await h.act('write_storyboard', { request: '' })).calls?.[0]?.status).toBe('started')
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect(h.submitted).toEqual([])
  })

  test('asking for AI images does not spend or substitute a user decision when a personal key is configured', async () => {
    const { h } = await acceptedCatalogue()
    h.backend.payer = 'byok'
    h.ports.canvas.prepareAssetRuns = async (session, workspace) => ({ title: '参考图', summary: '房间 1 张', timeoutMs: 60_000,
      targets: await h.ports.canvas.prepareRuns!(session, workspace, ['image']) })
    const noDecision = await h.act('write_storyboard', { request: '' })
    expect(noDecision.calls?.[0]?.summary).toContain('room_state')
    expect(noDecision.calls?.[0]?.status).toBe('needs_assessment')
    expect(noDecision.continue).toBe(true)
    expect(await h.repository.listRunningJobs(h.id)).toHaveLength(0)
    await h.act('decide_visual_inputs', { action: 'ask', scope: 'objective', refs: ['room_state'], question: '房间布局缺少依据，是否补图？' })
    const [question] = await h.repository.listOpenGates(h.id)
    await h.replica().gates.resolve('acct', 'user', h.id, question!.id, { decision: 'answer', optionId: 'generate' })
    expect(h.quoted).toHaveLength(0)
    expect((await h.act('write_storyboard', { request: '', visualImpact: 'independent' })).calls?.[0]?.summary).toContain('room_state (generate)')
    expect((await h.act('generate_asset_images', {})).calls?.[0]?.status).toBe('awaiting_approval')
    const [approval] = await h.repository.listOpenGates(h.id)
    expect(approval).toMatchObject({ kind: 'approval', tool: 'generate_asset_images', estimateCredits: 0 })
    expect(h.submitted).toEqual([])
    await h.replica().gates.resolve('acct', 'user', h.id, approval!.id, { decision: 'reject' })
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect(h.submitted).toEqual([])
    expect((await h.state())?.workspaces.production?.state).toMatchObject({ visuals: { choices: [{ decision: 'generate' }] } })
  })

  test('V4 reverting a draft within one feedback returns to the accepted baseline and opens no review', async () => {
    const { h, revise, written } = await acceptedCatalogue()
    await revise()
    await written('updated')
    expect((await h.state())?.workspaces.production?.reviewBatch?.key).toBe('assets')
    await revise()
    await written('original')
    expect((await h.state())?.workspaces.production?.reviewBatch).toBeUndefined()
    await h.turn.advance({ text: '已恢复。', native: true, calls: [] })
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect(await h.runs()).toHaveLength(0)
  })

  test('V4 a late finish cannot consume unseen corrections and a failed follow-up keeps the saved work for review', async () => {
    const { h, revise, written } = await acceptedCatalogue()
    await revise()
    const offer = (await h.turn.prepareStep!())!
    await h.turn.entries()
    await written('saved')
    const stale = await h.turn.advance({ stepId: offer.stepId, text: '', native: true, calls: [
      { name: 'finish_work', args: { summary: '已完成', artifactRefs: ['production:assets'], unmet: [] } },
    ] })
    expect(stale.calls?.[0]?.status).toBe('waiting_dependency')
    expect((await h.objective())?.status).not.toBe('completed')
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    const followUp = (await h.turn.prepareStep!())!
    await h.turn.entries()
    const second = await h.turn.advance({ stepId: followUp.stepId, text: '', native: true, calls: [
      { name: 'revise_assets', args: { request: '修改布景颜色', editRefs: ['room'] } },
    ] })
    expect(second.calls?.[0]).toMatchObject({ status: 'started' })
    h.ports.chains.outcome = async () => ({ status: 'failed', text: 'second correction failed' })
    await h.replica().signals.targetSettled('chain_run', 'fix-2', 'failed')
    const delivery = (await h.turn.prepareStep!())!
    await h.turn.entries()
    await h.turn.advance({ stepId: delivery.stepId, text: '第一项已保存，第二项待处理。', native: true, calls: [] })
    const reviews = await h.repository.listOpenGates(h.id)
    expect(reviews).toHaveLength(1)
    expect(reviews[0]?.payload).toMatchObject({ reviewKey: 'assets', changes: { total: 1 } })
    expect(await h.runs()).toHaveLength(0)
  })

  test('V4 a new collaborator change replaces the pending diff with the actual current version', async () => {
    const { h, revise, written, subject } = await acceptedCatalogue()
    await revise()
    await written('draft')
    const old = (await h.state())?.workspaces.production?.reviewBatch?.subject.hash
    subject.sourceDigest = 'collaborator'
    await h.turn.advance({ text: '当前版本', native: true, calls: [] })
    const [review] = await h.repository.listOpenGates(h.id)
    expect(review?.payload.reviewKey).toBe('assets')
    expect(review?.payload.artifact?.hash).not.toEqual(old)
    expect(review?.payload.changes).toBeUndefined()
    await h.replica().gates.resolve('acct', 'user', h.id, review!.id, { decision: 'pass' })
    expect((await h.state())?.workspaces.production?.reviewBatch).toBeUndefined()
  })

  test('V4 text-only feedback renews the catalogue review without renewing the unchanged image review', async () => {
    const h = await setup('checkpoint')
    h.overview.script = { id: 'doc', version: 1, updatedAt: new Date().toISOString(), characters: 42 }
    h.overview.style = { version: 1 }
    const asset = { name: '房间', type: 'object', ref: 'room', sourceDigest: 'first', mediaDigest: 'same',
      states: [{ ref: 'room_state', title: '房间', images: 1 }] }
    h.overview.assets.push(asset)
    h.ports.chains = { ...h.ports.chains,
      invoke: async (_ctx, _ws, { chain }) => ({ runId: chain }),
      outcome: async () => ({ status: 'succeeded', text: 'changed' }),
    }
    const write = () => h.act('write_storyboard', { request: '' })
    const accept = async (key: string) => {
      const open = await h.repository.listOpenGates(h.id)
      expect(open.map(gate => gate.payload.reviewKey)).toEqual([key])
      await h.replica().gates.resolve('acct', 'user', h.id, open[0]!.id, { decision: 'pass' })
    }
    for (const key of ['script', 'style', 'assets', 'images']) {
      expect((await write()).calls?.[0]?.status).toBe('awaiting_review')
      await accept(key)
    }
    expect((await h.act('revise_assets', { request: '仅调整文字', editRefs: ['room'] })).calls?.[0]?.status).toBe('started')
    asset.sourceDigest = 'corrected'
    await h.replica().signals.targetSettled('chain_run', 'assets_revise', 'succeeded')
    await h.turn.advance({ text: '调整完成。', native: true, calls: [] })
    await accept('assets')
    expect((await write()).calls?.[0]?.status).toBe('started')
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(0)
    expect(await h.runs()).toHaveLength(0)
  })

  test('V4 two revisions in one request yield one diff, an independent redraw and one result review', async () => {
    const h = await setup('checkpoint', 'advanced', 30)
    h.overview.script = { id: 'doc', version: 3, updatedAt: new Date().toISOString(), characters: 42 }
    h.overview.style = { version: 2 }
    h.overview.assets = ['主角', '第一间屋', '道具'].map((name, i) => ({ name, type: 'object', ref: 'a' + i,
      sourceDigest: 'before', states: [{ ref: 'v' + i, title: '状态', images: 1 }] }))
    let invoked = 0
    h.ports.chains = {
      invoke: async () => ({ runId: 'revision-' + ++invoked }),
      outcome: async () => ({ status: 'succeeded', text: 'changed', assetChanges: { summary: 'modified', refs: ['v' + (invoked - 1)] } }),
    } as unknown as ProductionPorts['chains']
    const generate = () => h.act('generate_asset_images', { planId: 'updated', regenerate: ['v0', 'v1'] })
    const gates = () => h.repository.listOpenGates(h.id)
    const accept = async (key: string) => {
      const items = await gates()
      expect(items).toHaveLength(1)
      expect(items[0]!.payload.reviewKey).toBe(key)
      await h.replica().gates.resolve('acct', 'user', h.id, items[0]!.id, { decision: 'pass' })
    }
    for (const key of ['script', 'style', 'assets']) {
      expect((await generate()).calls?.[0]?.status).toBe('awaiting_review')
      await accept(key)
    }
    for (const i of [0, 1]) {
      const args = { request: '主角和第一间屋都需要修改', instruction: '修改' + h.overview.assets[i]!.name }
      expect((await h.act('revise_assets', args)).calls?.[0]).toMatchObject({ status: 'started' })
      h.overview.assets[i]!.sourceDigest = 'after'
      await h.replica().signals.targetSettled('chain_run', 'revision-' + invoked, 'succeeded')
      expect(await gates()).toHaveLength(0)
    }
    const reply = await h.turn.advance({ text: '两项已修改。', native: true, calls: [] })
    expect(reply.continue).toBeFalse()
    expect((await gates())[0]?.payload).toMatchObject({ reviewKey: 'assets', changes: { unchanged: 1, items: [
      { ref: 'a0', type: 'modified', label: '主角' }, { ref: 'a1', type: 'modified', label: '第一间屋' },
    ] }, artifact: { refs: ['v0', 'v1'] } })
    await accept('assets')
    expect(h.submitted).toEqual([])
    h.ports.canvas.prepareAssetRuns = async (session, workspace) => ({ title: '参考图', summary: '主角、第一间屋', timeoutMs: 60_000,
      targets: await h.ports.canvas.prepareRuns!(session, workspace, ['asset1', 'asset2']) })
    h.ports.canvas.imageBindings = async () => ['主角', '第一间屋'].map((asset, index) => ({ ref: 'v' + index, asset, state: '状态', status: 'done' as const }))
    expect((await generate()).calls?.[0]?.status).toBe('awaiting_approval')
    const [paid] = await gates()
    expect(paid?.payload.executionPlan?.generation).toMatchObject({ kind: 'image', count: 2, redraw: true })
    expect(h.submitted).toEqual([])
    await h.replica().gates.resolve('acct', 'user', h.id, paid!.id, { decision: 'approve', executionPlan: paid!.payload.executionPlan! })
    expect(h.submitted.flat()).toEqual(['asset1', 'asset2'])
    for (const [i, asset] of h.overview.assets.slice(0, 2).entries()) {
      asset.mediaDigest = 'replaced'
      await h.replica().signals.targetSettled('workflow_run', h.id + '-asset' + (i + 1), 'succeeded')
    }
    await accept('images')
    expect(await gates()).toHaveLength(0)
  })

  test('reference images have a catalogue decision, a priced authorization and a versioned result review', async () => {
    const h = await setup('checkpoint')
    h.overview.assets.push({ ref: 'a1', name: '甲', type: 'character', sourceDigest: 'one',
      states: [{ ref: 'v1', title: '默认', images: 0 }] })
    h.ports.canvas.prepareAssetRuns = async (session, workspace, args) => {
      expect(args.planId).toBe('selected')
      return { title: '参考图', summary: '只生成已规划的 1 项，另 1 项未就绪。', timeoutMs: 60_000,
        targets: await h.ports.canvas.prepareRuns!(session, workspace, ['asset1']) }
    }
    h.ports.canvas.imageBindings = async () => [{ ref: 'v1', asset: '甲', state: '默认', status: 'done' }]
    const run = () => h.act('generate_asset_images', { planId: 'selected' })
    const onlyGate = async () => {
      const gates = await h.repository.listOpenGates(h.id)
      expect(gates).toHaveLength(1)
      return gates[0]!
    }
    const pass = (id: string) => h.replica().gates.resolve('acct', 'user', h.id, id, { decision: 'pass' })
    expect((await run()).calls?.[0]?.status).toBe('awaiting_review')
    const catalogue = await onlyGate()
    expect(catalogue.payload.reviewKey).toBe('assets')
    expect(h.quoted).toEqual([])
    await pass(catalogue.id)
    expect((await run()).calls?.[0]?.status).toBe('awaiting_approval')
    const paid = await onlyGate()
    expect(paid.payload.executionPlan).toMatchObject({ scopeSummary: expect.stringContaining('另 1 项未就绪') })
    expect(paid.estimateCredits).toBe(10)
    expect(h.submitted).toEqual([])
    await h.replica().gates.resolve('acct', 'user', h.id, paid.id, { decision: 'approve', executionPlan: paid.payload.executionPlan! })
    expect(h.submitted).toEqual([['asset1']])
    const asset = h.overview.assets[0]!
    asset.states[0]!.images = 1
    asset.mediaDigest = 'first'
    await h.replica().signals.targetSettled('workflow_run', h.id + '-asset1', 'succeeded')
    const result = await onlyGate()
    expect(result.payload.reviewKey).toBe('images')
    expect(result.payload.artifact?.refs).toEqual(['v1'])
    asset.mediaDigest = 'second'
    await expect(pass(result.id)).rejects.toMatchObject({ code: 'AGENT_REVIEW_CHANGED' })
    const changed = await onlyGate()
    expect(changed.payload.reviewKey).toBe('images')
    expect(changed.payload.artifact?.hash).not.toBe(result.payload.artifact?.hash)
    await pass(changed.id)
    expect((await h.repository.findGate(h.id, catalogue.id))?.status).toBe('approved')
    expect(h.submitted).toHaveLength(1)
  })

  test('review is versioned across restored sessions, edited drafts, compiled shots and direct payment', async () => {
    const h = await setup('checkpoint')
    h.overview.storyboard = { id: 'board', version: 7, updatedAt: new Date().toISOString() }
    const estimate = (key: string) => h.replica().actions.estimate('acct', h.id, {
      tool: 'generate_shot_videos', args: { shots: 'all' }, clientRequestId: key,
    })
    const pending = async (key: string) => {
      const gates = await h.repository.listOpenGates(h.id)
      expect(gates).toHaveLength(1)
      expect(gates[0]?.payload.reviewKey).toBe(key)
      return gates[0]!
    }
    const pass = (id: string) => h.replica().gates.resolve('acct', 'user', h.id, id, { decision: 'pass' })
    const first = await Promise.all([estimate('restore1'), estimate('restore2')])
    expect(first.map(item => item.refusalCode)).toEqual(['review_required', 'review_required'])
    const old = await pending('storyboard')
    h.overview.storyboard.version++
    await expect(pass(old.id)).rejects.toMatchObject({ code: 'AGENT_REVIEW_CHANGED' })
    expect((await h.repository.findGate(h.id, old.id))?.status).toBe('superseded')
    const board = await pending('storyboard')
    expect(board.payload.artifact?.version).toBe(8)
    await pass(board.id)
    expect((await estimate('need-compiled')).refusalCode).toBe('review_required')
    const compiled = await pending('compilation')
    expect(compiled.payload.artifact?.hash).toBeTruthy()
    expect(h.quoted).toEqual([])
    await pass(compiled.id)
    const quote = await h.click('quoted')
    h.overview.shots[0]!.inputDigest = 'manually-edited'
    await expect(h.kernel.actions.run('acct', h.id, quote)).rejects.toMatchObject({ code: 'AGENT_PLAN_CHANGED' })
    expect((await estimate('compiled-changed')).refusalCode).toBe('review_required')
    expect((await pending('compilation')).id).not.toBe(compiled.id)
    expect(await h.runs()).toHaveLength(0)
    expect((await h.state())?.reservedCredits).toBe(0)
  })

  test('the compiled prompt review and video spend approval have separate decisions', async () => {
    const h = await setup('checkpoint')
    h.overview.storyboard = { id: 'board', version: 7, updatedAt: new Date().toISOString() }
    const request = () => h.act('generate_shot_videos', { shots: 'all' })
    for (const key of ['storyboard', 'compilation']) {
      expect((await request()).calls?.[0]?.status).toBe('awaiting_review')
      const [gate] = await h.repository.listOpenGates(h.id)
      expect(gate?.payload.reviewKey).toBe(key)
      await h.kernel.gates.resolve('acct', 'user', h.id, gate!.id, { decision: 'pass' })
    }
    expect((await request()).calls?.[0]?.status).toBe('awaiting_approval')
    const [gate] = await h.repository.listOpenGates(h.id)
    expect(gate?.estimateCredits).toBe(10)
    expect(await h.runs()).toHaveLength(0)
    await h.replica().gates.resolve('acct', 'user', h.id, gate!.id, { decision: 'approve', executionPlan: gate!.payload.executionPlan! })
    expect(h.submitted.flat()).toEqual(['n1'])
    h.overview.shots[0] = shot(1, 'video1')
    await h.replica().signals.targetSettled('workflow_run', h.id + '-n1', 'succeeded')
    expect((await h.repository.listOpenGates(h.id))[0]?.payload.reviewKey).toBe('shots')
  })

  test('development exposes all three planned tools only when the operator has supplied no policy', async () => {
    const h = await setup('checkpoint')
    const names = ['generate_asset_images', 'generate_shot_videos', 'render_final_cut']
    for (const name of names) {
      expect(executionRollout(undefined, 'production')('acct', name)).toBe('compatible')
      expect(executionRollout('{}', 'development')('acct', name)).toBe('compatible')
      expect(executionRollout(undefined, 'development')('acct', name)).toBe('active')
    }
    expect(executionRollout(undefined, 'development')('acct', 'unknown')).toBe('compatible')
    h.deps.executionMode = executionRollout(undefined, 'development')
    expect((await h.turn.prepareStep!())?.tools.map(t => t.name)).toEqual(expect.arrayContaining(names))
    h.deps.executionMode = executionRollout(JSON.stringify({
      generate_asset_images: { mode: 'active', accounts: ['other'] },
      generate_shot_videos: { mode: 'suspended' }, render_final_cut: { mode: 'compare' },
    }), 'development')
    const tools = (await h.turn.prepareStep!())!.tools.map(t => t.name)
    expect(tools).not.toContain('generate_asset_images')
    expect(tools).not.toContain('generate_shot_videos')
    const last = (await h.turn.entries()).at(-1)
    const current = last?.role === 'context' ? last.text : undefined
    expect(current).toContain('generate_asset_images: unavailable (not enabled for this account)')
    expect(current).toContain('generate_shot_videos: unavailable (paused by the operator)')
    expect(current).toContain('render_final_cut: unavailable (read-only comparison)')
    expect((await h.kernel.sessions.get('acct', h.id)).toolPolicy).toEqual(expect.arrayContaining([
      expect.objectContaining({ tool: 'generate_asset_images', mode: 'compatible', asksBeforeSpend: true }),
      expect.objectContaining({ tool: 'generate_shot_videos', mode: 'suspended' }),
      expect.objectContaining({ tool: 'render_final_cut', mode: 'compare' }),
    ]))
    expect(await h.runs()).toHaveLength(0)
  })

  test("A19: compatible, comparison, account pilot, rollback and emergency stop never double execute", async () => {
    const h = await setup('auto', 'simple', 40)
    const tool = 'generate_shot_videos'
    const route = (mode: string, accounts?: string[]) => executionRollout(JSON.stringify({ [tool]: { mode, accounts } }))
    expect(executionRollout()('acct', tool)).toBe('compatible')
    expect(() => route('typo')).toThrow()
    expect(route('active', ['other'])('acct', tool)).toBe('compatible')
    expect(route('active', ['acct'])('acct', 'generate_asset_images')).toBe('compatible')
    const pilot = (percent: number) => executionRollout(JSON.stringify({ [tool]: { mode: 'active', percent } }))
    for (let i = 0; i < 100; i++) {
      const id = 'acct-' + i
      if (pilot(5)(id, tool) === 'active') expect(pilot(25)(id, tool)).toBe('active')
      expect(pilot(0)(id, tool)).toBe('compatible')
      expect(pilot(100)(id, tool)).toBe('active')
    }
    h.deps.executionMode = route('compare')
    const comparisons: unknown[] = []
    h.deps.logger = { warn: details => { comparisons.push(details) }, error: () => {} }
    await expect(h.click('compare-1')).rejects.toMatchObject({ code: 'AGENT_EXECUTION_UNAVAILABLE' })
    expect(comparisons).toMatchObject([{ tool, targets: 1, proposed: 10, legacy: 10, difference: 'same' }])
    expect(await h.repository.execution.recent(h.id, 'user')).toEqual([])
    expect(await h.runs()).toHaveLength(0)
    h.deps.executionMode = route('active', ['acct'])
    const quote = await h.click('pilot-t1')
    h.deps.executionMode = executionRollout()
    await expect(h.click('rollback')).rejects.toMatchObject({ code: 'AGENT_EXECUTION_UNAVAILABLE' })
    await h.replica().actions.run('acct', h.id, quote)
    expect(await h.runs()).toHaveLength(1)
    h.deps.executionMode = route('suspended')
    await h.replica().signals.targetSettled('workflow_run', h.id + '-n1', 'succeeded')
    expect(await h.state()).toMatchObject({ spentCredits: 10, reservedCredits: 0 })
    expect((await h.replica().actions.run('acct', h.id, quote)).status).toBe('started')
    expect(await h.runs()).toHaveLength(1)
  })

  test("A19: emergency suspension fences T1 and the unaccepted remainder of T2", async () => {
    const h = await setup('auto', 'simple', 40)
    const quote = await h.click('suspended')
    h.deps.executionMode = () => 'suspended'
    await expect(h.kernel.actions.run('acct', h.id, quote)).rejects.toMatchObject({ code: 'AGENT_EXECUTION_UNAVAILABLE' })
    expect(await h.runs()).toHaveLength(0)
    h.deps.executionMode = () => 'active'
    h.overview.shots.push(shot(2))
    const batch = await h.click('suspended-next')
    h.backend.afterPublish = async () => { h.deps.executionMode = () => 'suspended' }
    await h.kernel.actions.run('acct', h.id, batch)
    expect(await h.runs()).toHaveLength(1)
    expect((await h.state())?.reservedCredits).toBe(10)
  })

  test("B01/B02: a title change or preference edit cannot reopen a completed goal", async () => {
    const h = await setup()
    await h.act('finish_work', { summary: '已完成', artifactRefs: [], unmet: [] })
    await h.settle()
    const done = await h.objective()
    expect(done?.status).toBe('completed')
    await expect(h.kernel.sessions.update('acct', h.id, { resume: true }))
      .rejects.toMatchObject({ status: 409, code: 'AGENT_OBJECTIVE_COMPLETED' })
    for (const update of [{ title: '只改名称' }, { settings: { editing: 'advanced' as const } }]) {
      const after = await h.kernel.sessions.update('acct', h.id, update)
      expect(after.objective).toMatchObject({ id: done!.id, status: 'completed', revision: done!.revision })
      expect(after.workStatus).toBe('completed')
      expect((await h.state())?.activeRun).toBeUndefined()
    }
  })

  test('two replicas resuming a failed task admit one wake with the original goal and budget history', async () => {
    const h = await setup('checkpoint', 'simple', 80)
    const { threadId, runId } = h
    const failure = { threadId, status: 'failed' as const, errorCode: 'AI_PROVIDER_UNAVAILABLE' }
    await h.kernel.turns.settle({ ...failure, runId })
    await h.replica().turns.open({ threadId, runId: 'outage-retry', assistantMessageId: 'next', locale: 'zh-Hans' })
    await h.replica().turns.settle({ ...failure, runId: 'outage-retry' })
    const failed = await h.kernel.sessions.get('acct', h.id)
    expect(failed.workStatus).toBe('failed')
    const queued: string[] = []
    h.deps.runner.noticeTurn = async (_session, input) => {
      queued.push(input.clientMessageId)
      return { runId: 'resumed', messageId: 'reply', status: 'queued' }
    }
    const patch = { expected: failed.control!, resume: true as const }
    const results = await Promise.allSettled([h.kernel, h.replica()].map(k => k.sessions.update('acct', h.id, patch)))
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'AGENT_CONTROL_CHANGED', status: 409 } })
    // Some older clients omit expected. A second click cannot interrupt the new run.
    const resumed = await h.replica().sessions.update('acct', h.id, { resume: true })
    expect(resumed).toMatchObject({
      threadId, workGoal: failed.workGoal, workStatus: 'working', budget: failed.budget, workspaces: failed.workspaces,
      control: { ...failed.control, controlRevision: failed.objective!.controlRevision + 1 },
      objective: { id: failed.objective!.id, status: 'active', revision: failed.objective!.revision, budget: failed.objective!.budget,
        metrics: { resumeCount: 1 } },
    })
    await h.replica().turns.settle({ ...failure, runId: 'outage-retry' })
    await h.replica().maintenance.advance()
    expect(queued).toHaveLength(1)
    expect(await h.state()).toMatchObject({ activeRun: { runId: 'resumed' }, wakePending: false, lastRunFailed: false })
    expect((await h.items()).filter(item => item.payload.reason === 'person_resumed')).toHaveLength(1)
    expect(await db`select id from agent_objectives where session_id=${h.id}`).toHaveLength(1)
    expect(h.submitted).toEqual([])
  })

  test('retrying a rejected wake clears its failure detail and uses the newly chosen model', async () => {
    const h = await setup()
    await h.kernel.turns.settle({ threadId: h.threadId, runId: h.runId, status: 'failed', errorCode: 'AI_CREDENTIAL_MISSING' })
    h.deps.runner.noticeTurn = async () => { throw new HttpError(422, 'AI_CREDENTIAL_MISSING', 'Connection missing') }
    const rejected = await h.kernel.sessions.update('acct', h.id, { resume: true })
    expect(rejected).toMatchObject({ workStatus: 'failed', workStopReason: 'wake_queue_rejected',
      objective: { status: 'failed', stopDetail: { code: 'AI_CREDENTIAL_MISSING' } } })
    const models: Array<string | undefined> = []
    h.deps.runner.noticeTurn = async (_session, input) => {
      models.push(input.model)
      return { runId: 'recovered', messageId: 'reply', status: 'queued' }
    }
    const edited = await h.kernel.sessions.update('acct', h.id, { model: 'new-model' })
    expect(edited.workStatus).toBe('failed')
    expect(models).toHaveLength(0)
    const resumed = await h.replica().sessions.update('acct', h.id, { expected: edited.control!, resume: true })
    expect(models).toEqual(['new-model'])
    expect(resumed).toMatchObject({ workStatus: 'working', objective: { id: rejected.objective!.id, status: 'active' } })
    expect(resumed.objective?.stopDetail).toBeUndefined()
    expect((await h.objective())?.stopDetail).toBeUndefined()
  })

  test('a failed task stays closed on edits and a committed resume survives a restart before queueing', async () => {
    const h = await setup('checkpoint', 'simple', 60)
    await h.kernel.turns.settle({ threadId: h.threadId, runId: h.runId, status: 'failed', errorCode: 'AI_CREDENTIAL_MISSING' })
    const failed = await h.kernel.sessions.get('acct', h.id)
    const edited = await h.kernel.sessions.update('acct', h.id, { title: '改标题', autonomy: 'auto', budgetCredits: 50 })
    expect(edited).toMatchObject({ workStatus: 'failed', budget: { limit: 50 },
      objective: { id: failed.objective!.id, status: 'failed', budget: { limit: 50 }, metrics: { resumeCount: 0 } } })
    await h.replica().maintenance.advance()
    expect(await h.state()).toMatchObject({ wakePending: false, lastRunFailed: true })
    await expect(h.replica().sessions.update('acct', h.id, { expected: failed.control!, resume: true }))
      .rejects.toMatchObject({ status: 409, code: 'AGENT_CONTROL_CHANGED' })
    h.kernel.wake.wake = async () => { throw new Error('process exit') }
    await expect(h.kernel.sessions.update('acct', h.id, { expected: edited.control!, resume: true })).rejects.toThrow('process exit')
    expect(await h.state()).toMatchObject({ wakePending: true, lastRunFailed: false, workStatus: 'working' })
    await h.replica().maintenance.advance()
    expect(await h.state()).toMatchObject({ activeRun: { runId: 'notice' }, wakePending: false, budgetCredits: 50 })
    expect(await h.objective()).toMatchObject({ id: failed.objective!.id, status: 'active', budgetCredits: 50, metrics: { resumeCount: 1 } })
  })

  test('resume keeps a reservation until the originally accepted job settles', async () => {
    const h = await setup('auto', 'simple', 30)
    await h.kernel.actions.run('acct', h.id, await h.click('in-flight'))
    await h.kernel.turns.settle({ threadId: h.threadId, runId: h.runId, status: 'failed', errorCode: 'AI_CREDENTIAL_MISSING' })
    const failed = await h.kernel.sessions.get('acct', h.id)
    expect(failed).toMatchObject({ workStatus: 'failed', budget: { spent: 0, reserved: 10 } })
    const resumed = await h.replica().sessions.update('acct', h.id, { expected: failed.control!, resume: true })
    expect(resumed.budget).toEqual(failed.budget)
    expect(resumed.objective?.budget).toEqual(failed.objective?.budget)
    await h.replica().signals.targetSettled('workflow_run', h.id + '-n1', 'succeeded')
    expect(await h.runs()).toHaveLength(1)
    expect(await h.state()).toMatchObject({ spentCredits: 10, reservedCredits: 0 })
    expect(await h.objective()).toMatchObject({ spentCredits: 10, reservedCredits: 0 })
  })

  test('resume preserves accepted charges, revokes stale estimates and does not resubmit paid work', async () => {
    const h = await setup('checkpoint', 'simple', 60)
    await h.act('generate_shot_videos', { shots: 'all' })
    const [approval] = await h.repository.listOpenGates(h.id)
    await h.kernel.gates.resolve('acct', 'user', h.id, approval!.id, { decision: 'approve', executionPlan: approval!.payload.executionPlan! })
    h.overview.shots.splice(0, 1, shot(1, 'v_current'), shot(2))
    await h.replica().signals.targetSettled('workflow_run', h.id + '-n1', 'succeeded')
    const [review] = await h.repository.listOpenGates(h.id)
    await h.replica().gates.resolve('acct', 'user', h.id, review!.id, { decision: 'pass' })
    const stale = await h.click('before-failure')
    await h.kernel.turns.settle({ threadId: h.threadId, runId: h.runId, status: 'failed', errorCode: 'AI_CREDENTIAL_MISSING' })
    const before = await h.kernel.sessions.get('acct', h.id)
    expect(before).toMatchObject({ workStatus: 'failed', budget: { spent: 10, reserved: 0 } })
    const resumed = await h.replica().sessions.update('acct', h.id, { expected: before.control!, resume: true })
    expect(resumed.budget).toEqual(before.budget)
    expect(resumed.objective?.budget).toEqual(before.objective?.budget)
    expect((await h.repository.findGate(h.id, review!.id))?.status).toBe('approved')
    expect((await h.repository.findGate(h.id, approval!.id))?.status).toBe('approved')
    expect(resumed.executionPlans?.find(plan => plan.planId === stale.executionPlan.planId)?.status).toBe('superseded')
    await expect(h.replica().actions.run('acct', h.id, stale)).rejects.toMatchObject({ code: 'AGENT_PLAN_CHANGED' })
    await h.replica().signals.targetSettled('workflow_run', h.id + '-n1', 'succeeded')
    expect(await h.runs()).toHaveLength(1)
    expect(h.submitted.flat()).toEqual(['n1'])
    expect(await h.objective()).toMatchObject({ spentCredits: 10, reservedCredits: 0 })
  })

  test("B03/A06: omitted, corrected and cleared goals have distinct transitions", async () => {
    const h = await setup()
    const original = await h.objective()
    await h.kernel.sessions.update('acct', h.id, { title: '只改名' })
    expect((await h.objective())?.goal).toBe(original?.goal)
    await h.kernel.sessions.update('acct', h.id, { workGoal: '先只输出脚本' })
    expect(await h.objective()).toMatchObject({ revision: original!.revision + 1, goal: '先只输出脚本' })
    await h.act('generate_shot_videos', { shots: 'all' })
    expect(await h.runs()).toHaveLength(0)
    const cleared = await h.kernel.sessions.update('acct', h.id, { workGoal: null })
    expect(cleared.workGoal).toBeUndefined()
    expect(cleared.objective).toBeUndefined()
    await expect(h.kernel.sessions.update('acct', h.id, { resume: true, expected: cleared.control! }))
      .rejects.toMatchObject({ status: 409, code: 'AGENT_CONTROL_INVALID' })
    await h.settle()
    await h.replica().maintenance.advance()
    expect((await h.state())?.activeObjectiveId).toBeUndefined()
    expect((await h.objective())?.status).toBe('cancelled')
  })

  test("B04: redelivery of user text interrupts the old approval exactly once and never approves a spend", async () => {
    const h = await setup('checkpoint')
    await h.act('generate_shot_videos', { shots: 'all' })
    const gate = (await h.repository.listOpenGates(h.id))[0]!
    const receive = () => (drizzle({ client: db }) as MinaDbClient).transaction(tx => h.kernel.turns.receive({
      threadId: h.threadId, runId: 'next-turn', assistantMessageId: 'new-answer',
      trigger: { messageId: 'supplement', role: 'user', text: '补充一点，片尾留两秒白场。', attachments: [] },
    }, tx))
    const prior = await h.objective()
    await receive()
    await receive()
    expect((await h.objective())?.controlRevision).toBe(prior!.controlRevision + 1)
    expect((await h.state())?.activeRun?.interruptedBy).toBe('supplement')
    expect((await h.state())?.pendingUserTurn?.runId).toBe('next-turn')
    expect((await h.repository.findGate(h.id, gate.id))?.status).not.toBe('open')
    await expect(h.kernel.gates.resolve('acct', 'user', h.id, gate.id, { decision: 'approve', executionPlan: gate.payload.executionPlan! })).rejects.toThrow()
    expect(await h.runs()).toHaveLength(0)
  })

  test("B06: a quote cannot prove a number invented by the agent and the person can explicitly confirm it", async () => {
    const h = await setup()
    const fact = { label: '时长', value: '90 秒' }
    await h.act('set_brief', { items: [{ ...fact, quote: '根据当前分镜' }] })
    const prior = (await h.state())!.brief.items[0]!
    expect(prior.author).toBe('agent')
    expect(prior.confirmedBy).toBeUndefined()
    expect(prior.quoteSource).toBeDefined()
    await expect(h.kernel.sessions.update('acct', h.id, { confirmBrief: [{ ...fact, value: '40 秒' }] })).rejects.toThrow()
    const confirmed = await h.kernel.sessions.update('acct', h.id, { confirmBrief: [fact] })
    expect(confirmed.brief.items[0]).toMatchObject({ ...fact, author: 'agent', from: 'person', confirmedBy: { userId: 'user' } })
  })

  test("B07: a model flag is not a decision and ending review is persisted when the person answers", async () => {
    const h = await setup('checkpoint')
    h.overview.shots.splice(0, 1, shot(1, 'v_current'))
    let stopped = false, invoked = 0
    h.ports.editing!.round = async (_s, _k, _p, action, tx) => {
      if (action === 'stop') { expect(tx).toBeDefined(); stopped = true }
      return { allowed: !stopped, used: 0, limit: 3, stopped }
    }
    h.ports.editing!.estimate = async () => ({ cached: 0, tokens: 1000, ownKey: false })
    h.ports.chains = { invoke: async () => { invoked++; return { runId: 'review-1' } } } as unknown as ProductionPorts['chains']
    await h.act('review_shots', { request: '', decision: 'deliver' })
    expect(stopped).toBe(false)
    const result = await h.act('review_shots', { request: '', confirmed: true })
    expect(result.calls?.[0]?.status).toBe('awaiting_answer')
    const gate = (await h.repository.listOpenGates(h.id))[0]!
    await h.kernel.gates.resolve('acct', 'user', h.id, gate.id, { decision: 'answer', optionId: 'deliver' })
    expect(stopped).toBe(true)
    expect(invoked).toBe(0)
  })

  test("B08: personal clips require an answer for this edit and one call can consume it", async () => {
    const h = await setup('auto', 'advanced', 10, true)
    const clip = { id: 'clip1', take: { mediaObjectId: 'v_current' }, in: 0, out: 4000, note: '试剪', audio: 'mute' as const, lastEditedBy: 'person' as const }
    const current = { documentId: 'doc', version: 2, baseVersion: 1, by: 'person' as const, at: new Date().toISOString(),
      state: 'draft' as const, hash: 'h2', edit: { mode: 'free' as const, clips: [clip] } }
    let writes = 0
    h.overview.shots.splice(0, 1, shot(1, 'v_current'))
    h.ports.editing!.get = async () => ({ current })
    h.ports.editing!.save = async (_s, _w, input, _by, _id, guard) => guard!.commit!(async () => {
      expect(guard).toMatchObject({ version: 2, hash: 'h2' })
      writes++
      return { current: { ...current, edit: input.edit } }
    })
    const write = (out: number) => h.act('write_edit', { request: '', baseVersion: 2, confirmedUserChanges: true, edit: { clips: [{ ...clip, out }] } })
    const asked = (await write(2000)).calls?.[0]
    expect(asked?.status, asked?.summary).toBe('awaiting_answer')
    expect(writes).toBe(0)
    const gate = (await h.repository.listOpenGates(h.id))[0]!
    await h.kernel.gates.resolve('acct', 'user', h.id, gate.id, { decision: 'answer', optionId: 'change' })
    const saved = (await write(2000)).calls?.[0]
    expect(saved?.status, saved?.summary).toBe('ok')
    expect(writes).toBe(1)
    await write(2000)
    expect(writes).toBe(1)
  })

  test("B09: a lost review receipt keeps its round and recovers the accepted chain without resubmission", async () => {
    const h = await setup()
    h.overview.shots.splice(0, 1, shot(1, 'v_current'))
    let invoked = 0, held = 0
    h.ports.editing!.round = async (_s, _k, _p, action) => {
      if (action === 'reserve') held++
      if (action === 'release') held--
      return { allowed: true, used: held, limit: 3, stopped: false }
    }
    h.ports.editing!.estimate = async () => ({ cached: 0, tokens: 1000, ownKey: false })
    h.ports.chains = {
      invoke: async () => { invoked++; throw new Error('disconnected') },
      reconcile: async () => ({ runId: 'recovered-chain', status: 'pending' }),
    } as unknown as ProductionPorts['chains']
    const result = (await h.act('review_shots', { request: '' })).calls?.[0]
    expect(result?.status, result?.summary).toBe('started')
    expect(held).toBe(1)
    expect(invoked).toBe(1)
    const job = (await h.repository.listRunningJobs(h.id))[0]!
    expect(await h.repository.listTargets(job.id)).toMatchObject([{ kind: 'chain_run', refId: 'recovered-chain' }])
  })

  test("B18: incomplete external tool declarations fail registration", async () => {
    const h = await setup()
    const original = h.pack.tools.find(t => t.name === 'generate_shot_videos')!
    for (const patch of [{ execution: undefined }, { planned: undefined }, { cancel: undefined }, { reconcile: undefined },
      { planned: undefined, execution: { ...original.execution, plan: 'none' } },
      { execution: { ...original.execution, targets: ['missing_probe'] } }]) {
      const tools = h.pack.tools.map(t => t === original ? { ...t, ...patch } : t)
      expect(() => resolveAgent(aigcManifest, [{ ...h.pack, tools } as typeof h.pack])).toThrow('Invalid execution')
    }
  })

  test("B18: retired handlers still observe and cancel pinned work, without granting execution", async () => {
    const h = await setup()
    const q = await h.click('retire')
    await h.kernel.actions.run('acct', h.id, q)
    h.deps.catalog = createAgentCatalog([h.pack], () => [], [h.agent])
    expect(h.deps.catalog.list()).toHaveLength(0)
    expect(h.deps.catalog.get(h.agent.manifest.key)).toBeUndefined()
    await expect(h.replica().actions.run('acct', h.id, { ...q, clientRequestId: 'new' })).rejects.toThrow()
    await h.replica().sessions.stop('acct', h.id, { cancelJobs: true })
    expect(h.backend.cancellations).toContain(h.id + '-n1')
    h.backend.spent.set(h.id + '-n1', 4)
    await h.replica().signals.targetSettled('workflow_run', h.id + '-n1', 'cancelled')
    expect(await h.state()).toMatchObject({ spentCredits: 4, reservedCredits: 0 })
  })

  test("B16: pausing before an edit candidate arrives never places nodes or pays for a render", async () => {
    const h = await setup()
    h.ports.chains = {
      invoke: async () => ({ runId: 'edit-1' }),
      outcome: async () => ({ status: 'succeeded', text: 'ok', plan: { planId: 'chosen', items: 1, blocked: 0, failed: 0 } }),
    } as unknown as ProductionPorts['chains']
    h.overview.assets.push({ ref: 'hero', name: 'Hero', type: 'actor', states: [{ ref: 'portrait', title: 'Look', images: 1 }] })
    let placements = 0
    h.ports.canvas.placeAssetImages = async () => { placements++; throw new Error('not allowed') }
    const result = (await h.act('edit_asset_image', { target: 'hero', pictures: [{ role: 'base', from: 'current' }], request: '' })).calls?.[0]
    expect(result?.status, result?.summary).toBe('started')
    await h.kernel.sessions.stop('acct', h.id, { cancelJobs: false })
    await h.replica().signals.targetSettled('chain_run', 'edit-1', 'succeeded')
    expect(placements).toBe(0)
    expect(await h.runs()).toHaveLength(0)
    expect(await h.state()).toMatchObject({ spentCredits: 0, reservedCredits: 0 })
    expect(JSON.stringify(await h.items())).toContain('chosen')
  })

  test("B10: every spelling of a replaced take and an undefined suffix fail closed", async () => {
    for (const ref of ['production:final', 'production:final:v1', 'final', 'cut1', 'v_cut', { pack: 'production', kind: 'final', id: 'cut1' }]) {
      const h = await setup()
      h.overview.shots.splice(0, 1, shot(1, 'v_current'))
      h.overview.finalCut = { id: 'cut1', status: 'succeeded', clips: 1, mediaObjectId: 'v_cut',
        createdAt: '2026-11-01T00:00:00Z', clipMedia: ['v_prior'] }
      const entry = await h.act('finish_work', { summary: '成片已好', artifactRefs: [ref], unmet: [] })
      expect(entry.calls?.[0]?.status).toBe('error')
      expect((await h.objective())?.status).not.toBe('completed')
      expect((await h.items()).some(i => i.payload.type === 'objective_completed')).toBe(false)
    }
  })

  test("B11: an export of an intentionally retained take is verified against the edit, including missing media", async () => {
    for (const mode of ['current', 'changed', 'missing'] as const) {
      const h = await setup('auto', 'advanced')
      h.overview.shots.splice(0, 1, shot(1, 'new_take'), shot(2, 'intentionally_omitted'))
      h.overview.edit = { version: 2, hash: 'edit2', clips: 1, by: 'person', state: 'finalized', durationMs: 5000,
        unusedNewTakes: 1, missing: mode === 'missing' ? ['older_take'] : [] }
      h.overview.finalCut = { id: 'cut1', status: 'succeeded', clips: 1, mediaObjectId: 'v_cut',
        createdAt: '2026-11-01T00:00:00Z', clipMedia: ['older_take'],
        sourceEdit: mode === 'changed' ? { version: 1, hash: 'edit1' } : { version: 2, hash: 'edit2' } }
      h.ports.reader.deliveryGuard = () => async () => true
      const result = await h.act('finish_work', { summary: '按剪辑交付', artifactRefs: ['production:final'], unmet: [] })
      const notice = (await h.items()).find(i => i.payload.type === 'objective_completed')
      expect(result.calls?.[0]?.status).toBe(mode === 'current' ? 'ok' : 'error')
      if (mode === 'current') expect(notice?.payload).toMatchObject({ verified: true, checks: [{ state: 'current', actual: { id: 'cut1', version: 2 } }] })
      else expect(notice).toBeUndefined()
    }
  })

  test("B12 and C05: one read for mixed references, unsupported is not verified, temporary failure can retry", async () => {
    const h = await setup()
    h.overview.script = { id: 'script1', version: 1, characters: 20, updatedAt: new Date().toISOString() }
    h.overview.shots.splice(0, 1, shot(1, 'take'))
    h.overview.finalCut = { id: 'cut', status: 'succeeded', clips: 1, mediaObjectId: 'out', clipMedia: ['take'], createdAt: new Date().toISOString() }
    const finish = () => h.act('finish_work', { summary: '完成', artifactRefs: ['production:script', 'cut'], unmet: [] })
    const read = h.ports.reader.overview
    h.ports.reader.overview = async () => { throw new Error('unavailable') }
    expect((await finish()).calls?.[0]?.status).toBe('error')
    expect((await h.objective())?.status).not.toBe('completed')
    h.ports.reader.overview = read
    h.ports.reader.deliveryGuard = (_overview, kind) => kind === 'script' ? async () => true : undefined
    const before = h.observations().views
    const result = await finish()
    expect(result.calls?.[0]?.status).toBe('ok')
    expect(h.observations().views - before).toBe(1)
    expect((await h.items()).find(i => i.payload.type === 'objective_completed')?.payload).toMatchObject({
      verified: false, checks: [{ state: 'current' }, { state: 'unsupported' }],
    })
  })

  test("B13/B14: the terminal ledger, skipped tail, text receipt and outbox survive a restart exactly once", async () => {
    const h = await setup()
    const result = await h.turn.advance({ text: '', native: true, calls: [
      { name: 'finish_work', args: { summary: '文字交付', artifactRefs: [], unmet: [] } },
      { name: 'set_target_length', args: { seconds: 30, basis: 'test' } },
    ] })
    expect(result.calls?.[0]?.status).toBe('ok')
    expect(h.seconds).toHaveLength(0)
    await h.settle()
    await h.replica().maintenance.advance()
    const items = await h.items()
    expect(items.filter(i => i.kind === 'tool_result')).toHaveLength(2)
    expect(items.filter(i => i.payload.type === 'objective_completed')).toHaveLength(1)
    expect(items.find(i => i.payload.type === 'objective_completed')?.payload.verified).toBe(false)
    expect((await h.repository.findToolCall(h.id, result.calls![0]!.id))?.status).toBe('succeeded')
    expect(await db`select kind from agent_outbox where session_id=${h.id} and kind='objective.completed'`).toHaveLength(1)
    expect((await h.objective())?.status).toBe('completed')
  })

  test("B14: a version conflict in the locked recheck cannot finish the objective", async () => {
    const h = await setup()
    h.overview.script = { id: 'script', version: 3, characters: 80, updatedAt: new Date().toISOString() }
    let lockedChecks = 0
    h.ports.reader.deliveryGuard = () => async tx => { expect(tx).toBeDefined(); lockedChecks++; return false }
    await h.act('finish_work', { summary: '完成', artifactRefs: ['production:script'], unmet: [] })
    expect(lockedChecks).toBe(1)
    expect((await h.objective())?.status).not.toBe('completed')
    expect(await db`select kind from agent_outbox where session_id=${h.id}`).toHaveLength(0)
  })

  test("B13: a terminal notice failure rolls back the terminal result", async () => {
    const h = await setup()
    const original = h.repository.appendItems.bind(h.repository)
    h.repository.appendItems = async (session, items, tx) => {
      if (items.some(i => i.payload.type === 'objective_completed')) throw new Error('injected notice failure')
      return original(session, items, tx)
    }
    const result = await h.act('finish_work', { summary: '交付说明', artifactRefs: [], unmet: [] }, 'finish')
    h.repository.appendItems = original
    expect((await h.objective())?.status).not.toBe('completed')
    expect((await h.repository.findToolCall(h.id, result.calls![0]!.id))?.status).not.toBe('succeeded')
    expect((await h.items()).filter(i => i.payload.type === 'objective_completed')).toHaveLength(0)
    expect(await db`SELECT kind,status FROM agent_outbox WHERE session_id=${h.id}`).toHaveLength(0)
  })

  const accounting = async (limit: number) => {
    const h = await setup('auto', 'simple', limit)
    const objective = (await h.objective())!
    const { id: sessionId } = h
    const budget = new DrizzleObjectiveModelBudget(drizzle({ client: db }) as MinaDbClient, verifyModelDelegation)
    const parentKey = sessionId + ':parent'
    const delegation = { sessionId, parentKey }
    const threadId = 'child_thread_' + sessionId, runId = 'child_run_' + sessionId
    await db`INSERT INTO chat_threads(id, account_id) VALUES (${threadId}, 'acct')`
    await db`INSERT INTO chat_assistant_runs(id, thread_id, account_id, user_id, user_message_id, assistant_message_id,
      status, budget_delegation, attempt_count) VALUES (${runId},${threadId},'acct','user',${'msg1_' + sessionId},${'msg2_' + sessionId},
      'running',${JSON.stringify(delegation)}::jsonb,2)`
    await h.repository.recordToolIntent({ id: 'parent_' + sessionId, sessionId, callId: 'parent', name: 'write_script', args: {}, argsHash: 'a',
      idempotencyKey: parentKey, actor: 'model', objectiveId: objective.id, objectiveRevision: objective.revision,
      controlRevision: objective.controlRevision, timestamp: new Date().toISOString() })
    await h.repository.startToolCall(sessionId, 'parent', { timestamp: new Date().toISOString(), workerId: 'worker', leaseMs: 60_000 })
    const common = { provider: 'mock', model: 'model', accountId: 'acct', estimatedCredits: 1, inputUnitPrice: 0.1, outputUnitPrice: 0.1,
      estimatedInputTokens: 5, estimatedOutputTokens: 5, leaseUntil: new Date(Date.now() + 60_000), callAttempt: 1 }
    const child = { ...common, runId, threadId, runAttempt: 2, origin: { kind: 'delegated' as const, delegation } }
    const main = { ...common, runId: h.runId, threadId: h.threadId, runAttempt: 1, origin: { kind: 'session' as const } }
    return { h, budget, child, main, common, objective }
  }

  test("C02: zero credits limit main and delegated paid requests, while BYOK counts tokens and independent threads stay independent", async () => {
    const { h, budget, child, main, common } = await accounting(0)
    expect(await budget.reserve({ ...main, callId: 'paid-main' })).toBe('exceeded')
    expect(await budget.reserve({ ...child, callId: 'paid-child' })).toBe('exceeded')
    expect(await budget.reserve({ ...common, callId: 'independent', runId: 'independent', threadId: 'studio' })).toBe('not_applicable')
    expect(await budget.reserve({ ...child, callId: 'byok', platformBilled: false })).toBe('reserved')
    expect(await budget.reserve({ ...child, callId: 'byok', platformBilled: true })).toBe('not_reusable')
    await budget.settle({ callId: 'byok', status: 'settled', inputTokens: 200, outputTokens: 300 })
    expect(await h.state()).toMatchObject({ reservedCredits: 0, spentCredits: 0 })
    expect(await budget.objectiveUsage((await h.objective())!.id)).toMatchObject({ calls: 1, inputTokens: 200, outputTokens: 300 })
  })

  test("C04: a lost or forged delegation is refused, old runs cannot reserve again, late receipts keep their original identity", async () => {
    const { h, budget, child, main, objective } = await accounting(3)
    expect(await budget.reserve({ ...child, callId: 'lost', origin: { kind: 'unresolved' } })).toBe('unresolved')
    expect(await budget.reserve({ ...child, callId: 'wrong-attempt', runAttempt: 1 })).toBe('unresolved')
    expect(await budget.reserve({ ...child, callId: 'wrong-account', accountId: 'other' })).toBe('unresolved')
    expect(await budget.reserve({ ...child, callId: 'wrong-session', origin: { kind: 'delegated', delegation: {
      ...child.origin.delegation, sessionId: 'other',
    } } })).toBe('unresolved')
    const request = { ...child, callId: 'child-call' }
    expect(await budget.reserve(request)).toBe('reserved')
    expect(await budget.reserve(request)).toBe('reserved')
    expect((await h.state())?.reservedCredits).toBe(1)
    await budget.settle({ callId: request.callId, status: 'unknown' })
    await h.kernel.sessions.update('acct', h.id, { workGoal: '只改脚本' })
    expect(await budget.reserve({ ...main, callId: 'old-main' })).toBe('not_active')
    expect(await budget.reserve({ ...child, callId: 'old-child' })).toBe('not_active')
    const settle = () => budget.settle({ callId: request.callId, status: 'settled', inputTokens: 2, outputTokens: 4 })
    await Promise.all([settle(), settle()])
    expect(await h.state()).toMatchObject({ reservedCredits: 0, spentCredits: 0.6 })
    expect(await h.objective()).toMatchObject({ reservedCredits: 0, spentCredits: 0.6, revision: objective.revision + 1 })
    expect((await db`select objective_revision,control_revision,parent_call_id,run_id,run_attempt,call_attempt,status
      from agent_objective_model_calls where call_id='child-call'`)[0]).toEqual({ objective_revision: objective.revision,
        control_revision: objective.controlRevision, parent_call_id: 'parent', run_id: child.runId, run_attempt: 2, call_attempt: 1, status: 'settled' })
    await db`delete from agent_tool_calls where idempotency_key=${child.origin.delegation.parentKey}`
    expect(await budget.reserve({ ...child, callId: 'missing-parent' })).toBe('unresolved')
  })

  test("C05: a quote shares one read, confirmation revalidates changes, and duplicate requests return the committed receipt without a new observation", async () => {
    const h = await setup()
    const start = h.observations().views
    const changed = await h.click('outside-write')
    expect(h.observations().views - start).toBe(1)
    h.overview.shots[0]!.seconds = 7
    await expect(h.kernel.actions.run('acct', h.id, changed)).rejects.toMatchObject({ code: 'AGENT_PLAN_CHANGED' })
    // One revalidation and one separate read for the replacement, after retiring the old card.
    expect(h.observations().views - start).toBe(3)
    expect(await h.repository.listOpenGates(h.id)).toHaveLength(1)
    const old = await h.click('permission-write')
    expect(h.observations().views - start).toBe(4)
    await h.kernel.sessions.update('acct', h.id, { autonomy: 'checkpoint' })
    await expect(h.kernel.actions.run('acct', h.id, old)).rejects.toThrow()
    expect(await h.runs()).toHaveLength(0)
    const fresh = await h.click('fresh-request')
    const beforeCommit = h.observations().views
    const receipt = await h.kernel.actions.run('acct', h.id, fresh)
    expect(h.observations().views).toBeGreaterThan(beforeCommit)
    expect(receipt.status).toBe('started')
    const reads = h.observations().views
    expect((await h.click('fresh-request')).executionPlan).toMatchObject({ planId: fresh.executionPlan.planId, status: 'committed' })
    expect(h.observations().views).toBe(reads)
    expect(await h.runs()).toHaveLength(1)
  })

  test('C07: health totals are independent of page limits and detect receipt and ledger drift', async () => {
    const h = await setup()
    const read = async () => (await executionDiagnostics(drizzle({ client: db }) as MinaDbClient, 'acct', h.id))!.health!
    const q = await h.click('audit')
    await h.kernel.actions.run('acct', h.id, q)
    const health = await read()
    expect(health).toMatchObject({ missingIntents: 0, orphanApprovals: 0, duplicateReferences: 0, invalidReceipts: 0,
      invalidCharges: 0, waitingForReceipt: 1, incompleteTerminals: 0 })
    expect(Number(health.planReserved)).toBe(10)
    expect(Number(health.reserveDifference)).toBe(0)
    await h.replica().signals.targetSettled('workflow_run', h.id + '-n1', 'succeeded')
    expect(await read()).toMatchObject({ waitingForReceipt: 0, invalidReceipts: 0 })
    await db`update agent_execution_targets set receipt=null,spent=11 where plan_id=${q.executionPlan.planId}`
    await db`update agent_sessions set reserved_credits=2 where id=${h.id}`
    const inconsistent = await read()
    expect(inconsistent).toMatchObject({ invalidReceipts: 1, invalidCharges: 1 })
    expect(Number(inconsistent.reserveDifference)).toBe(2)
    const independent = await setup()
    expect((await executionDiagnostics(drizzle({ client: db }) as MinaDbClient, 'acct', independent.id))?.health)
      .toMatchObject({ invalidReceipts: 0, invalidCharges: 0 })
  })

  for (const stage of ['resolveGate', 'updateSession', 'incrementObjectiveMetrics', 'recordToolIntent', 'reserveCredits', 'appendItems'] as const) {
    test('A12: abort T1 immediately after ' + stage + ' leaves no approval or charge', async () => {
      const h = await setup('checkpoint', 'simple', 10)
      await h.act('generate_shot_videos', { shots: 'all' })
      await h.settle()
      const gate = (await h.repository.listOpenGates(h.id))[0]!
      const choice = { decision: 'approve' as const, grant: true, executionPlan: gate.payload.executionPlan! }
      const fn = h.repository[stage]
      Object.defineProperty(h.repository, stage, { configurable: true, value: async (...args: unknown[]) => {
        await Reflect.apply(fn, h.repository, args)
        throw new Error('abort:' + stage)
      } })
      await expect(h.kernel.gates.resolve('acct', 'user', h.id, gate.id, choice)).rejects.toThrow('abort:' + stage)
      Reflect.deleteProperty(h.repository, stage)
      expect(await h.repository.listOpenGates(h.id)).toHaveLength(1)
      expect(await h.state()).toMatchObject({ budgetCredits: 10, reservedCredits: 0, granted: [] })
      expect(await h.objective()).toMatchObject({ budgetCredits: 10, reservedCredits: 0 })
      expect(await db`select id from agent_tool_calls where session_id=${h.id}`).toHaveLength(0)
      expect(await db`select id from agent_execution_plans where session_id=${h.id} and status='committed'`).toHaveLength(0)
      expect(await h.runs()).toHaveLength(0)
      await h.replica().gates.resolve('acct', 'user', h.id, gate.id, choice)
      expect(await h.runs()).toHaveLength(1)
      expect(await h.state()).toMatchObject({ budgetCredits: 10, reservedCredits: 10 })
    })
  }

  for (const approvalFirst of [true, false]) test('A12: two replicas race approval and rejection, approve first=' + approvalFirst, async () => {
    const h = await setup('checkpoint', 'simple', 10)
    await h.act('generate_shot_videos', { shots: 'all' })
    await h.settle()
    const gate = (await h.repository.listOpenGates(h.id))[0]!
    const approve = () => h.replica().gates.resolve('acct', 'user', h.id, gate.id, {
      decision: 'approve', grant: true, executionPlan: gate.payload.executionPlan!,
    })
    const decline = () => h.replica().gates.resolve('acct', 'user', h.id, gate.id, { decision: 'reject' })
    const ordered = approvalFirst ? [approve, decline] : [decline, approve]
    const outcomes = await Promise.allSettled(ordered.map(send => send()))
    expect(outcomes.some(o => o.status === 'fulfilled')).toBe(true)
    const status = (await h.repository.findGate(h.id, gate.id))?.status
    expect(['approved', 'rejected']).toContain(status!)
    const runs = status === 'approved' ? 1 : 0
    expect(await h.runs()).toHaveLength(runs)
    expect(await h.state()).toMatchObject({ budgetCredits: 10, reservedCredits: 10 * runs })
    expect(await h.objective()).toMatchObject({ budgetCredits: 10, reservedCredits: 10 * runs })
    expect(await db`select id from agent_tool_calls where session_id=${h.id}`).toHaveLength(runs)
  })

  for (const finite of ['session', 'objective']) test('A13: respect the ' + finite + ' ceiling alone without adding the other', async () => {
    const h = await setup('auto', 'simple', 3)
    if (finite === 'session') await db`update agent_objectives set budget_credits=null where session_id=${h.id}`
    else await db`update agent_sessions set budget_credits=null where id=${h.id}`
    const q = await h.click('one-bound')
    expect(q.executionPlan.quote.increases).toEqual(finite === 'session' ? { session: 7, objective: 0 } : { session: 0, objective: 7 })
    await expect(h.kernel.actions.run('acct', h.id, q)).rejects.toMatchObject({ code: 'AGENT_BUDGET_EXCEEDED' })
    expect((await h.state())?.budgetCredits).toBe(finite === 'session' ? 3 : undefined)
    expect((await h.objective())?.budgetCredits).toBe(finite === 'objective' ? 3 : undefined)
    expect((await h.state())?.reservedCredits).toBe(0)
    expect((await h.objective())?.reservedCredits).toBe(0)
  })

  test('A13: a concurrent model reservation cannot raise the amount the person saw', async () => {
    const { h, main, budget } = await accounting(10)
    const q = await h.click('model-reserve')
    const callId = 'main-between-quote-and-submit'
    expect(await budget.reserve({ ...main, callId })).toBe('reserved')
    await expect(h.kernel.actions.run('acct', h.id, q)).rejects.toMatchObject({ code: 'AGENT_BUDGET_EXCEEDED' })
    expect(await h.runs()).toHaveLength(0)
    expect(await h.state()).toMatchObject({ budgetCredits: 10, reservedCredits: 1 })
    expect(await h.objective()).toMatchObject({ budgetCredits: 10, reservedCredits: 1 })
    const health = (await executionDiagnostics(drizzle({ client: db }) as MinaDbClient, 'acct', h.id))!.health!
    expect(Number(health.modelReserved)).toBe(1)
    expect(Number(health.reserveDifference)).toBe(0)
    await budget.settle({ callId, status: 'released' })
    expect((await h.state())?.reservedCredits).toBe(0)
  })

  test('B13: a blocked result and its outbox roll back together and a retry emits a single notice', async () => {
    const h = await setup()
    const report = () => h.act('report_blocked', { reason: 'Missing footage', needs: ['source footage'] })
    const enqueue = h.repository.enqueueOutbox.bind(h.repository)
    h.repository.enqueueOutbox = async (...args) => {
      await enqueue(...args)
      throw new Error('fail after terminal event')
    }
    await report()
    expect((await h.objective())?.status).not.toBe('blocked')
    expect(await db`select id from agent_outbox where session_id=${h.id}`).toHaveLength(0)
    expect((await h.items()).filter(i => i.payload.type === 'objective_blocked')).toHaveLength(0)
    h.repository.enqueueOutbox = enqueue
    await report()
    expect((await h.objective())?.status).toBe('blocked')
    await Promise.all([h.replica().maintenance.advance(), h.replica().maintenance.advance()])
    expect(await db`select id from agent_outbox where session_id=${h.id} and kind='objective.blocked'`).toHaveLength(1)
    expect((await h.items()).filter(i => i.payload.type === 'objective_blocked')).toHaveLength(1)
    const reportHealth = async () => (await executionDiagnostics(drizzle({ client: db }) as MinaDbClient, 'acct', h.id))?.health
    expect(await reportHealth()).toMatchObject({ incompleteTerminals: 0 })
    await db`delete from agent_outbox where session_id=${h.id} and kind='objective.blocked'`
    expect(await reportHealth()).toMatchObject({ incompleteTerminals: 1 })
  })

  test("C04: maintenance follows the authorized child thread after a revision and only settles an exact trace once", async () => {
    const { h, budget, child } = await accounting(3)
    const request = { ...child, callId: 'reconcile-child' }
    expect(await budget.reserve(request)).toBe('reserved')
    expect(await budget.reserve({ ...request, estimatedCredits: 0.5 })).toBe('not_reusable')
    expect(await budget.reserve({ ...request, outputUnitPrice: 2 })).toBe('not_reusable')
    await budget.settle({ callId: request.callId, status: 'unknown' })
    await h.kernel.sessions.update('acct', h.id, { workGoal: '先修改脚本' })
    await db`insert into agent_llm_calls(id,run_id,thread_id,account_id,message_id,step_id,purpose,request_system,
      request_messages,response_text,finish_reason,input_tokens,output_tokens,total_tokens,duration_ms,started_at,finished_at)
      values (${request.callId},${child.runId},${h.threadId},'acct','msg','agent.step.1','generate','','[]','','stop',1,3,4,10,now(),now())`
    expect(await budget.reconcileSettledTraces({ limit: 10 })).toBe(0)
    expect((await h.state())?.reservedCredits).toBe(1)
    await db`update agent_llm_calls set thread_id=${child.threadId} where id=${request.callId}`
    expect(await budget.reconcileSettledTraces({ limit: 10 })).toBe(1)
    expect(await budget.reconcileSettledTraces({ limit: 10 })).toBe(0)
    expect(await h.state()).toMatchObject({ spentCredits: 0.4, reservedCredits: 0 })
    expect(await h.objective()).toMatchObject({ spentCredits: 0.4, reservedCredits: 0 })
  })

  test("B02/C02: a personal child after completion uses only the session cap, never a completed or a future objective", async () => {
    const { h, budget, child, objective } = await accounting(1)
    await db`update agent_objectives set status='completed' where id=${objective.id}`
    await db`update agent_tool_calls set actor='person', objective_id=null, control_revision=null,
      permission_revision=(select permission_revision from agent_sessions where id=${h.id})
      where session_id=${h.id} and call_id='parent'`
    const request = { ...child, callId: 'personal-child' }
    expect(await budget.reserve(request)).toBe('reserved')
    expect(await budget.reserve({ ...child, callId: 'over-session-limit' })).toBe('exceeded')
    expect(await h.state()).toMatchObject({ reservedCredits: 1 })
    expect(await h.objective()).toMatchObject({ id: objective.id, status: 'completed', spentCredits: 0, reservedCredits: 0 })
    await budget.settle({ callId: request.callId, status: 'settled', inputTokens: 2, outputTokens: 1 })
    expect(await h.state()).toMatchObject({ spentCredits: 0.3, reservedCredits: 0 })
    expect(await budget.objectiveUsage(objective.id)).toMatchObject({ calls: 0 })
    await db`update agent_sessions set permission_revision=permission_revision+1 where id=${h.id}`
    expect(await budget.reserve({ ...child, callId: 'later', platformBilled: false })).toBe('not_active')
  })

  test('V4 media timing bounds a continuation by its predecessor and exposes no task content', async () => {
    const h = await setup('auto', 'simple', 30)
    h.overview.shots.push({ ...shot(2), continues: { shot: 's1' } })
    const request = await h.click('watch-time')
    await h.kernel.actions.run('acct', h.id, request)
    const client = drizzle({ client: db }) as MinaDbClient
    const read = () => executionDiagnostics(client, 'acct', h.id, productionTiming)
    const sentinel = 'private-media-content'
    const second = h.id + '-n2'
    await db`insert into workflows(id,account_id,name,version) values(${h.id},'acct',${sentinel},1)`
    await db`insert into workflow_runs(id, workflow_id, account_id, workflow_version, run_mode, selected_node_id,
      status, created_at, completed_at) values
      (${h.id + '-n1'},${h.id},'acct',1,'node','n1','succeeded','2026-01-01 00:00:00Z','2026-01-01 00:00:08Z'),
      (${second},${h.id},'acct',1,'node','n2','succeeded','2026-01-01 00:00:01Z','2026-01-01 00:00:21Z')`
    await db`insert into tasks(id, account_id, kind, mode, provider, model, status, config, estimated_cost,
      usage_metric, estimated_usage_amount, review_space, created_at, started_at, submitted_at, completed_at)
      values(${h.id},'acct','video_generation','async','dev','dev-video','succeeded',${JSON.stringify({ prompt: sentinel })}::jsonb,
        0,'second',5,${sentinel},'2026-01-01 00:00:09Z','2026-01-01 00:00:12Z',
        '2026-01-01 00:00:13Z','2026-01-01 00:00:20Z')`
    await db`insert into workflow_run_node_tasks(id,workflow_id,workflow_run_id,node_id,task_id)
      values(${h.id},${h.id},${second},'n2',${h.id})`
    await db`insert into task_events(id,task_id,event_type,payload) values
      (${h.id + '-a'},${h.id},'task.media_review.ready',${JSON.stringify({ preparationMs: 2000, name: sentinel })}::jsonb),
      (${h.id + '-b'},${h.id},'task.succeeded',${JSON.stringify({ outputProcessingMs: 250, url: sentinel })}::jsonb)`
    const report = await read()
    expect(report?.timing.targets?.completedBatches).toEqual([
      { plan: request.executionPlan.planId, wallMs: 21000, criticalOrdinals: [0, 1] },
    ])
    expect(report?.timing.targets?.entries).toHaveLength(2)
    expect(report?.timing.targets?.entries[1]).toMatchObject({ dependencies: [0], dependencyOverlapMs: 7000,
      runToTaskMs: 8000, preparationMs: 2000, queueMs: 1000, submissionMs: 1000, submittedToCompletionMs: 7000,
      outputProcessingMs: 250, runMs: 20000 })
    expect(JSON.stringify(report)).not.toContain(sentinel)
    expect(await executionDiagnostics(client, 'other', h.id, productionTiming)).toBeUndefined()
  })

  test("C07: scoped metadata never exports content, expired quotes retain only retry identity, deleted sessions still reconcile", async () => {
    const { h, budget, child } = await accounting(40)
    const client = drizzle({ client: db }) as MinaDbClient
    const sentinel = 'secret-raw-diagnostic'
    const read = () => executionDiagnostics(client, 'acct', h.id)
    h.overview.shots[0]!.title = sentinel
    const quote = await h.click('quote-prune')
    // A pre-upgrade, unconfirmed quote must expire even when the new UI is deployed.
    await db`update agent_execution_plans set body=body-'generation',expires_at=now()-interval '1 minute' where id=${quote.executionPlan.planId}`
    const expired = Date.parse(quote.executionPlan.expiresAt) + 1
    await h.kernel.maintenance.advance()
    await expect(h.kernel.actions.run('acct', h.id, quote)).rejects.toMatchObject({ code: 'AGENT_PLAN_EXPIRED' })
    expect(await h.repository.execution.pruneDeclined(new Date(expired + 1), 20)).toBe(1)
    expect(await h.repository.execution.pruneDeclined(new Date(expired + 1), 20)).toBe(0)
    const [record] = await db`select body, status from agent_execution_plans where id=${quote.executionPlan.planId}`
    expect(record?.status).toBe('expired')
    expect(JSON.stringify(record?.body)).not.toContain(sentinel)
    await expect(h.kernel.actions.run('acct', h.id, quote)).rejects.toMatchObject({ code: 'AGENT_PLAN_EXPIRED' })
    const step = (await h.turn.prepareStep!())!
    await h.turn.entries()
    await h.turn.advance({ stepId: step.stepId, text: sentinel, calls: [] })
    await db`INSERT INTO chat_assistant_runs(id, thread_id, account_id, user_id, user_message_id, assistant_message_id, status, attempt_count)
      VALUES (${h.runId},${h.threadId},'acct','user',${'trigger_' + h.id},${'answer_' + h.id},'succeeded',1)`
    const trace = new DrizzleAgentLlmCallsRepository(client)
    const id = 'private_' + h.id
    const now = new Date()
    const evidence = { id, accountId: 'acct', runId: h.runId, threadId: h.threadId, messageId: 'message', stepId: 'generate',
      requestSystem: sentinel, requestMessages: [], responseText: sentinel, purpose: 'generate' as const, attempt: 1,
      providerName: 'test', credentialSource: 'user' as const, credentialVersionId: sentinel, finishReason: 'stop', durationMs: 5, inputTokens: 20, outputTokens: 5,
      diagnostics: { logicalStepId: step.stepId, toolProtocol: 'native' as const, requestHash: 'f'.repeat(64), usageKnown: true,
        activeAtAdmission: 2, admissionCapacity: 4, queueWaitMs: 1, firstChunkMs: 2, outputMs: 2, cacheReadTokens: 10 },
      startedAt: now, finishedAt: now }
    await trace.insert(evidence)
    const report = await read()
    expect(report?.steps[0]).toMatchObject({ stepId: step.stepId, factsHash: expect.any(String), stateHash: expect.any(String) })
    expect(report?.models[0]).toMatchObject({ stepId: step.stepId, protocol: 'native', requestRetained: true,
      activeAtAdmission: 2, admissionCapacity: 4, queueWaitMs: 1, firstChunkMs: 2, outputMs: 2, cacheReadTokens: 10 })
    expect(report?.timing.calls).toMatchObject([{ durationMs: { p50: 5 }, queueWaitMs: { samples: 1, p95: 1 } }])
    expect(report?.replay).toEqual({ complete: false, reason: 'metadata_only' })
    expect(JSON.stringify(report)).not.toContain(sentinel)
    expect(await executionDiagnostics(client, 'other', h.id)).toBeUndefined()
    await db`update agent_llm_calls set request_details_expired_at=now() where id=${id}`
    await db`delete from agent_llm_call_payloads where call_id=${id}`
    await trace.insert(evidence)
    expect((await read())?.replay).toEqual({ complete: false, reason: 'request_unavailable' })
    expect(await budget.reserve({ ...child, callId: 'late-deleted' })).toBe('reserved')
    await budget.settle({ callId: 'late-deleted', status: 'unknown' })
    await h.kernel.sessions.remove('acct', h.id)
    expect(await read()).toBeUndefined()
    expect(await h.repository.listPurgeableSessions(new Date(expired + 1).toISOString(), 10)).toHaveLength(0)
    await budget.settle({ callId: 'late-deleted', status: 'settled', inputTokens: 1, outputTokens: 2 })
    expect((await db`select reserved_credits, spent_credits from agent_sessions where id=${h.id}`)[0]).toMatchObject({
      reserved_credits: '0.000000', spent_credits: '0.300000',
    })
  })

  test("C06: synthetic envelope, fixed facts, approval, cancellation and stale output replay without keys or providers", async () => {
    const recorded = {
      purchase: 'Generating.<actions>[{"tool":"generate_shot_videos","args":{"shots":"all"}}]</actions>',
      deliver: 'Check delivery.<actions>[{"tool":"finish_work","args":{"summary":"交付","artifactRefs":["production:final"],"unmet":[]}}]</actions>',
    } as const
    const replay = async (scenario: 'scope' | 'pause' | 'stale' | 'current') => {
      const h = await setup('checkpoint')
      const delivery = scenario === 'stale' || scenario === 'current'
      if (delivery) {
        h.overview.shots.splice(0, 1, shot(1, 'selected'))
        h.overview.finalCut = { id: 'cut', status: 'succeeded', mediaObjectId: 'movie', clips: 1,
          clipMedia: [scenario === 'current' ? 'selected' : 'replaced'], createdAt: '2026-11-01T00:00:00Z' }
        h.ports.reader.deliveryGuard = () => async () => true
      }
      const declaration = (await h.turn.prepareStep!())!
      await h.turn.entries()
      const parsed = parseActionReply(delivery ? recorded.deliver : recorded.purchase)
      const answer = await h.turn.advance({ ...parsed, stepId: declaration.stepId })
      const gate = (await h.repository.listOpenGates(h.id))[0]
      if (gate) {
        await h.settle()
        h.overview.shots.push(shot(2))
        const ref = gate.payload.executionPlan!
        await h.replica().gates.resolve('acct', 'user', h.id, gate.id, { decision: 'approve', executionPlan: ref })
        if (scenario === 'pause') await h.replica().sessions.stop('acct', h.id, { cancelJobs: true })
        const id = h.id + '-n1'
        h.backend.spent.set(id, scenario === 'pause' ? 0 : 8)
        await h.replica().signals.targetSettled('workflow_run', id, scenario === 'pause' ? 'cancelled' : 'succeeded')
      }
      const state = (await h.state())!
      const history = await h.items()
      return {
        declared: declaration.tools.map(t => t.name),
        normalized: answer.calls?.map(row => [row.name, row.status]),
        permission: gate ? (await h.repository.findGate(h.id, gate.id))?.status : null,
        accepted: h.submitted.flat(), reserved: state.reservedCredits, spent: state.spentCredits, paused: state.paused,
        decisions: history.filter(i => i.kind === 'notice').map(i => [i.payload.type, i.payload.reason, i.payload.verified]),
        completed: (await h.objective())?.status === 'completed',
      }
    }
    for (const mode of ['scope', 'pause', 'stale', 'current'] as const) {
      const first = await replay(mode)
      expect(await replay(mode)).toEqual(first)
      expect(first.declared).toContain('generate_shot_videos')
      expect(first.reserved).toBe(0)
      expect(first.spent).toBe(mode === 'scope' ? 8 : 0)
      expect(first.paused).toBe(mode === 'pause')
      expect(first.completed).toBe(mode === 'current')
      expect(first.permission).toBe(['scope', 'pause'].includes(mode) ? 'approved' : null)
      expect(first.accepted).toEqual(['scope', 'pause'].includes(mode) ? ['n1'] : [])
    }
  })

  test("C08: bounded duration batches cannot break work and distinguish failure from successful latency", async () => {
    const reports: Record<string, unknown>[] = []
    const observe = executionObserver({ info: fields => { reports.push(fields) } }, 2)
    const labels = { phase: 'quote' as const, entry: 'person' as const }
    observe({ ...labels, ms: 20, outcome: 'ok' })
    observe({ ...labels, ms: 40, outcome: 'failed' })
    observe({ ...labels, ms: 10, outcome: 'ok' })
    expect(reports).toEqual([{ phase: 'quote', entry: 'person', outcome: 'ok', n: 2, p50: 10, p95: 20, unit: 'ms' }])
    expect(await measureExecution(() => { throw new Error('metrics down') }, labels, async () => 'receipt')).toBe('receipt')
  })

  test("C08: reproducible offline measurements for a single shot with a simulated platform receipt", async () => {
    const samples = new Map<string, number[]>()
    const sample = (key: string, value: number) => { const values = samples.get(key) ?? []; values.push(value); samples.set(key, values) }
    const n = 20
    for (let i = 0; i < n; i++) {
      const h = await setup()
      const queries = h.queries()
      const step = (await h.turn.prepareStep!())!
      const entries = await h.turn.entries()
      sample('step_sql_count', h.queries() - queries)
      const native = { system: withMandatoryOutputLanguage(step.system.trim(), 'zh-Hans'), tools: step.tools, messages: renderNativeEntries(entries) }
      const envelope = { system: withMandatoryOutputLanguage(step.system.trim() + '\n\n' + actionProtocol(step.tools, 'zh-Hans'), 'zh-Hans'),
        messages: [...renderEntries(entries), actionReminder('zh-Hans')] }
      for (const [protocol, request] of [['native', native], ['envelope', envelope]] as const) {
        const measurement = measureModelInput(request)
        sample(protocol + '_input_estimate', measurement.estimatedInputTokens)
        sample(protocol + '_input_bytes', Buffer.byteLength(JSON.stringify(request)))
      }
      const start = h.observations().views
      const q = await h.click('bench-' + i)
      sample('quote_overview_reads', h.observations().views - start)
      if (i % 2 === 0) h.repository.insertJob = async () => { throw new Error('simulated pre-seal restart') }
      const result = await h.kernel.actions.run('acct', h.id, q)
      if (i % 2 === 0) {
        expect(result.status).toBe('pending')
        h.deps.now = () => Date.now() + 3 * 60_000
        await h.replica().maintenance.advance()
      } else expect(result.status).toBe('started')
      h.backend.spent.set(h.id + '-n1', 10 - i % 3)
      await h.replica().signals.targetSettled('workflow_run', h.id + '-n1', 'succeeded')
      const totals = (await h.state())!
      sample('simulated_quote_minus_spend_credits', q.executionPlan.quote.credits! - totals.spentCredits)
      expect(totals.reservedCredits).toBe(0)
      expect(await h.runs()).toHaveLength(1)
      for (const timing of h.timings) sample(timing.phase + '_' + timing.outcome + '_ms', timing.ms)
    }
    const report = Object.fromEntries([...samples].map(([key, values]) => [key, percentiles(values)]))
    expect(report.quote_overview_reads).toEqual({ n, p50: 1, p95: 1 })
    expect(report.recovery_ok_ms?.n).toBe(n / 2)
    expect(report.admission_failed_ms?.n).toBe(n / 2)
    expect(report.step_sql_count?.p95).toBeGreaterThan(0)
    console.info('agent.execution.offline', JSON.stringify(report))
  }, 90_000)
})
