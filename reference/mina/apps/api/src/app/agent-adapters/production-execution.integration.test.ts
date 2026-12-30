import { assetReferenceRevision, assetStyleRevision } from '@mina/contracts/modules/story-assets'
import { StoryAssetImageSyncStore } from '../../modules/story-assets/story-asset-image-sync.store'
import { buildReadyMediaObject } from '../../test/builders/media-object-builder'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { MinaDbClient } from '../../db/client'
import { DrizzleAgentPlansRepository } from '../../modules/agent/repositories/drizzle-agent-plans.repository'
import { AgentPlansService } from '../../modules/agent/services/agent-plans.service'
import { DrizzleStoryAssetsRepository } from '../../modules/story-assets/story-assets.drizzle-repository'
import { BillingService } from '../../modules/billing/billing.service'
import { DrizzleBillingRepository } from '../../modules/billing/billing.drizzle-repository'
import { MediaObjectService } from '../../modules/media/media-object.service'
import { PricingService } from '../../modules/pricing/pricing.service'
import { TaskConfigAssembler } from '../../modules/tasks/config/task-config-assembler'
import { ModelRegistry } from '../../modules/tasks/models/model-registry'
import { registerTaskModels } from '../../modules/tasks/models/register-models'
import { OutputPostProcessor } from '../../modules/tasks/output/output-post-processor'
import { TaskOutputFinalizer } from '../../modules/tasks/output/task-output-finalizer'
import { DeterministicVideoFrameGenerator } from '../../modules/tasks/output/video-frame-generator'
import { DrizzleTaskRepository } from '../../modules/tasks/tasks.drizzle-repository'
import { TasksService } from '../../modules/tasks/tasks.service'
import { WorkflowMediaResolver } from '../../modules/workflows/media/workflow-media-resolver'
import { DrizzleWorkflowDefinitionRepository } from '../../modules/workflows/repositories/drizzle-workflow-definition.repository'
import { DrizzleWorkflowNodeTaskRepository } from '../../modules/workflows/repositories/drizzle-workflow-node-task.repository'
import { DrizzleWorkflowRunNodeStateRepository } from '../../modules/workflows/repositories/drizzle-workflow-run-node-state.repository'
import { DrizzleWorkflowRunRepository } from '../../modules/workflows/repositories/drizzle-workflow-run.repository'
import { DrizzleWorkflowYjsRepository } from '../../modules/workflows/collaboration/drizzle-workflow-yjs.repository'
import { WorkflowYjsRoomService } from '../../modules/workflows/collaboration/workflow-yjs-room.service'
import { WorkflowsService } from '../../modules/workflows/workflows.service'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { FakeMediaObjectRepository, FakeObjectStorage, FakePricingRepository, FakeWorkflowRunEventLog } from '../../test/doubles'
import { standaloneProviderRouter } from '../../test/doubles/tasks/standalone-provider-router'
import { createProductionPorts, type ProductionAdapterDeps } from './production'
import { guardProductionAdmission } from './production-admission'

// Real adapters, canvas, transaction boundaries, holds and task worker. Only dev models and local fake media.
const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schema = 'production_admission_' + crypto.randomUUID().replaceAll('-', '')
const session = { accountId: 'owner', userId: 'user', locale: 'en' as const, sessionId: 'session' }
const accountId = session.accountId
let client: ReturnType<typeof postgres>, admin: ReturnType<typeof postgres>, db: MinaDbClient
const openRooms = new Set<WorkflowYjsRoomService>()
const services = () => {
  const models = registerTaskModels(new ModelRegistry())
  const files = new FakeMediaObjectRepository()
  const media = new MediaObjectService(files, new FakeObjectStorage(),
    { fetch: async () => { throw new Error('External fetch disabled.') } })
  const billing = new BillingService(new DrizzleBillingRepository(db),
    { getStorageOverview: async () => ({ planName: 'Free', quotaBytes: 1024, usedBytes: 0 }) })
  const repository = new DrizzleTaskRepository(db)
  const prices = new FakePricingRepository()
  const tasks = new TasksService(repository, new PricingService(prices), standaloneProviderRouter(models), models,
    new TaskOutputFinalizer(media), new OutputPostProcessor(new DeterministicVideoFrameGenerator(media)), undefined, billing)
  const runs = new DrizzleWorkflowRunRepository(db), definitions = new DrizzleWorkflowDefinitionRepository(db)
  const nodeStates = new DrizzleWorkflowRunNodeStateRepository(db)
  const rooms = new WorkflowYjsRoomService(new DrizzleWorkflowYjsRepository(db), undefined, {
    onSnapshotSaved: async ({ timestamp, version, workflowId }) => { await definitions.touch(workflowId, timestamp, version) },
  })
  openRooms.add(rooms)
  const workflows = new WorkflowsService({ definitions, nodeStates, nodeTasks: new DrizzleWorkflowNodeTaskRepository(db), runs },
    tasks, new TaskConfigAssembler(models), new WorkflowMediaResolver(media, tasks), rooms, new FakeWorkflowRunEventLog())
  const assets = new DrizzleStoryAssetsRepository(db)
  const { canvas, reader } = createProductionPorts({ db, imageBindings: new StoryAssetImageSyncStore(db), workflows, workflowDefinitions: definitions, canvasRooms: rooms,
    documents: { findCurrentDocument: async () => undefined }, compositions: { list: async () => [] },
    episodes: { findEpisodeByWorkflow: async () => ({ id: 'e' }) },
    plans: new AgentPlansService(new DrizzleAgentPlansRepository(db)), styles: { find: async () => undefined },
    assets: { listAssets: async () => ({ items: await assets.listAssets({ accountId, scope: { type: 'project', id: 'p' } }) }) },
    generationProfiles: { resolve: async () => undefined, realPersonMode: async () => false,
      realPersonAvailable: async () => false, shotContinuity: async () => true } } as unknown as ProductionAdapterDeps)
  return { canvas, reader, workflows, files, rooms, nodeStates, runs, repository, billing, tasks, prices }
}
const video = (id: string): WorkflowCanvasNode => ({
  id, type: 'video_generation', position: { x: id === 'a' ? 0 : 600, y: 0 },
  data: { nodeType: 'video_generation', title: id, config: { task: { kind: 'video_generation', provider: 'dev', model: 'dev-video',
    prompt: 'take ' + id, params: { durationSeconds: 5, outputLastFrame: true, resolution: '1080p' } } } },
})

