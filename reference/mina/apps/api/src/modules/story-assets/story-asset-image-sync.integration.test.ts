import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { Hono } from 'hono'
import { assetReferenceRevision, assetStyleRevision, type StoryAssetBinding } from '@mina/contracts/modules/story-assets'
import type { Task } from '@mina/contracts/modules/tasks'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeStoryAssetImageSync } from '../../db/upgrade-story-asset-image-sync'
import type { CreateRunWithSnapshotInput } from '../workflows/repositories/workflow-run.repository'
import { DrizzleWorkflowRunRepository } from '../workflows/repositories/drizzle-workflow-run.repository'
import { DrizzleWorkflowNodeTaskRepository } from '../workflows/repositories/drizzle-workflow-node-task.repository'
import { createWorkflowsRoutes } from '../workflows/workflows.routes'
import type { WorkflowsService } from '../workflows/workflows.service'
import type { AccountsService } from '../accounts/accounts.service'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import { DrizzleStoryAssetsRepository } from './story-assets.drizzle-repository'
import { StoryAssetsService } from './story-assets.service'
import type { MediaObjectService } from '../media/media-object.service'
import type { ProjectRepository } from '../projects/projects.repository'
import type { WorkflowDefinitionRepository } from '../workflows/repositories/workflow-definition.repository'
import { DrizzleTaskRepository } from '../tasks/tasks.drizzle-repository'
import { taskIdForCreateInput } from '../tasks/task-identity'
import { taskResourceFromOutput } from '../tasks/resources'
import { MAX_SYNC_FAILURES, StoryAssetImageSyncFailure, StoryAssetImageSyncStore } from './story-asset-image-sync.store'
import { StoryAssetImageSyncService } from './story-asset-image-sync.service'
import { NoopStoryAssetWorkflowEventPublisher } from './story-asset-workflow-event-publisher'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `image_sync_${crypto.randomUUID().replaceAll('-', '')}`
const tables = ['accounts', 'projects', 'workflows', 'project_workflows', 'story_assets', 'story_asset_variants', 'story_asset_images', 'story_asset_voices',
  'style_profiles', 'media_objects', 'tasks', 'task_resources', 'task_provider_receipts', 'workflow_runs', 'workflow_run_nodes',
  'workflow_run_edges', 'workflow_run_node_states', 'workflow_run_node_dependencies', 'workflow_run_node_tasks', 'story_asset_image_sync_jobs']