const setup = async (nodes?: WorkflowCanvasNode[], edges?: WorkflowCanvasEdge[]) => {
  const h = services()
  const second = video('b')
  if (second.data.nodeType !== 'video_generation') throw new Error()
  second.data.mediaSlots = { firstFrame: [{ id: 'slot-a', slot: 'firstFrame', order: 0, required: true,
    source: { type: 'node_output', nodeId: 'a', resolve: 'current_media', selector: { resourceKind: 'image', role: 'last_frame', index: 0 } } }] }
  const workflow = await h.workflows.createWorkflow({ name: 'shots', nodes: nodes ?? [video('a'), second], edges: edges ?? [
    { id: 'a-b', type: 'media', source: 'a', target: 'b', data: { connection: { kind: 'media_link', targetSlot: 'firstFrame', targetSlotItemId: 'slot-a' } } },
  ] }, accountId)
  const workspace = { workflowId: workflow.id, projectId: 'p', episodeId: 'e' }
  await client`insert into projects(id,account_id,name) values('p','owner','project')`
  await client`insert into project_workflows(project_id,workflow_id) values('p',${workflow.id})`
  await client`insert into episodes(id,account_id,project_id,episode_number,title,workflow_id) values('e','owner','p',1,'episode',${workflow.id})`
  const prepare = (...targets: string[]) => h.canvas.prepareRuns!(session, workspace, targets)
  const step = async (...ids: string[]) => {
    await h.tasks.startQueuedTasks()
    await h.tasks.pollAsyncTasks()
    for (const id of ids) await h.workflows.reconcileRun(id)
  }
  return { ...h, workflow, workspace, prepare, step }
}

if (url) describe('production execution through Drizzle, Yjs and local dev models', () => {
  beforeAll(async () => {
    admin = postgres(url, { onnotice() {} })
    await admin.unsafe('CREATE SCHEMA "' + schema + '"')
    const scoped = new URL(url)
    scoped.searchParams.set('search_path', schema)
    client = postgres(scoped.toString(), { max: 8, onnotice() {} })
    db = drizzle({ client }) as MinaDbClient
    await createSchemaTables(client, ['users', 'accounts', 'projects', 'workflows', 'project_workflows', 'episodes', 'generation_profiles',
      'story_assets', 'story_asset_variants', 'story_asset_images', 'story_asset_voices', 'story_asset_image_sync_jobs', 'media_objects', 'style_profiles', 'agent_plans', 'agent_plan_items',
      'billing_holds', 'billing_transactions', 'tasks', 'task_provider_receipts', 'task_resources', 'workflow_runs', 'workflow_run_nodes', 'workflow_run_edges',
      'workflow_run_node_states', 'workflow_run_node_dependencies', 'workflow_run_node_tasks', 'workflow_yjs_snapshots', 'workflow_yjs_updates'])
  })
  beforeEach(async () => {
    await client`truncate users, accounts, projects, workflows, workflow_runs, tasks cascade`
    await client`insert into users(id,email,display_name,role) values('user','dev@mina.local','Dev','admin')`
    await client`insert into accounts(id,owner_user_id,name,storage_root_prefix,credit_balance) values('owner','user','Owner','test',100000)`
  })
  afterEach(async () => {
    await Promise.all([...openRooms].map(room => room.close()))
    openRooms.clear()
  })
  afterAll(async () => {
    await client.end()
    await admin.unsafe('DROP SCHEMA "' + schema + '" CASCADE')
    await admin.end()
  })

  for (const before of [true, false]) test('A18: cancellation ' + (before ? 'before' : 'after') + ' task creation, before node linking', async () => {
    const h = await setup()
    const [proposal] = await h.prepare('a')
    const run = await db.transaction(tx => proposal!.accept!(tx, 'cancel'))
    let observed = false
    const original = h.repository.create.bind(h.repository)
    h.repository.create = async (...args) => {
      observed = true
      if (before) await h.workflows.cancelRun(run.refId)
      const result = await original(...args)
      if (!before) await h.workflows.cancelRun(run.refId)
      return result
    }
    await run.publish!()
    expect(observed).toBe(true)
    await h.workflows.cancelRun(run.refId)
    expect((await h.workflows.getRun(run.refId)).status).toBe('cancelled')
    expect([...(await client`select status from tasks`)]).toEqual(before ? [] : [{ status: 'cancelled' }])
    expect([...(await client`select status from billing_holds`)]).toEqual(before ? [] : [{ status: 'released' }])
    expect((await h.runs.costReceipt(accountId, h.workflow.id, run.refId))?.spent).toBe(0)
    expect(Number((await client`select credit_balance from accounts`)[0]!.credit_balance)).toBe(100000)
  })

  test('A10/A17: failure after account reservation rolls back the task, ledger and balance together', async () => {
    const h = await setup()
    const [proposal] = await h.prepare('a')
    const run = await db.transaction(tx => proposal!.accept!(tx, 'abort'))
    const original = h.repository.create.bind(h.repository)
    let held = false
    h.repository.create = async (task, resources, charge, admit) => original(task, resources, charge, async tx => {
      held = Boolean(await admit!(tx))
      throw new Error('failure after hold')
    })
    await run.publish!()
    expect(held).toBe(true)
    expect((await h.workflows.getRun(run.refId)).status).toBe('failed')
    expect(await client`select id from tasks`).toHaveLength(0)
    expect(await client`select id from billing_holds`).toHaveLength(0)
    expect(await client`select id from billing_transactions`).toHaveLength(0)
    expect(Number((await client`select credit_balance from accounts`)[0]!.credit_balance)).toBe(100000)
    expect((await h.runs.costReceipt(accountId, h.workflow.id, run.refId))?.spent).toBe(0)
  })

  for (const multiplier of [2, 0.5]) test('A10: a waiting node reprices at task creation ×' + multiplier, async () => {
    const h = await setup()
    const [first, second] = await h.prepare('a', 'b')
    const a = await db.transaction(tx => first!.accept!(tx, 'a'))
    const b = await db.transaction(tx => second!.accept!(tx, 'b'))
    await a.publish!()
    await b.publish!()
    const rates = h.prices.listMatchingRules.bind(h.prices)
    h.prices.listMatchingRules = async query => (await rates(query)).map(rule => ({ ...rule, unitPrice: multiplier * rule.unitPrice }))
    for (let i = 0; i < 8 && (await h.workflows.getRun(b.refId)).status === 'running'; i++) await h.step(a.refId, b.refId)
    expect((await h.workflows.getRun(b.refId)).status).toBe(multiplier > 1 ? 'failed' : 'succeeded')
    expect(await client`select id from tasks`).toHaveLength(multiplier > 1 ? 1 : 2)
    expect(await client`select id from billing_holds`).toHaveLength(multiplier > 1 ? 1 : 2)
    expect((await h.runs.costReceipt(accountId, h.workflow.id, b.refId))?.spent)
      .toBe(multiplier > 1 ? 0 : second!.terms.charges[0]!.credits * multiplier)
  })

  for (const policy of ['fallback', 'fixed', 'latest', 'missing']) test('A09: approved continuation resolves ' + policy, async () => {
    const h = await setup()
    let old: string | undefined
    if (policy !== 'missing') {
      const [original] = await h.prepare('a')
      const prior = await db.transaction(tx => original!.accept!(tx, 'old'))
      await prior.publish!()
      for (let i = 0; i < 8 && (await h.workflows.getRun(prior.refId)).status === 'running'; i++) await h.step(prior.refId)
      old = (await h.workflows.getRun(prior.refId)).nodeStates.a!.taskId
      expect(old).toBeDefined()
    }
    if (policy === 'fixed') {
      const current = await h.workflows.getWorkflow(h.workflow.id, accountId)
      const node = current.nodes.find(n => n.id === 'a')!
      if (node.data.nodeType !== 'video_generation') throw new Error()
      node.data.mediaView = { taskId: old! }
      await h.rooms.replaceSnapshotForWorkflow(current, { nodes: current.nodes, edges: current.edges }, 'pin')
    }
    const [first, second] = await h.prepare('a', 'b')
    const a = await db.transaction(tx => first!.accept!(tx, 'a'))
    const b = await db.transaction(tx => second!.accept!(tx, 'b'))
    await b.publish!()
    expect((await h.workflows.getRun(b.refId)).nodeStates.b?.status).toBe(policy === 'fixed' ? 'running' : 'pending')
    const create = h.repository.create.bind(h.repository)
    if (policy === 'fallback' || policy === 'missing') {
      h.repository.create = async (...args) => {
        if (args[0].idempotencyKey?.includes(a.refId)) throw new Error('failed predecessor')
        return create(...args)
      }
    }
    await a.publish!()
    for (let i = 0; i < 8 && (await h.workflows.getRun(b.refId)).status === 'running'; i++) await h.step(a.refId, b.refId)
    const source = (await h.workflows.getRun(a.refId)).nodeStates.a!.taskId
    expect((await h.workflows.getRun(b.refId)).status).toBe(policy === 'missing' ? 'failed' : 'succeeded')
    const receipt = await h.runs.costReceipt(accountId, h.workflow.id, b.refId)
    if (policy === 'missing') {
      expect(receipt?.spent).toBe(0)
      expect(await client`select id from billing_holds`).toHaveLength(0)
    } else {
      if (policy === 'latest') expect(source).not.toBe(old)
      expect(receipt?.evidence.sources[0]?.sourceTaskId).toBe(policy === 'latest' ? source : old)
    }
  })

  test('an old compiled group cannot add a payable asset image to a video submission', async () => {
    const group: WorkflowCanvasNode = { id: 'legacy', type: 'flow_group', position: { x: 0, y: 0 },
      data: { nodeType: 'flow_group', title: 'Legacy shot', config: {} } }
    const image: WorkflowCanvasNode = { id: 'hidden', type: 'image_generation', parentId: 'legacy', position: { x: 10, y: 30 },
      data: { nodeType: 'image_generation', title: 'Reference', config: {
        task: { kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: 'Hidden', params: { count: 1, size: '1024x1024' } },
        assetBinding: { storyAssetId: 'hero', refKey: 'char_1', variantId: 'base', isPrimary: true, profile: { tags: ['generative-fallback'] } },
      } } }
    const movie = video('movie')
    if (movie.data.nodeType !== 'video_generation') throw new Error('Invalid video fixture.')
    movie.data.mediaSlots = { firstFrame: [{ id: 'first', slot: 'firstFrame', order: 0, required: true, source: { type: 'node_output', nodeId: image.id,
      resolve: 'run_output', selector: { resourceKind: 'image', role: 'generated_image', index: 0 } } }] }
    const h = await setup([group, image, { ...movie, parentId: 'legacy' }], [
      { id: 'image-video', type: 'media', source: image.id, target: movie.id,
        data: { connection: { kind: 'media_link', targetSlot: 'firstFrame', targetSlotItemId: 'first' } } },
    ])
    await expect(h.prepare(group.id)).rejects.toMatchObject({ code: 'plan_changed', message: expect.stringContaining('implicit') })
    expect(await client`select id from workflow_runs`).toHaveLength(0)
    expect(await client`select id from billing_holds`).toHaveLength(0)
    expect(await client`select id from tasks`).toHaveLength(0)
  })

  const images = async (variants = ['base', 'rain']) => {
    const h = await setup([], [])
    const items = variants.map(id => ({
      key: 'item_' + id, title: id, status: 'planned', identity: { kind: 'asset_variant', variantId: id },
      nodes: [{ key: 'node_' + id, nodeType: 'image_generation', title: id, prompt: 'prompt ' + id, promptMentions: [],
        taskDraft: { kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: '', params: { count: 1, size: '1024x1024' } },
        assetBinding: { storyAssetId: 'hero', refKey: 'char_1', variantId: id },
        mediaSlots: id !== 'rain' ? [] : [{ key: 'ref', slot: 'inputImages', order: 0, required: true,
          source: { type: 'plan_node_output', nodeKey: 'node_base' } }] }],
      edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
    }))
    await client`insert into story_assets(id,account_id,scope_type,scope_id,asset_type,name,ref_key)
      values ('hero','owner','project','p','character','Hero','char_1')`
    for (const id of variants) await client`insert into story_asset_variants(id,story_asset_id,account_id,ref_key,state_key,title,is_default)
      values (${id},'hero','owner',${'var_hero-' + id},${id},${id},${id === 'base'})`
    const asset = (await new DrizzleStoryAssetsRepository(db).findAssetById(accountId, 'hero'))!
    for (const item of items) {
      const variant = asset.variants.find(v => v.id === item.identity.variantId)!
      Object.assign(item.nodes[0]!.assetBinding, {
        isPrimary: true, request: { operation: 'create', resultPolicy: 'primary', previousImage: null },
        profile: { tags: [], renderKey: 'identity_anchor', sourceRevision: assetReferenceRevision(asset, variant, 'identity_anchor'),
          styleRevision: assetStyleRevision(undefined) },
      })
    }
    const save = (id: string) => client`insert into agent_plans(id,account_id,project_id,workflow_id,chain_key,status,source_text,plan_graph)
      values (${id},'owner','p',${h.workflow.id},'assets.extract','planned','',${JSON.stringify({ items, imagePurpose: 'batch' })}::jsonb)`
    await save('initial')
    const prepare = h.canvas.prepareAssetRuns!
    const original = await prepare(session, h.workspace, { planId: 'initial' })
    const accept = () => db.transaction(tx => original.targets[0]!.accept!(tx, 'image'))
    return { ...h, save, original, accept, refresh: () => prepare(session, h.workspace, {}, original.targets.map(t => t.terms)),
      latest: () => prepare(session, h.workspace, {}) }
  }

  test('a successful task is still pending its own image binding, not the binding of a different task', async () => {
    const h = await images()
    const base = async () => (await h.reader.overview(session, h.workspace)).assets[0]?.states.find(item => item.ref === 'var_hero-base')?.views?.[0]
    expect((await base())?.phase).toBe('planned')
    const accepted = await h.accept()
    await accepted.publish!()
    expect((await base())?.phase).toBe('running')
    await h.step(accepted.refId)
    const [task] = await client`select id from tasks where status='succeeded'`
    expect(task?.id).toBeTruthy()
    expect(await client`select id from story_asset_image_sync_jobs where run_id=${accepted.refId} and task_id=${task!.id}`).toHaveLength(1)
    const linking = await base()
    expect(linking?.phase).toBe('syncing')
    expect(linking?.bound).toBeUndefined()
    await client`update story_asset_image_sync_jobs set task_id='unrelated' where task_id=${task!.id}`
    expect((await base())?.phase).not.toBe('syncing')
  })

  const uploadBase = async () => {
    await client`insert into media_objects(id,account_id,kind,status,bucket,storage_key,url,origin,purpose,retention)
      values('photo','owner','image','ready','test','photo','/api/media-objects/photo/content','user_upload','workflow_output','persistent')`
    await client`insert into story_asset_images(id,account_id,story_asset_id,variant_id,ref_key,media_object_id,is_primary)
      values('img','owner','hero','base','img_base','photo',true)`
  }

  for (const mode of ['manual', 'agent']) test('asset section uses the supplied main image for remaining work via ' + mode, async () => {
    const h = await images()
    const { sectionId } = await h.canvas.placeAssetImages(session, h.workspace, { planId: 'initial' })
    await uploadBase()
    await h.files.create(buildReadyMediaObject({ accountId, id: 'photo', kind: 'image' }))
    const request = { selectedNodeId: sectionId, idempotencyKey: 'studio:retry' }
    const submit = async () => {
      if (mode === 'manual') return (await h.workflows.createRun(h.workflow.id, request, accountId)).id
      const fresh = await h.latest()
      const accepted = await db.transaction(tx => fresh.targets[0]!.accept!(tx, 'agent'))
      await accepted.publish!()
      return accepted.refId
    }
    const runId = await submit()
    const snapshot = (await h.runs.getSnapshot(runId))!
    expect(snapshot.executableNodeIds).toHaveLength(1)
    const [id] = snapshot.executableNodeIds
    expect(snapshot.nodes.find(n => n.id === id)?.data).toMatchObject({ config: { assetBinding: { variantId: 'rain' } },
      mediaSlots: { inputImages: [{ source: { type: 'media_object', mediaObjectId: 'photo' } }] } })
    expect(snapshot.dependencies).toHaveLength(0)
    expect(snapshot.edges.filter(edge => edge.target === id)).toHaveLength(0)
    expect(await client`select variant_id from story_asset_image_sync_jobs`).toMatchObject([{ variant_id: 'rain' }])
    expect(await client`select config->'media'->'inputImages'->0->>'mediaObjectId' as source from tasks`)
      .toMatchObject([{ source: 'photo' }])
    if (mode === 'manual') {
      expect((await h.workflows.createRun(h.workflow.id, request, accountId)).id).toBe(runId)
      expect(await client`select id from workflow_runs`).toHaveLength(1)
    }
  })

  test('a completed task whose sync receipt was lost is not submitted again by a manual section run', async () => {
    const h = await images()
    const { sectionId } = await h.canvas.placeAssetImages(session, h.workspace, { planId: 'initial' })
    const request = { selectedNodeId: sectionId }
    const first = await h.workflows.createRun(h.workflow.id, request, accountId)
    await h.step(first.id)
    expect(await client`select id from tasks where status='succeeded'`).toHaveLength(1)
    await client`delete from story_asset_image_sync_jobs where variant_id='base'`
    await expect(h.workflows.createRun(h.workflow.id, request, accountId))
      .rejects.toMatchObject({ code: 'WORKFLOW_ASSET_NOTHING_TO_DO' })
    expect(await client`select id from workflow_runs`).toHaveLength(1)
  })

  test('an explicit target still rejects a changed primary without starting work', async () => {
    const h = await images()
    const { sectionId, nodeIds } = await h.canvas.placeAssetImages(session, h.workspace, { planId: 'initial' })
    await uploadBase()
    await expect(h.workflows.createRun(h.workflow.id, { selectedNodeId: sectionId, targetNodeIds: nodeIds }, accountId))
      .rejects.toMatchObject({ code: 'WORKFLOW_ASSET_INPUT_CHANGED' })
    expect(await client`select id from workflow_runs`).toHaveLength(0)
    expect(await client`select id from tasks`).toHaveLength(0)
  })

  test('only one concurrent whole-section submission can start the same unpaid work', async () => {
    const h = await images()
    const { sectionId } = await h.canvas.placeAssetImages(session, h.workspace, { planId: 'initial' })
    const results = await Promise.allSettled(['click1', 'click2'].map(idempotencyKey =>
      h.workflows.createRun(h.workflow.id, { selectedNodeId: sectionId, idempotencyKey }, accountId)))
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'WORKFLOW_ASSET_NOTHING_TO_DO' } })
    expect(await client`select id from workflow_runs`).toHaveLength(1)
    expect(await client`select id from story_asset_image_sync_jobs`).toHaveLength(2)
  })

  test('a manual retry keeps completed work, uses the newly selected image and leaves independent edits alone', async () => {
    const h = await images()
    const { sectionId } = await h.canvas.placeAssetImages(session, h.workspace, { planId: 'initial' })
    await uploadBase()
    await h.files.create(buildReadyMediaObject({ accountId, id: 'replacement', kind: 'image' }))
    await client`insert into media_objects(id,account_id,kind,status,bucket,storage_key,url,origin,purpose,retention)
      values('replacement','owner','image','ready','test','replacement','/replacement','user_upload','workflow_output','persistent')`
    await client`update story_asset_images set is_primary=false where id='img'`
    await client`insert into story_asset_images(id,account_id,story_asset_id,variant_id,ref_key,media_object_id,is_primary)
      values('new-img','owner','hero','base','img_next','replacement',true)`
    await client`insert into story_asset_image_sync_jobs (account_id,run_id,node_id,task_id,asset_id,variant_id,render_key,
      selection_version,is_primary,eligible,status,reason,plan_id,identity_key) values
      ('owner','earlier','first','a','hero','base','identity_anchor',0,true,true,'done','attached','initial','asset_variant:base'),
      ('owner','earlier','second','b','hero','rain','identity_anchor',0,true,true,'skipped','generation_failed','initial','asset_variant:rain'),
      ('owner','separate','third','c','hero','rain','identity_anchor',0,true,true,'skipped','candidate','edit','asset_variant:rain')`
    expect((await h.latest()).targets[0]?.terms.charges).toHaveLength(1)
    const run = await h.workflows.createRun(h.workflow.id, { selectedNodeId: sectionId }, accountId)
    expect(Object.keys(run.nodeStates)).toHaveLength(1)
    expect(await client`select config->'media'->'inputImages'->0->>'mediaObjectId' as source from tasks`)
      .toMatchObject([{ source: 'replacement' }])
  })

  test('a missing source blocks only its dependents while unrelated work proceeds', async () => {
    const h = await images(['base', 'rain', 'independent'])
    const { sectionId } = await h.canvas.placeAssetImages(session, h.workspace, { planId: 'initial' })
    await client`insert into story_asset_image_sync_jobs (account_id,run_id,node_id,task_id,asset_id,variant_id,render_key,
      selection_version,is_primary,eligible,status,reason,plan_id,identity_key) values
      ('owner','earlier','first','a','hero','base','identity_anchor',0,true,true,'skipped','sync_failed','initial','asset_variant:base')`
    expect((await h.latest()).targets[0]?.terms.charges).toHaveLength(1)
    const run = await h.workflows.createRun(h.workflow.id, { selectedNodeId: sectionId }, accountId)
    expect(Object.keys(run.nodeStates)).toHaveLength(1)
    expect(await client`select variant_id from story_asset_image_sync_jobs where run_id=${run.id}`)
      .toMatchObject([{ variant_id: 'independent' }])
    expect(await client`select id from tasks`).toHaveLength(1)
  })

  test('pending, sync failure and candidate receipts block their dependent branch without creating tasks', async () => {
    const h = await images()
    const { sectionId } = await h.canvas.placeAssetImages(session, h.workspace, { planId: 'initial' })
    await client`insert into story_asset_image_sync_jobs (account_id,run_id,node_id,task_id,asset_id,variant_id,render_key,
      selection_version,is_primary,eligible,status,plan_id,identity_key) values
      ('owner','earlier','first','a','hero','base','identity_anchor',0,true,true,'pending','initial','asset_variant:base')`
    for (const reason of [null, 'sync_failed', 'candidate']) {
      if (reason) await client`update story_asset_image_sync_jobs set status='skipped', reason=${reason}`
      await expect(h.workflows.createRun(h.workflow.id, { selectedNodeId: sectionId }, accountId))
        .rejects.toMatchObject({ code: 'WORKFLOW_ASSET_NOTHING_TO_DO' })
      await expect(h.latest()).rejects.toMatchObject({ code: reason ? 'nothing_to_do' : 'already_running' })
    }
    expect(await client`select id from workflow_runs`).toHaveLength(0)
    expect(await client`select id from tasks`).toHaveLength(0)
    expect(await client`select id from billing_holds`).toHaveLength(0)
  })

  test('an upload retires the old batch and replaces an inherited planned source with the actual picture', async () => {
    const h = await images()
    expect(h.original.targets[0]!.terms.charges).toHaveLength(2)
    await uploadBase()
    await expect(h.refresh()).rejects.toMatchObject({ code: 'plan_changed' })
    await expect(h.accept()).rejects.toMatchObject({ code: 'plan_changed' })
    const fresh = await h.latest()
    expect(fresh.targets).toHaveLength(1)
    expect(fresh.targets[0]!.terms.charges).toHaveLength(1)
    expect(await client`select id from workflow_runs`).toHaveLength(0)
    expect(await client`select id from billing_holds`).toHaveLength(0)
    await client`update story_asset_images set updated_at=now() where id='img'`
    await expect(db.transaction(tx => fresh.targets[0]!.accept!(tx, 'old-source'))).rejects.toMatchObject({ code: 'plan_changed' })
    const confirmed = await h.latest()
    await db.transaction(tx => confirmed.targets[0]!.accept!(tx, 'new-source'))
    const nodes = (await h.workflows.getWorkflow(h.workflow.id, accountId)).nodes.filter(node => node.data.nodeType === 'image_generation')
    expect(nodes).toHaveLength(1)
    expect(nodes[0]?.data).toMatchObject({ config: { assetBinding: { variantId: 'rain' } },
      mediaSlots: { inputImages: [{ source: { type: 'media_object', mediaObjectId: 'photo' } }] } })
  })

  test('B15/B16: replacing an image plan or editing a variant cannot substitute content after approval', async () => {
    const h = await images()
    await h.save('newer')
    expect((await h.latest()).targets[0]?.terms.selection.planId).toBe('newer')
    expect((await h.refresh()).targets[0]?.terms.selection.planId).toBe('initial')
    await client`update story_asset_variants set title='Changed', updated_at=now() where id='rain'`
    await expect(h.accept()).rejects.toMatchObject({ code: 'plan_changed' })
    await client`update agent_plans set status='failed' where id='initial'`
    await expect(h.refresh()).rejects.toMatchObject({ code: 'plan_changed' })
    expect(await client`select id from workflow_runs`).toHaveLength(0)
    expect(await client`select id from workflow_yjs_updates`).toHaveLength(0)
    expect(await client`select id from billing_holds`).toHaveLength(0)
  })

  test('A08/B15: the image section, both node authorizations and the durable run commit or roll back together', async () => {
    const h = await images()
    expect(h.original.targets).toHaveLength(1)
    const target = h.original.targets[0]!
    expect(target.terms.charges).toHaveLength(2)
    expect((await h.workflows.getWorkflow(h.workflow.id, accountId)).nodes).toHaveLength(0)
    await expect(db.transaction(async tx => {
      await target.accept!(tx, 'image')
      throw new Error('abort after placement')
    })).rejects.toThrow('abort after placement')
    expect(await client`select id from workflow_runs`).toHaveLength(0)
    expect(await client`select id from workflow_yjs_updates`).toHaveLength(0)
    const accepted = await h.accept()
    expect(await client`select id from workflow_runs`).toHaveLength(1)
    expect(await client`select id from workflow_yjs_updates`).toHaveLength(1)
    const snapshot = await h.runs.getSnapshot(accepted.refId)
    expect(snapshot?.dependencies).toHaveLength(1)
    expect(Object.keys(snapshot!.run.executionConstraints!.nodes).sort()).toEqual(target.terms.charges.map(row => row.key).sort())
    await accepted.publish!()
    expect((await h.workflows.getWorkflow(h.workflow.id, accountId)).nodes).toHaveLength(3)
    expect(await client`select id from tasks`).toHaveLength(1)
  })

  test('A08/A15: two independent quotes for one node cannot both run while the first has no task link', async () => {
    const h = await setup()
    const [[one], [two]] = await Promise.all([h.prepare('a'), h.prepare('a')])
    const submit = (key: string) => db.transaction(tx => (key === 'first' ? one : two)!.accept!(tx, key))
    const keys = ['first', 'second']
    const results = await Promise.allSettled(keys.map(submit))
    const winner = results.findIndex(result => result.status === 'fulfilled')
    const accepted = results[winner]!
    if (accepted.status !== 'fulfilled') throw new Error('A proposal should have been accepted')
    const loser = 1 - winner
    expect(results[loser]).toMatchObject({ status: 'rejected', reason: { code: 'plan_changed' } })
    expect((await submit(keys[winner]!)).refId).toBe(accepted.value.refId)
    expect(await client`select id from workflow_runs`).toHaveLength(1)
    expect(await client`select id from tasks`).toHaveLength(0)
    await accepted.value.publish!()
    for (let i = 0; i < 8 && (await h.workflows.getRun(accepted.value.refId)).status === 'running'; i++) {
      await h.step(accepted.value.refId)
    }
    expect((await h.workflows.getRun(accepted.value.refId)).status).toBe('succeeded')
    // The earlier quote cannot make the newly satisfied target missing again.
    await expect(submit(keys[loser]!)).rejects.toMatchObject({ code: 'plan_changed' })
    expect(await client`select id from workflow_runs`).toHaveLength(1)
    expect(await client`select id from tasks`).toHaveLength(1)
    expect(await client`select id from billing_holds`).toHaveLength(1)
  })

  test('A08: project inheritance and canvas overrides are rechecked inside admission, including a first insert', async () => {
    const h = await setup()
    const [proposal] = await h.prepare('a')
    const commit = () => db.transaction(tx => proposal!.accept!(tx, 'key'))
    await client`insert into generation_profiles(id,account_id,project_id,real_person_mode) values('gp','owner','p',true)`
    await expect(commit()).rejects.toMatchObject({ code: 'plan_changed' })
    await client`insert into generation_profiles(id,account_id,workflow_id,real_person_mode) values('gw','owner',${h.workflow.id},false)`
    await expect(db.transaction(tx => guardProductionAdmission(tx, 'other', h.workspace, false))).rejects.toMatchObject({ code: 'plan_changed' })
    const run = await commit()
    expect((await commit()).refId).toBe(run.refId)
    expect(await client`select id from workflow_runs`).toHaveLength(1)
    expect(await client`select id from tasks`).toHaveLength(0)
  })

  test('A09/A15/A17: cross-run continuation waits, selects the new tail and records only actual local task charges', async () => {
    const h = await setup()
    await expect(h.prepare('b')).rejects.toMatchObject({ code: 'plan_changed' })
    const [first, second] = await h.prepare('a', 'b')
    expect(first!.terms.charges[0]!.credits).toBeGreaterThan(0)
    const a = await db.transaction(tx => first!.accept!(tx, 'start'))
    const b = await db.transaction(tx => second!.accept!(tx, 'continue'))
    await b.publish!()
    expect((await h.workflows.getRun(b.refId)).nodeStates.b?.status).toBe('pending')
    await a.publish!()
    for (let i = 0; i < 8 && (await h.workflows.getRun(b.refId)).status === 'running'; i++) await h.step(a.refId, b.refId)
    const start = await h.workflows.getRun(a.refId), end = await h.workflows.getRun(b.refId)
    expect(start.status).toBe('succeeded')
    expect(end.status).toBe('succeeded')
    const receipt = await h.runs.costReceipt(accountId, h.workflow.id, b.refId)
    expect(receipt).toMatchObject({ spent: second!.terms.charges[0]!.credits, evidence: { sources: [{
      nodeId: 'a', sourceTaskId: start.nodeStates.a!.taskId, taskId: end.nodeStates.b!.taskId, slot: 'firstFrame',
    }] } })
    expect(JSON.stringify(receipt)).not.toContain('://')
    expect(await client`select id from billing_holds where status='captured'`).toHaveLength(2)
  })
})