describe.skipIf(!url)('silent story asset image synchronization', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let runs: DrizzleWorkflowRunRepository, tasks: DrizzleTaskRepository, assets: DrizzleStoryAssetsRepository, store: StoryAssetImageSyncStore
  let target: StoryAssetBinding
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const connection = new URL(url!); connection.searchParams.set('search_path', scope)
    client = postgres(connection.toString(), { max: 4, onnotice: () => {} })
    await createSchemaTables(client, tables)
    db = drizzle({ client }) as MinaDbClient
    runs = new DrizzleWorkflowRunRepository(db); tasks = new DrizzleTaskRepository(db)
    assets = new DrizzleStoryAssetsRepository(db); store = new StoryAssetImageSyncStore(db)
  })
  beforeEach(async () => {
    await client.unsafe(`TRUNCATE ${tables.join(',')} CASCADE`)
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix,credit_balance) VALUES('owner','author','Test','test',0),('other','other','Other','other',0)`
    await client`INSERT INTO workflows(id,account_id,name,version) VALUES('canvas','owner','Test',1),('foreign-canvas','owner','Foreign',1)`
    await client`INSERT INTO story_assets(id,account_id,scope_type,scope_id,asset_type,name,ref_key,description) VALUES('hero','owner','workflow','canvas','character','Hero','char_1','Original identity')`
    await client`INSERT INTO story_asset_variants(id,story_asset_id,account_id,ref_key,state_key,title,is_default) VALUES('base','hero','owner','var_hero-base','base','Base',true)`
    const asset = (await assets.findAssetById('owner', 'hero'))!
    target = { storyAssetId: asset.id, refKey: asset.refKey, variantId: 'base', isPrimary: true,
      profile: { renderKey: 'identity_anchor', sourceRevision: assetReferenceRevision(asset, asset.variants[0]!, 'identity_anchor'),
        styleRevision: assetStyleRevision(undefined), tags: ['identity_anchor'] } }
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })
  const input = (id: string, binding = target, canvas = 'canvas'): CreateRunWithSnapshotInput => ({
    run: { id, accountId: 'owner', workflowId: canvas, workflowVersion: 1, selectedNodeId: 'node', runMode: 'isolated_node',
      status: 'running', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    snapshotNodes: [{ id: 'node', type: 'image_generation', position: { x: 0, y: 0 }, data: { nodeType: 'image_generation', title: 'Hero',
      config: { assetBinding: structuredClone(binding), task: { kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: 'Hero', params: {} } } } }],
    snapshotEdges: [], executableNodeIds: ['node'], dependencies: [],
  })
  const submit = async (id: string, binding = target) => {
    await runs.createRunWithSnapshot(input(id, binding))
    return (await client`SELECT * FROM story_asset_image_sync_jobs WHERE run_id=${id}`)[0]
  }
  const complete = async (runId: string) => {
    const taskId = taskIdForCreateInput('owner', `workflow_run:${runId}:node:node`), now = new Date().toISOString()
    const task: Task = { id: taskId, accountId: 'owner', kind: 'image_generation', mode: 'sync', provider: 'dev', model: 'dev-image', status: 'queued',
      config: { kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: 'Hero', params: {},
        media: { inputImages: [], referenceAudios: [], referenceImages: [], referenceVideos: [] } },
      cost: { estimatedCost: 0, usage: { amount: 1, metric: 'image' } }, createdAt: now, updatedAt: now, retryCount: 0 }
    await tasks.create(task, [])
    await new DrizzleWorkflowNodeTaskRepository(db).linkNodeTask({ workflowId: 'canvas', workflowRunId: runId, nodeId: 'node', taskId })
    const mediaId = `media_${runId}`
    await client`INSERT INTO media_objects(id,account_id,kind,status,bucket,storage_key,url,origin,purpose,retention)
      VALUES(${mediaId},'owner','image','ready','test',${mediaId},${`/api/media-objects/${mediaId}/content`},'generated','workflow_output','persistent')`
    const claimed = (await tasks.claimQueuedTask(taskId, 60))!
    const running = await tasks.update({ ...claimed, status: 'running' })
    const output = { resources: [{ id: `${taskId}:image:0`, kind: 'image' as const, role: 'generated_image' as const,
      index: 0, mediaObjectId: mediaId, url: `/api/media-objects/${mediaId}/content` }], variables: {} }
    const finish = () => tasks.completeWithResources({ ...running, status: 'succeeded', output, completedAt: new Date().toISOString() },
      output.resources.map(resource => taskResourceFromOutput(taskId, 'owner', resource)))
    return { finish, mediaId, taskId }
  }
  const primary = async () => (await assets.findAssetById('owner', 'hero'))!.images.find(image => image.isPrimary)

  const sync = async () => new StoryAssetImageSyncService(store, new NoopStoryAssetWorkflowEventPublisher()).advance()
  const job = async (id: string) => (await client`SELECT * FROM story_asset_image_sync_jobs WHERE run_id=${id}`)[0]

  test('reruns preserve immutable image refs, previous files and task history', async () => {
    await submit('first'); const first = await complete('first'); await first.finish()
    await store.promoteCompletedTasks()
    const replicas = await Promise.all([store.syncNext(), new StoryAssetImageSyncStore(db).syncNext()])
    expect(replicas.filter(Boolean)).toHaveLength(1)
    const original = (await primary())!
    await submit('second'); const second = await complete('second'); await second.finish(); await sync()
    const images = (await assets.findAssetById('owner', 'hero'))!.images
    expect(images).toHaveLength(2)
    expect(images.find(i => i.refKey === original.refKey)).toMatchObject({ id: original.id, mediaObjectId: first.mediaId, isPrimary: false })
    expect(images.find(i => i.isPrimary)).toMatchObject({ mediaObjectId: second.mediaId })
    expect(await client`SELECT id FROM media_objects WHERE status='ready'`).toHaveLength(2)
    expect(await client`SELECT id FROM task_resources WHERE direction='output'`).toHaveLength(2)
    expect((await runs.getSnapshot('first'))!.nodes[0]!.data.config).toHaveProperty('assetBinding')
  })
  test.each(['asset', 'state'] as const)('a deleted %s before submission does not reject generation or create sync work', async kind => {
    if (kind === 'asset') await client`UPDATE story_assets SET deleted_at=now() WHERE id='hero'`
    else await client`UPDATE story_asset_variants SET deleted_at=now() WHERE id='base'`
    expect(await submit('missing')).toBeUndefined()
    const output = await complete('missing'); await output.finish(); await sync()
    expect((await tasks.findById(output.taskId))?.status).toBe('succeeded')
    expect(await client`SELECT id FROM story_asset_images`).toHaveLength(0)
    expect(await client`SELECT id FROM story_asset_image_sync_jobs`).toHaveLength(0)
  })
  test.each(['asset', 'state'] as const)('deleting a %s while generating silently skips synchronization', async kind => {
    await submit('deleted'); const output = await complete('deleted')
    if (kind === 'asset') await client`UPDATE story_assets SET deleted_at=now() WHERE id='hero'`
    else await client`UPDATE story_asset_variants SET deleted_at=now() WHERE id='base'`
    await output.finish(); await sync()
    expect((await job('deleted'))?.reason).toBe('target_deleted')
    expect((await tasks.findById(output.taskId))?.status).toBe('succeeded')
    expect(await client`SELECT id FROM story_asset_images`).toHaveLength(0)
  })
  test('foreign-account and cross-canvas associations are ignored without rejecting generation', async () => {
    await runs.createRunWithSnapshot(input('wrong-canvas', target, 'foreign-canvas'))
    await runs.createRunWithSnapshot({ ...input('other-account'), run: { ...input('other-account').run, accountId: 'other' } })
    expect(await client`SELECT id FROM workflow_runs`).toHaveLength(2)
    expect(await client`SELECT id FROM story_asset_image_sync_jobs`).toHaveLength(0)
  })
  test('a same-name replacement asset never receives an old node output', async () => {
    await client`UPDATE story_assets SET deleted_at=now() WHERE id='hero'`
    await client`INSERT INTO story_assets(id,account_id,scope_type,scope_id,asset_type,name,ref_key) VALUES('replacement','owner','workflow','canvas','character','Hero','char_1')`
    await submit('old'); const output = await complete('old'); await output.finish(); await sync()
    expect(await client`SELECT id FROM story_asset_images`).toHaveLength(0)
  })
  test('manual main-image selection prevents all later reruns from adding candidates', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    const image = (await primary())!
    await assets.setPrimaryImage({ accountId: 'owner', storyAssetId: 'hero', variantId: 'base', imageId: image.id, timestamp: new Date().toISOString() })
    for (const id of ['rerun-one', 'rerun-two', 'rerun-three']) {
      await submit(id); const output = await complete(id); await output.finish(); await sync()
      expect((await job(id))?.reason).toBe('manual_selection')
    }
    const images = (await assets.findAssetById('owner', 'hero'))!.images
    expect(images).toHaveLength(1); expect(images[0]!.mediaObjectId).toBe(seed.mediaId)
    expect((await client`SELECT is_auto_managed FROM story_asset_images`)[0]!.is_auto_managed).toBe(false)
    expect(await client`SELECT id FROM media_objects`).toHaveLength(4)
  })
  test('an edit the person asked for replaces their chosen image and keeps the old one; the next fill is fenced again', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    const chosen = (await primary())!
    await assets.setPrimaryImage({ accountId: 'owner', storyAssetId: 'hero', variantId: 'base', imageId: chosen.id, timestamp: new Date().toISOString() })
    expect((await submit('edit', { ...target, replacePrimary: true }))?.replace_primary).toBe(true)
    const edit = await complete('edit'); await edit.finish(); await sync()
    expect((await job('edit'))?.reason).toBe('replaced')
    // The replacement is the person's request, but no longer a choice that holds generated images back.
    expect(await store.keptChoices('owner', ['base'])).toEqual([])
    const images = (await assets.findAssetById('owner', 'hero'))!.images
    expect(images.map(image => [image.mediaObjectId, image.isPrimary]).sort()).toEqual([[edit.mediaId, true], [seed.mediaId, false]])
    // The replacement is automatic again: an ordinary later fill updates it.
    await submit('later'); const later = await complete('later'); await later.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(later.mediaId)
  })
  test('an edit replaces a main image the system made itself: the old one stays as an ordinary image', async () => {
    // The common case (canary 2026-11-24): the state's main image is automatic, so the state already
    // holds the one automatic image its view allows.
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(seed.mediaId)
    await submit('edit', { ...target, replacePrimary: true }); const edit = await complete('edit'); await edit.finish(); await sync()
    expect((await job('edit'))).toMatchObject({ status: 'done', reason: 'replaced' })
    const rows = await client<{ media_object_id: string; is_primary: boolean; is_auto_managed: boolean }[]>`SELECT media_object_id, is_primary, is_auto_managed FROM story_asset_images WHERE deleted_at IS NULL ORDER BY created_at`
    expect([...rows] as unknown).toEqual([
      { media_object_id: seed.mediaId, is_primary: false, is_auto_managed: false },
      { media_object_id: edit.mediaId, is_primary: true, is_auto_managed: true },
    ])
    await submit('later'); const later = await complete('later'); await later.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(later.mediaId)
    expect((await assets.findAssetById('owner', 'hero'))!.images.map(image => image.mediaObjectId)).toContain(seed.mediaId)
  })
  test('an attachment ended by a conflict waits as a candidate and can be adopted', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    await submit('blocked'); const blocked = await complete('blocked'); await blocked.finish()
    await store.promoteCompletedTasks()
    const pending = (await job('blocked'))!
    await client`UPDATE story_asset_image_sync_jobs SET status = 'retry' WHERE id = ${pending.id}`
    await store.skipConflict(Number(pending.id))
    expect(await job('blocked')).toMatchObject({ status: 'skipped', reason: 'sync_conflict' })
    const [candidate] = await store.candidates('owner', ['base'])
    expect(candidate).toMatchObject({ mediaObjectId: blocked.mediaId, reason: 'sync_conflict' })
    await expect(store.adopt('owner', candidate!.id, write => db.transaction(async tx => {
      await write(tx)
      throw new Error('revoked adoption')
    }))).rejects.toThrow('revoked adoption')
    expect((await store.candidates('owner', ['base'])).some(c => c.id === candidate!.id)).toBe(true)
    expect(await store.adopt('owner', candidate!.id, write => db.transaction(write))).toBeTruthy()
    expect((await primary())?.mediaObjectId).toBe(blocked.mediaId)
  })
  test('every job that reaches its end is announced after commit, and its state can be read', async () => {
    const settled: number[] = []
    store.observeSettled(ids => { settled.push(...ids) })
    try {
      await submit('announced'); const done = await complete('announced')
      const pending = (await job('announced'))!
      expect(await store.jobState('owner', Number(pending.id))).toBe('pending')
      expect(await store.jobState('other', Number(pending.id))).toBeUndefined()
      await done.finish(); await sync()
      expect(settled).toContain(Number(pending.id))
      expect(await store.jobState('owner', Number(pending.id))).toBe('ended')
      // A run that failed ends its job when promoted, and that is announced too.
      await submit('failing'); const failing = await complete('failing')
      await client`UPDATE tasks SET status = 'failed' WHERE id = ${failing.taskId}`
      await store.promoteCompletedTasks()
      expect(settled).toContain(Number((await job('failing'))!.id))
    } finally { store.observeSettled(() => {}) }
  })
  test('images kept back by the person\'s choice wait as candidates until one is adopted', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    await assets.setPrimaryImage({ accountId: 'owner', storyAssetId: 'hero', variantId: 'base', imageId: (await primary())!.id, timestamp: new Date().toISOString() })
    const kept: string[] = []
    for (const id of ['kept-one', 'kept-two']) { await submit(id); const output = await complete(id); await output.finish(); await sync(); kept.push(output.mediaId) }
    expect(await store.keptChoices('owner', ['base'])).toEqual(['base'])
    const candidates = await store.candidates('owner', ['base'])
    expect(candidates.map(candidate => candidate.mediaObjectId).sort()).toEqual([...kept].sort())
    expect(candidates.every(candidate => candidate.reason === 'manual_selection')).toBe(true)
    expect(await store.candidates('other', ['base'])).toEqual([])
    const chosen = candidates.find(candidate => candidate.mediaObjectId === kept[0])!
    expect(await store.adopt('owner', chosen.id)).toBeTruthy()
    expect((await primary())?.mediaObjectId).toBe(kept[0])
    expect((await assets.findAssetById('owner', 'hero'))!.images.find(image => image.mediaObjectId === seed.mediaId)?.isPrimary).toBe(false)
    // Adopted is no longer waiting, and cannot be adopted twice; the other still waits.
    expect((await store.candidates('owner', ['base'])).map(candidate => candidate.mediaObjectId)).toEqual([kept[1]!])
    expect(await store.adopt('owner', chosen.id)).toBeFalsy()
    expect(await store.adopt('other', (await store.candidates('owner', ['base']))[0]!.id)).toBeFalsy()
  })
  test('manual choice during generation fences the already-submitted result', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    await submit('pending'); const pending = await complete('pending')
    await assets.setPrimaryImage({ accountId: 'owner', storyAssetId: 'hero', variantId: 'base', imageId: (await primary())!.id, timestamp: new Date().toISOString() })
    await pending.finish(); await sync()
    expect((await job('pending'))?.reason).toBe('manual_selection')
    expect((await primary())?.mediaObjectId).toBe(seed.mediaId)
  })
  test('deleting or moving a primary selects its successor under the same lock', async () => {
    for (const id of ['v1', 'v2', 'v3']) {
      await submit(id); const result = await complete(id); await result.finish(); await sync()
    }
    const args = { accountId: 'owner', storyAssetId: 'hero', timestamp: new Date().toISOString() }
    const original = (await primary())!
    await assets.softDeleteImage({ ...args, imageId: original.id })
    const next = (await primary())!
    expect(next.id).not.toBe(original.id)
    await client`INSERT INTO story_asset_variants(id,story_asset_id,account_id,ref_key,state_key,title,is_default)
      VALUES('alt','hero','owner','var_hero-alt','alt','Alt',false)`
    await assets.updateImage({ ...args, imageId: next.id, variantId: 'alt', isPrimary: true })
    const asset = (await assets.findAssetById('owner', 'hero'))!
    expect(asset.images.filter(i => i.isPrimary).map(i => i.variantId).sort()).toEqual(['alt','base'])
    expect(await assets.updateImage({ ...args, imageId: next.id, expectedVariantId: 'base', isPrimary: false })).toBeUndefined()
  })

  test('a chat adoption checks the prior selection and rolls back with a revoked call. A late render cannot replace it', async () => {
    const service = new StoryAssetsService(assets, { getReadyMediaObject: async () => ({ kind: 'image' }) } as unknown as MediaObjectService,
      {} as ProjectRepository, {} as WorkflowDefinitionRepository)
    for (const id of ['first', 'second']) await client`INSERT INTO media_objects(id,account_id,kind,status,bucket,storage_key,url,origin,purpose,retention)
      VALUES(${id},'owner','image','ready','test',${id},${'/api/media-objects/' + id + '/content'},'user_upload','chat_attachment','persistent')`
    const adopt = (mediaObjectId: string, commit: import('../../db/client').CommitWrite) =>
      service.bindImage('owner', 'hero', { mediaObjectId, variantId: 'base', isPrimary: true }, commit)
    await expect(adopt('first', write => db.transaction(async tx => {
      await write(tx)
      throw new Error('lost lease')
    }))).rejects.toThrow('lost lease')
    expect((await assets.findAssetById('owner', 'hero'))?.images).toHaveLength(0)
    await submit('pending')
    const pending = await complete('pending')
    await expect(adopt('first', async write => {
      await adopt('second', perform => db.transaction(perform))
      return db.transaction(write)
    })).rejects.toMatchObject({ code: 'STORY_ASSET_VARIANT_STATE_CONFLICT' })
    await pending.finish()
    await sync()
    expect((await job('pending'))?.reason).toBe('manual_selection')
    expect((await assets.findAssetById('owner', 'hero'))?.images).toMatchObject([{ mediaObjectId: 'second', isPrimary: true, supplied: true }])
  })
  test('explicitly adding an existing generated image through asset management retains it without duplicates', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    const service = new StoryAssetsService(assets, { getReadyMediaObject: async () => ({ kind: 'image' }) } as unknown as MediaObjectService,
      {} as ProjectRepository, {} as WorkflowDefinitionRepository)
    await service.bindImage('owner', 'hero', { mediaObjectId: seed.mediaId, variantId: 'base' })
    expect((await client`SELECT is_auto_managed FROM story_asset_images`)[0]!.is_auto_managed).toBe(false)
    await submit('next'); const next = await complete('next'); await next.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(seed.mediaId)
    expect((await assets.findAssetById('owner', 'hero'))!.images).toHaveLength(1)
  })
  test('user-added images survive automatic replacement and explicit edits stop automatic management', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    await client`INSERT INTO media_objects(id,account_id,kind,status,bucket,storage_key,url,origin,purpose,retention)
      VALUES('upload','owner','image','ready','test','upload','/api/media-objects/upload/content','upload','asset','persistent')`
    await client`INSERT INTO story_asset_images(id,story_asset_id,variant_id,account_id,media_object_id,ref_key,is_primary)
      VALUES('manual-image','hero','base','owner','upload','img_manual',false)`
    await submit('next'); const next = await complete('next'); await next.finish(); await sync()
    expect((await assets.findAssetById('owner', 'hero'))!.images).toHaveLength(3)
    expect((await primary())?.mediaObjectId).toBe(next.mediaId)
    const primaryId = (await primary())!.id
    await assets.updateImage({ accountId: 'owner', storyAssetId: 'hero', imageId: primaryId, profile: { tags: ['user-kept'], renderKey: 'identity_anchor' }, timestamp: new Date().toISOString() })
    await submit('after-edit'); const edited = await complete('after-edit'); await edited.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(next.mediaId)
    expect((await assets.findAssetById('owner', 'hero'))!.images.find(image => image.id === 'manual-image')?.mediaObjectId).toBe('upload')
  })
  test('deleting the automatic primary image prevents in-flight and later runs from restoring it', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    await submit('pending'); const pending = await complete('pending')
    await assets.softDeleteImage({ accountId: 'owner', storyAssetId: 'hero', imageId: (await primary())!.id, timestamp: new Date().toISOString() })
    await pending.finish(); await sync()
    await submit('next'); const next = await complete('next'); await next.finish(); await sync()
    expect((await assets.findAssetById('owner', 'hero'))!.images).toHaveLength(0)
    expect((await job('next'))?.reason).toBe('manual_selection')
  })
  test.each(['content', 'style'] as const)('changed %s retains generated files in task history without adding stale asset candidates', async kind => {
    await submit('stale'); const stale = await complete('stale')
    if (kind === 'content') await client`UPDATE story_assets SET description='Changed identity' WHERE id='hero'`
    else await client`INSERT INTO style_profiles(id,account_id,scope_type,scope_id,summary,image_profile,video_profile)
      VALUES('style','owner','workflow','canvas','Changed',${JSON.stringify({ prompt: 'Changed style' })}::jsonb,${JSON.stringify({ prompt: 'Video' })}::jsonb)`
    await stale.finish(); await sync()
    expect((await job('stale'))?.reason).toBe('requirements_changed')
    expect((await assets.findAssetById('owner', 'hero'))!.images).toHaveLength(0)
    expect((await tasks.findById(stale.taskId))?.output?.resources[0]?.mediaObjectId).toBe(stale.mediaId)
  })
  test('older completion cannot overwrite a newer actual generation request', async () => {
    await submit('older'); const older = await complete('older')
    await submit('newer'); const newer = await complete('newer')
    await newer.finish(); await sync(); await older.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(newer.mediaId)
    expect((await job('older'))?.reason).toBe('superseded')
    expect((await assets.findAssetById('owner', 'hero'))!.images).toHaveLength(1)
  })
  test('failed newer requests keep the current image and still fence late older results', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    await submit('older'); const older = await complete('older')
    await submit('failed'); const failed = await complete('failed')
    await client`UPDATE tasks SET status='failed' WHERE id=${failed.taskId}`
    await older.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(seed.mediaId)
    expect((await job('failed'))?.reason).toBe('generation_failed')
  })
  test('a stale plan or changed selection is refused before any workflow or task can start', async () => {
    const request = { operation: 'regenerate', resultPolicy: 'primary', previousImage: null } as const
    await expect(submit('stale', { ...target, request, profile: { ...target.profile!, sourceRevision: 'obsolete' } }))
      .rejects.toMatchObject({ code: 'WORKFLOW_ASSET_INPUT_CHANGED' })
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    await expect(submit('changed', { ...target, request })).rejects.toMatchObject({ code: 'WORKFLOW_ASSET_INPUT_CHANGED' })
    await client`update story_assets set deleted_at=now() where id='hero'`
    await expect(submit('deleted', { ...target, request })).rejects.toMatchObject({ code: 'WORKFLOW_ASSET_INPUT_CHANGED' })
    expect(await client`select id from workflow_runs`).toHaveLength(1)
  })
  test('a double upload of the same first picture is idempotent and deletion invalidates the edit base', async () => {
    const service = new StoryAssetsService(assets, { getReadyMediaObject: async () => ({ kind: 'image' }) } as unknown as MediaObjectService,
      {} as ProjectRepository, {} as WorkflowDefinitionRepository)
    await client`INSERT INTO media_objects(id,account_id,kind,status,bucket,storage_key,url,origin,purpose,retention)
      VALUES('upload','owner','image','ready','test','upload','/api/media-objects/upload/content','upload','asset','persistent')`
    const upload = () => service.bindImage('owner', 'hero', { mediaObjectId: 'upload', variantId: 'base', isPrimary: true })
    const [a, b] = await Promise.all([upload(), upload()])
    expect(a.images).toHaveLength(1)
    expect(a.images[0]!.id).toBe(b.images[0]!.id)
    const value = input('old-base', { ...target, request: { operation: 'edit', resultPolicy: 'candidate', sourceImage: a.images[0]!.refKey } })
    const { data } = value.snapshotNodes[0]!
    if (data.nodeType !== 'image_generation') throw new Error('expected image')
    data.mediaSlots = { inputImages: [{ id: 'slot', slot: 'inputImages', order: 0, required: true,
      source: { type: 'media_object', mediaObjectId: 'upload' } }] }
    await assets.softDeleteImage({ accountId: 'owner', storyAssetId: 'hero', imageId: a.images[0]!.id, timestamp: new Date().toISOString() })
    await expect(runs.createRunWithSnapshot(value)).rejects.toMatchObject({ code: 'WORKFLOW_ASSET_INPUT_CHANGED' })
  })
  test('an invalid input file prevents starting any part of the render', async () => {
    const value = input('missing-media', { ...target, request: { operation: 'create', resultPolicy: 'primary' } })
    const { data } = value.snapshotNodes[0]!
    if (data.nodeType !== 'image_generation') throw new Error('expected image')
    data.mediaSlots = { inputImages: [{ id: 'slot', slot: 'inputImages', order: 0, required: true,
      source: { type: 'media_object', mediaObjectId: 'removed' } }] }
    await expect(runs.createRunWithSnapshot(value)).rejects.toMatchObject({ code: 'WORKFLOW_ASSET_INPUT_CHANGED' })
    expect(await client`select id from workflow_runs`).toHaveLength(0)
  })
  test('a failed sibling cannot turn a partially attached plan item into a new batch', async () => {
    await submit('first'); const first = await complete('first'); await first.finish(); await sync()
    await submit('second')
    await client`update story_asset_image_sync_jobs set plan_id='plan', identity_key='asset_variant:base', node_id=run_id`
    const receipt = async () => (await store.planReceipts('owner', 'plan')).get('asset_variant:base')
    expect(await receipt()).toBe('pending')
    await client`update story_asset_image_sync_jobs set status='skipped',reason='generation_failed' where run_id='second'`
    expect(await receipt()).toBe('partial')
  })
  test('requeue keeps a newer manual selection, and a partial adoption ends retry for the entire task', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    const original = (await primary())!
    const submitted = await submit('failed-sync', { ...target, replacePrimary: true })
    const output = await complete('failed-sync'); await output.finish(); await store.promoteCompletedTasks()
    const id = Number(submitted!.id)
    for (let i = 0; i < MAX_SYNC_FAILURES; i++) await store.deferFailure(id)
    await assets.setPrimaryImage({ accountId: 'owner', storyAssetId: 'hero', variantId: 'base', imageId: original.id, timestamp: new Date().toISOString() })
    expect(await store.retrySync('owner', 'hero', id)).toBe(true)
    await sync()
    expect((await primary())?.id).toBe(original.id)
    expect((await job('failed-sync'))?.reason).toBe('manual_selection')
    const next = await submit('multi'); const multi = await complete('multi')
    await multi.finish(); await addSecondOutput(multi); await store.promoteCompletedTasks()
    for (let i = 0; i < MAX_SYNC_FAILURES; i++) await store.deferFailure(Number(next!.id))
    expect(await store.adopt('owner', String(next!.id) + '.1')).toBeDefined()
    expect(await store.retrySync('owner', 'hero', Number(next!.id))).toBe(false)
    expect((await primary())?.mediaObjectId).toBe('extra')
  })
  test('exhausted sync can recover the original file without creating or paying for a new task', async () => {
    const submitted = await submit('exhaust'); const result = await complete('exhaust')
    await result.finish(); await store.promoteCompletedTasks()
    for (let i = 0; i < MAX_SYNC_FAILURES; i++) await store.deferFailure(Number(submitted!.id))
    expect(await job('exhaust')).toMatchObject({ status: 'skipped', reason: 'sync_failed' })
    expect(await store.candidates('owner', ['base'])).toMatchObject([{ reason: 'sync_failed', mediaObjectId: result.mediaId }])
    expect(await store.retrySync('other', 'hero', Number(submitted!.id))).toBe(false)
    expect(await store.retrySync('owner', 'hero', Number(submitted!.id))).toBe(true)
    expect(await store.retrySync('owner', 'hero', Number(submitted!.id))).toBe(false)
    await sync()
    expect((await primary())?.mediaObjectId).toBe(result.mediaId)
    expect(await client`select id from tasks`).toHaveLength(1)
  })
  test('candidate and additions never compete with each other or alter an automatic primary', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    const original = (await primary())!
    const candidate = input('candidate', { ...target, request: { operation: 'edit', resultPolicy: 'candidate' } })
    const data = candidate.snapshotNodes[0]!.data
    if (data.nodeType !== 'image_generation') throw new Error('expected image')
    data.config.planItemRef = { planId: 'plan', identityKey: 'asset_variant:base' }
    await runs.createRunWithSnapshot(candidate)
    const result = await complete('candidate')
    expect((await store.planReceipts('owner', 'plan')).get('asset_variant:base')).toBe('pending')
    const extra = { ...target, request: { operation: 'create', resultPolicy: 'additional' } as const }
    await submit('one', extra); const one = await complete('one')
    await submit('two', extra); const two = await complete('two')
    await two.finish(); await sync(); await result.finish(); await sync(); await one.finish(); await sync()
    expect((await primary())?.refKey).toBe(original.refKey)
    expect((await assets.findAssetById('owner','hero'))!.images.map(i => i.mediaObjectId).sort()).toEqual([seed.mediaId, one.mediaId, two.mediaId].sort())
    const candidates = await store.candidates('owner', ['base'])
    expect(candidates).toMatchObject([{ mediaObjectId: result.mediaId, reason: 'candidate' }])
    expect((await store.planReceipts('owner', 'plan')).get('asset_variant:base')).toBe('candidate')
    await store.adopt('owner', candidates[0]!.id)
    expect((await primary())?.mediaObjectId).toBe(result.mediaId)
    expect((await store.planReceipts('owner', 'plan')).get('asset_variant:base')).toBe('bound')
    expect((await assets.findAssetById('owner','hero'))!.images).toHaveLength(4)
    const [card] = await assets.listAssets({ accountId: 'owner', scope: (await assets.findAssetById('owner','hero'))!.scope, coversOnly: true })
    expect(card?.imageCount).toBe(4)
    expect(card?.images.map(image => image.mediaObjectId)).toEqual([result.mediaId])
  })
  test('dismissal is scoped to the waiting output and preserves the original task', async () => {
    await submit('option', { ...target, request: { operation: 'edit', resultPolicy: 'candidate' } })
    const result = await complete('option')
    await result.finish(); await sync()
    const [candidate] = await store.candidates('owner', ['base'])
    expect(await store.dismiss('other', 'hero', candidate!.id)).toBeUndefined()
    expect(await store.dismiss('owner', 'hero', candidate!.id)).toBeTruthy()
    expect(await store.adopt('owner', candidate!.id)).toBeUndefined()
    expect(await store.candidates('owner', ['base'])).toEqual([])
    expect(await client`select id from media_objects where id=${result.mediaId} and status='ready'`).toHaveLength(1)
  })
  test('non-default states update their own automatic current image', async () => {
    await client`INSERT INTO story_asset_variants(id,story_asset_id,account_id,ref_key,state_key,title,is_default,inherits_from_variant_id)
      VALUES('costume','hero','owner','var_hero-costume','costume','Wedding',false,'base')`
    const hero = (await assets.findAssetById('owner', 'hero'))!, costume = hero.variants.find(variant => variant.id === 'costume')!
    const binding = { ...target, variantId: costume.id, profile: { ...target.profile!, sourceRevision: assetReferenceRevision(hero, costume, 'identity_anchor') } }
    await submit('first', binding); const first = await complete('first'); await first.finish(); await sync()
    await submit('next', binding); const next = await complete('next'); await next.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(next.mediaId)
    expect((await assets.findAssetById('owner', 'hero'))!.images).toHaveLength(2)
  })
  test('ordering spans different episode canvases sharing the same project asset', async () => {
    await client`INSERT INTO projects(id,account_id,name) VALUES('project','owner','Project')`
    await client`INSERT INTO project_workflows(project_id,workflow_id) VALUES('project','canvas'),('project','foreign-canvas')`
    await client`UPDATE story_assets SET scope_type='project',scope_id='project' WHERE id='hero'`
    await submit('one'); const one = await complete('one')
    await runs.createRunWithSnapshot(input('two', target, 'foreign-canvas')); const two = await complete('two')
    await two.finish(); await sync(); await one.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(two.mediaId)
  })
  test('additional pictures preserve each previous version without changing the main image', async () => {
    await client`UPDATE story_asset_variants SET production_context=${JSON.stringify({ references: [
      { renderKey: 'side_view', title: 'Side', description: 'Side view' },
    ] })}::jsonb WHERE id='base'`
    const hero = (await assets.findAssetById('owner', 'hero'))!
    const binding = { ...target, isPrimary: false, profile: { ...target.profile!, renderKey: 'side_view',
      sourceRevision: assetReferenceRevision(hero, hero.variants[0]!, 'side_view') } }
    await submit('side-one', binding); const first = await complete('side-one'); await first.finish(); await sync()
    await submit('side-two', binding); const second = await complete('side-two'); await second.finish(); await sync()
    const images = (await assets.findAssetById('owner', 'hero'))!.images
    expect(images).toHaveLength(2); expect(images.map(i => i.mediaObjectId)).toContain(second.mediaId)
    expect(images[0]!.isPrimary).toBe(false)
    await assets.updateImage({ accountId: 'owner', storyAssetId: 'hero', imageId: images[0]!.id,
      profile: { ...binding.profile, description: 'Manually retained' }, timestamp: new Date().toISOString() })
    await submit('side-three', binding); const third = await complete('side-three'); await third.finish(); await sync()
    expect((await assets.findAssetById('owner', 'hero'))!.images).toHaveLength(3)
    expect((await job('side-three'))?.status).toBe('done')
    await submit('anchor'); const anchor = await complete('anchor'); await anchor.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(anchor.mediaId)
  })
  test('secondary anchor outputs cannot demote the automatic primary', async () => {
    await submit('main'); const main = await complete('main'); await main.finish(); await sync()
    expect(await submit('secondary', { ...target, isPrimary: false })).toBeDefined()
    const secondary = await complete('secondary'); await secondary.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(main.mediaId)
  })
  test('recovery terminates orphaned work whose execution no longer exists', async () => {
    await submit('orphan')
    await client`UPDATE story_asset_image_sync_jobs SET run_id='missing-run' WHERE run_id='orphan'`
    await store.promoteCompletedTasks()
    expect((await job('missing-run'))?.reason).toBe('generation_failed')
  })
  test('sync failure rolls back association updates but never the successful generation', async () => {
    await submit('seed'); const seed = await complete('seed'); await seed.finish(); await sync()
    await submit('retry'); const output = await complete('retry'); await output.finish(); await store.promoteCompletedTasks()
    await client.unsafe(`CREATE FUNCTION reject_image_sync() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic sync failure'; END $$`)
    await client.unsafe('CREATE TRIGGER reject_image_sync BEFORE UPDATE ON story_asset_images FOR EACH ROW EXECUTE FUNCTION reject_image_sync()')
    try { await expect(store.syncNext()).rejects.toBeInstanceOf(StoryAssetImageSyncFailure) }
    finally { await client.unsafe('DROP TRIGGER reject_image_sync ON story_asset_images'); await client.unsafe('DROP FUNCTION reject_image_sync()') }
    expect((await primary())?.mediaObjectId).toBe(seed.mediaId)
    expect((await tasks.findById(output.taskId))?.status).toBe('succeeded')
    const id = Number((await job('retry'))!.id)
    for (let attempt = 0; attempt < 3; attempt++) await store.deferFailure(id)
    expect((await job('retry'))?.attempts).toBe(3)
    await client`UPDATE story_asset_image_sync_jobs SET available_at=now() WHERE id=${id}`
    await sync()
    expect((await primary())?.mediaObjectId).toBe(output.mediaId)
    expect(await client`SELECT id FROM tasks`).toHaveLength(2)
  })
  async function addSecondOutput(output: { taskId: string }) {
    await client`INSERT INTO media_objects(id,account_id,kind,status,bucket,storage_key,url,origin,purpose,retention)
      VALUES('extra','owner','image','ready','test','extra','/api/media-objects/extra/content','generated','workflow_output','persistent')`
    const second = { id: `${output.taskId}:image:1`, kind: 'image', role: 'generated_image', index: 1, mediaObjectId: 'extra', url: '/api/media-objects/extra/content' }
    await client`UPDATE tasks SET output=jsonb_set(output,'{resources}',(output->'resources') || ${JSON.stringify([second])}::jsonb) WHERE id=${output.taskId}`
  }
  test('each candidate in a batch can be adopted independently and only once', async () => {
    await submit('multiple', { ...target, request: { operation: 'edit', resultPolicy: 'candidate' } })
    const output = await complete('multiple'); await output.finish()
    await addSecondOutput(output)
    await sync()
    const candidates = await store.candidates('owner', ['base'])
    expect(candidates.map(item => item.mediaObjectId)).toEqual([output.mediaId, 'extra'])
    const second = candidates[1]!.id
    expect(await store.adopt('owner', second)).toBeTruthy()
    expect((await primary())?.mediaObjectId).toBe('extra')
    expect(await store.adopt('owner', second)).toBeUndefined()
    expect(await store.candidates('owner', ['base'])).toEqual([candidates[0]!])
    expect(await store.adopt('owner', candidates[0]!.id)).toBeTruthy()
    expect((await primary())?.mediaObjectId).toBe(output.mediaId)
    expect(await store.candidates('owner', ['base'])).toEqual([])
    expect((await assets.findAssetById('owner', 'hero'))!.images).toHaveLength(2)
  })
  test('only the first stable output becomes the current asset result; every output stays in history', async () => {
    await submit('multiple'); const output = await complete('multiple'); await output.finish()
    await addSecondOutput(output)
    await sync()
    expect((await assets.findAssetById('owner', 'hero'))!.images).toHaveLength(2)
    expect((await primary())?.mediaObjectId).toBe(output.mediaId)
    expect((await tasks.findById(output.taskId))?.output?.resources).toHaveLength(2)
  })
  test('group reuse is silent, preserves original pending sync and does not duplicate task links', async () => {
    await submit('original'); const original = await complete('original'); await original.finish()
    await submit('reuse')
    await sync()
    expect((await primary())?.mediaObjectId).toBe(original.mediaId)
    expect(await new DrizzleWorkflowNodeTaskRepository(db).recordReusedTask({ workflowId: 'canvas', workflowRunId: 'reuse', nodeId: 'node', taskId: original.taskId })).toBe(true)
    await sync()
    expect((await job('reuse'))?.reason).toBe('reused')
    expect(await client`SELECT id FROM workflow_run_node_tasks`).toHaveLength(1)
    expect((await assets.findAssetById('owner', 'hero'))!.images).toHaveLength(1)
  })
  test.each(['state', 'content', 'style'] as const)('group reuse rejects changed %s provenance', async change => {
    await submit('original'); const original = await complete('original'); await original.finish(); await sync()
    let binding = structuredClone(target)
    if (change === 'state') {
      await client`INSERT INTO story_asset_variants(id,story_asset_id,account_id,ref_key,state_key,title,is_default)
        VALUES('costume','hero','owner','var_hero-costume','costume','Costume',false)`
      const hero = (await assets.findAssetById('owner', 'hero'))!
      binding = { ...binding, variantId: 'costume', profile: { ...binding.profile!, sourceRevision: assetReferenceRevision(hero, hero.variants.find(v => v.id === 'costume')!, 'identity_anchor') } }
    } else if (change === 'content') binding.profile!.sourceRevision = 'different-content'
    else binding.profile!.styleRevision = 'different-style'
    await submit('reuse', binding)
    expect(await new DrizzleWorkflowNodeTaskRepository(db).recordReusedTask({ workflowId: 'canvas', workflowRunId: 'reuse', nodeId: 'node', taskId: original.taskId })).toBe(false)
  })
  test('terminal cleanup preserves active work, one latest fence, manual pictures and every media file', async () => {
    await submit('older'); const older = await complete('older')
    await submit('middle'); const middle = await complete('middle'); await middle.finish(); await sync()
    await submit('latest'); const latest = await complete('latest'); await latest.finish(); await sync()
    await client`UPDATE story_asset_image_sync_jobs SET updated_at=now()-interval '10 days'`
    await client`UPDATE story_asset_image_sync_jobs SET plan_id='prior', identity_key='item' WHERE run_id='middle'`
    expect(await store.cleanup(new Date(Date.now() - 7 * 86400000))).toBe(1)
    expect(await job('middle')).toBeUndefined()
    expect((await store.planReceipts('owner', 'prior')).get('item')).toBe('bound')
    expect((await store.planReceipts('other', 'prior')).size).toBe(0)
    expect((await job('older'))?.status).toBe('waiting')
    expect((await job('latest'))?.status).toBe('done')
    await older.finish(); await sync()
    expect((await primary())?.mediaObjectId).toBe(latest.mediaId)
    expect((await job('older'))?.reason).toBe('superseded')
    expect(await client`SELECT id FROM media_objects`).toHaveLength(3)
    expect(await client`SELECT id FROM task_resources`).toHaveLength(3)
    await submit('reuse')
    expect(await new DrizzleWorkflowNodeTaskRepository(db).recordReusedTask({ workflowId: 'canvas', workflowRunId: 'reuse', nodeId: 'node', taskId: middle.taskId })).toBe(true)
    expect((await job('reuse'))?.reason).toBe('reused')
  })
  test('cleanup is bounded and deleted destinations need no permanent ordering fence', async () => {
    await submit('first'); const first = await complete('first'); await first.finish(); await sync()
    await submit('second'); const second = await complete('second'); await second.finish(); await sync()
    await client`UPDATE story_assets SET deleted_at=now() WHERE id='hero'`
    await client`UPDATE story_asset_image_sync_jobs SET updated_at=now()-interval '10 days'`
    expect(await store.cleanup(new Date(), 1)).toBe(1)
    expect(await store.cleanup(new Date())).toBe(1)
    expect(await client`SELECT id FROM media_objects WHERE status='ready'`).toHaveLength(2)
  })
  test('the repeatable development upgrade removes obsolete tables without rewriting existing work', async () => {
    await submit('schema')
    await client.unsafe('CREATE TABLE asset_publications(id text)')
    await client.unsafe('CREATE TABLE task_completion_events(task_id text)')
    await upgradeStoryAssetImageSync(client)
    expect((await client`SELECT to_regclass('asset_publications') AS old, to_regclass('task_completion_events') AS events`)[0])
      .toMatchObject({ old: 'asset_publications', events: 'task_completion_events' })
    await upgradeStoryAssetImageSync(client, { dropLegacyTables: true })
    await upgradeStoryAssetImageSync(client, { dropLegacyTables: true })
    expect((await job('schema'))?.status).toBe('pending')
    expect((await client`SELECT to_regclass('asset_publications') AS old, to_regclass('task_completion_events') AS events`)[0]).toMatchObject({ old: null, events: null })
  })
  test('removed publication endpoints have no public status or action surface', async () => {
    const app = new Hono().route('/workflows', createWorkflowsRoutes({} as WorkflowsService, {} as AccountsService, {} as AccessAuthorizer))
    for (const suffix of ['', '/retry', '/adopt']) {
      const response = await app.request(`/workflows/canvas/nodes/node/asset-publication${suffix}`, { method: suffix ? 'POST' : 'GET' })
      expect(response.status).toBe(404)
    }
  })
})
