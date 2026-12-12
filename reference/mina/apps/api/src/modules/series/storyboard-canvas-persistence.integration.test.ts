import '../../config/load-env'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as Y from 'yjs'
import { eq } from 'drizzle-orm'
import { workflowYjsSnapshots } from '../../db/schema'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { storyboardNodeFingerprint, type StoryboardVideoSync } from '@mina/contracts/modules/series/storyboard-video-sync'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { createWorkflowYDoc, exportWorkflowSnapshotFromYDoc, importWorkflowSnapshotToYDoc } from '../workflows/collaboration/workflow-yjs-document'
import { DrizzleWorkflowYjsRepository } from '../workflows/collaboration/drizzle-workflow-yjs.repository'
import { DrizzleSeriesRepository } from './series.drizzle-repository'
import { StoryDocumentsService } from './story-documents.service'
import { FakeWorkflowDefinitionRepository } from '../../test/doubles/workflows/fake-workflow-definition.repository'
import { FakeProjectRepository } from '../../test/doubles/projects/fake-project.repository'
import { replaceStoryboardShot } from '@mina/contracts/modules/series/storyboard-edit'
import type { StoryboardPromptRevision } from '@mina/contracts/modules/canvas/node-form-revise'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_STORYBOARD_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `storyboard_test_${crypto.randomUUID().replaceAll('-', '')}`
const original = '#shot 1 [sh_0001]\nduration: 5s\n---\nFirst.'
const task = { kind: 'video_generation' as const, provider: 'dev', model: 'dev-video', params: { durationSeconds: 5 }, prompt: 'Old prompt' }
const node: WorkflowCanvasNode = { id: 'video', type: 'video_generation', position: { x: 10, y: 20 }, data: { nodeType: 'video_generation', title: '01', config: { origin: { kind: 'shot', documentId: 'doc', shotId: 'sh_0001' }, task }, mediaView: { taskId: 'finished', outputResourceId: 'output' } } }
const videoSync: StoryboardVideoSync = { documentId: 'doc', workflowId: 'workflow', baseVersion: 1, planId: 'plan', expectedBindings: [{ shotId: 'sh_0001', nodeId: 'video', fingerprint: storyboardNodeFingerprint(node) }],
  items: [{ key: 'shot-1', title: '01', status: 'planned', identity: { kind: 'shot', documentId: 'doc', shotId: 'sh_0001' }, edges: [], report: { adjustments: [], blockedRefs: [], issues: [] }, nodes: [{ key: 'video', title: '01', nodeType: 'video_generation', prompt: 'New prompt', taskDraft: { ...task, prompt: 'New prompt' }, mediaSlots: [], promptMentions: [] }] }] }

describe.skipIf(!databaseUrl)('storyboard and canvas PostgreSQL transaction', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let db: MinaDbClient
  let series: DrizzleSeriesRepository
  let canvas: DrizzleWorkflowYjsRepository

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['workflows', 'episodes', 'story_documents', 'story_document_revisions', 'story_document_proposals', 'workflow_yjs_snapshots', 'workflow_yjs_updates'])
    db = drizzle({ client }) as MinaDbClient
    series = new DrizzleSeriesRepository(db)
    canvas = new DrizzleWorkflowYjsRepository(db)
    await client`INSERT INTO workflows (id, account_id, name, version) VALUES ('workflow', 'account', 'Storyboard test', 1)`
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })
  beforeEach(async () => {
    await client`TRUNCATE story_documents, story_document_revisions, story_document_proposals, workflow_yjs_snapshots, workflow_yjs_updates`
    await series.createDocument({ id: 'doc', accountId: 'account', scope: { type: 'workflow', id: 'workflow' }, docType: 'storyboard', format: 'storyboard', title: 'Storyboard', content: original, timestamp: new Date().toISOString() })
    const y = createWorkflowYDoc()
    importWorkflowSnapshotToYDoc(y, { nodes: [node], edges: [], shotBindings: { 'doc:sh_0001': { video: node.id } } })
    await canvas.saveSnapshot({ workflowId: 'workflow', version: 1, snapshotBin: Y.encodeStateAsUpdate(y.ydoc), stateVector: Y.encodeStateVector(y.ydoc) })
    y.ydoc.destroy()
  })
  const snapshot = async () => {
    const y = createWorkflowYDoc()
    try {
      Y.applyUpdate(y.ydoc, (await canvas.getSnapshot('workflow'))!.snapshotBin)
      for (const update of await canvas.listUpdates('workflow')) Y.applyUpdate(y.ydoc, update.updateBin)
      return exportWorkflowSnapshotFromYDoc(y)
    } finally { y.ydoc.destroy() }
  }
  const formInput = (body = 'Revised from node form.') => {
    const replacement = replaceStoryboardShot(original, 'sh_0001', { body, durationSeconds: 5 })
    if (!replacement.ok) throw new Error('Invalid fixture')
    const storyboardRevision: StoryboardPromptRevision = { documentId: 'doc', workflowId: 'workflow', shotId: 'sh_0001', nodeId: 'video',
      baseVersion: 1, fingerprint: storyboardNodeFingerprint(node), beforeBody: 'First.', body, prompt: 'Revised cinematic prompt.' }
    return { content: replacement.content, expectedVersion: 1, storyboardRevision }
  }
  const documents = () => {
    const workflows = new FakeWorkflowDefinitionRepository()
    return new StoryDocumentsService(series, new FakeProjectRepository(workflows), workflows)
  }
  test('node form acceptance atomically saves prose and prompt, retains output, and rejects replay', async () => {
    const input = formInput()
    const saved = await documents().saveDocument('account', 'doc', input)
    expect(saved).toMatchObject({ version: 2, content: input.content })
    expect((await snapshot()).nodes[0]?.data).toMatchObject({ mediaView: { taskId: 'finished', outputResourceId: 'output' },
      config: { origin: { kind: 'shot', documentId: 'doc', shotId: 'sh_0001' }, task: { ...task, prompt: input.storyboardRevision.prompt } } })
    expect((await snapshot()).shotBindings).toEqual({ 'doc:sh_0001': { video: 'video' } })
    await expect(documents().saveDocument('account', 'doc', input)).rejects.toThrow()
    expect((await series.findDocumentById('account', 'doc'))?.version).toBe(2)
  })
  test('node form conflict rolls back prose, version and revision history', async () => {
    const input = formInput()
    input.storyboardRevision.fingerprint = 'stale-node'
    await expect(documents().saveDocument('account', 'doc', input)).rejects.toThrow()
    expect(await series.findDocumentById('account', 'doc')).toMatchObject({ version: 1, content: original })
    expect((await snapshot()).nodes[0]?.data.config).toMatchObject({ task })
    expect(await client`SELECT id FROM story_document_revisions`).toHaveLength(0)
    expect(await canvas.listUpdates('workflow')).toHaveLength(0)
  })
  test('node form prompt-only refinement advances version and rejects concurrent acceptance', async () => {
    // Normalize the initial source so the prose really is byte-identical.
    const input = formInput('First.')
    await client`UPDATE story_documents SET content = ${input.content} WHERE id = 'doc'`
    const results = await Promise.allSettled([documents().saveDocument('account', 'doc', input), documents().saveDocument('account', 'doc', input)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1)
    expect(await series.findDocumentById('account', 'doc')).toMatchObject({ version: 2, content: input.content })
  })
  test('node form acceptance cannot change another shot or use another workflow', async () => {
    await expect(documents().saveDocument('account', 'doc', { ...formInput(), content: '' })).rejects.toThrow()
    const input = formInput()
    input.storyboardRevision.workflowId = 'another-workflow'
    await expect(documents().saveDocument('account', 'doc', input)).rejects.toThrow()
    expect(await series.findDocumentById('account', 'doc')).toMatchObject({ version: 1, content: original })
  })
  const write = (sync = videoSync) => series.replaceContent({ accountId: 'account', documentId: 'doc', expectedVersion: 1, content: original.replace('First.', 'Revised.'), revisionId: 'revision', timestamp: new Date().toISOString(), videoSync: sync })

  test('commits text and the original video node together without a browser', async () => {
    expect(await write()).toMatchObject({ outcome: 'replaced', document: { version: 2 } })
    expect((await snapshot()).nodes).toHaveLength(1)
    expect((await snapshot()).nodes[0]).toMatchObject({ id: 'video', data: { config: { task: { prompt: 'New prompt' } }, mediaView: { taskId: 'finished' } } })
  })
  test('a node conflict rolls back text, history and canvas updates', async () => {
    await expect(write({ ...videoSync, expectedBindings: [{ shotId: 'sh_0001', nodeId: 'video', fingerprint: 'stale' }] })).rejects.toThrow('while AI was working')
    expect(await series.findDocumentById('account', 'doc')).toMatchObject({ version: 1, content: original })
    expect(await canvas.listUpdates('workflow')).toHaveLength(0)
    expect(await client`SELECT id FROM story_document_revisions`).toHaveLength(0)
  })
  test('bulk revision rejects one stale node without updating any shot, then commits the complete batch', async () => {
    const content = `${original}\n\n#shot 2 [sh_0002]\nduration: 5s\n---\nSecond.`
    const second = structuredClone(node)
    second.id = 'video-2'
    if (second.data.nodeType !== 'video_generation') throw new Error('fixture')
    second.data.config.origin = { kind: 'shot', documentId: 'doc', shotId: 'sh_0002' }
    await client`UPDATE story_documents SET content = ${content} WHERE id = 'doc'`
    const y = createWorkflowYDoc()
    importWorkflowSnapshotToYDoc(y, { nodes: [node, second], edges: [], shotBindings: { 'doc:sh_0001': { video: node.id }, 'doc:sh_0002': { video: second.id } } })
    await canvas.saveSnapshot({ workflowId: 'workflow', version: 1, snapshotBin: Y.encodeStateAsUpdate(y.ydoc), stateVector: Y.encodeStateVector(y.ydoc) })
    y.ydoc.destroy()
    const sync = structuredClone(videoSync)
    sync.expectedBindings.push({ shotId: 'sh_0002', nodeId: second.id, fingerprint: 'stale-second-node' })
    sync.items.push({ ...structuredClone(sync.items[0]!), key: 'shot-2', identity: { kind: 'shot', documentId: 'doc', shotId: 'sh_0002' } })
    sync.items[1]!.nodes[0]!.key = 'second-video'
    const save = () => series.replaceContent({ accountId: 'account', documentId: 'doc', expectedVersion: 1,
      content: content.replace('First.', 'Revised first.').replace('Second.', 'Revised second.'), revisionId: 'bulk-revision',
      timestamp: new Date().toISOString(), videoSync: sync })
    await expect(save()).rejects.toThrow('while AI was working')
    expect(await series.findDocumentById('account', 'doc')).toMatchObject({ version: 1, content })
    expect((await snapshot()).nodes.map(node => node.data.nodeType === 'video_generation' ? node.data.config.task?.prompt : undefined)).toEqual(['Old prompt', 'Old prompt'])
    expect(await client`SELECT id FROM story_document_revisions`).toHaveLength(0)
    expect(await canvas.listUpdates('workflow')).toHaveLength(0)
    sync.expectedBindings[1]!.fingerprint = storyboardNodeFingerprint(second)
    expect(await save()).toMatchObject({ outcome: 'replaced', document: { version: 2 } })
    expect((await snapshot()).nodes.map(node => ({ id: node.id, prompt: node.data.nodeType === 'video_generation' ? node.data.config.task?.prompt : undefined }))).toEqual([
      { id: 'video', prompt: 'New prompt' }, { id: 'video-2', prompt: 'New prompt' },
    ])
    expect(await client`SELECT id FROM story_document_revisions`).toHaveLength(1)
  })
  test('a per-shot plan commits the untouched shot and reports the one edited meanwhile, in one transaction', async () => {
    const content = `${original}\n\n#shot 2 [sh_0002]\nduration: 5s\n---\nSecond.`
    const second = structuredClone(node)
    second.id = 'video-2'
    if (second.data.nodeType !== 'video_generation') throw new Error('fixture')
    second.data.config.origin = { kind: 'shot', documentId: 'doc', shotId: 'sh_0002' }
    await client`UPDATE story_documents SET content = ${content} WHERE id = 'doc'`
    const y = createWorkflowYDoc()
    importWorkflowSnapshotToYDoc(y, { nodes: [node, second], edges: [], shotBindings: { 'doc:sh_0001': { video: node.id }, 'doc:sh_0002': { video: second.id } } })
    await canvas.saveSnapshot({ workflowId: 'workflow', version: 1, snapshotBin: Y.encodeStateAsUpdate(y.ydoc), stateVector: Y.encodeStateVector(y.ydoc) })
    y.ydoc.destroy()
    // Compiling prompts leaves the prose alone, and each shot stands on its own.
    const sync: StoryboardVideoSync = { ...structuredClone(videoSync), perShot: true }
    sync.expectedBindings.push({ shotId: 'sh_0002', nodeId: second.id, fingerprint: 'the-person-edited-this-node-meanwhile' })
    sync.items.push({ ...structuredClone(sync.items[0]!), key: 'shot-2', identity: { kind: 'shot', documentId: 'doc', shotId: 'sh_0002' } })
    sync.items[1]!.nodes[0]!.key = 'second-video'
    const timestamp = new Date().toISOString()
    await series.createProposal({ id: 'proposal', accountId: 'account', documentId: 'doc', baseVersion: 1,
      baseContentHash: 'test', proposedContent: content, sourceMessageId: 'message', timestamp })
    expect(await series.applyProposalContent({ accountId: 'account', documentId: 'doc', proposalId: 'proposal', actorType: 'ai',
      baseVersion: 1, expectedCurrentVersion: 1, changeKind: 'ai', content, revisionId: 'revision', timestamp, videoSync: sync }))
      .toMatchObject({ outcome: 'applied', document: { version: 1 }, skippedShotIds: ['sh_0002'] })
    expect((await snapshot()).nodes.map(node => ({ id: node.id, prompt: node.data.nodeType === 'video_generation' ? node.data.config.task?.prompt : undefined })))
      .toEqual(expect.arrayContaining([{ id: 'video', prompt: 'New prompt' }, { id: 'video-2', prompt: 'Old prompt' }]))
  })
  test('a binding to a deleted node is kept for undo, then dropped with its shot', async () => {
    // The browser deleted the bound node; its binding stays so undo can restore it.
    const y = createWorkflowYDoc()
    Y.applyUpdate(y.ydoc, (await canvas.getSnapshot('workflow'))!.snapshotBin)
    const vector = Y.encodeStateVector(y.ydoc)
    y.nodes.delete('video'); y.nodeFrames.delete('video')
    await canvas.appendUpdate({ id: 'client-delete', workflowId: 'workflow', updateBin: Y.encodeStateAsUpdate(y.ydoc, vector) })
    y.ydoc.destroy()
    expect((await snapshot()).shotBindings).toEqual({})
    await series.replaceContent({ accountId: 'account', documentId: 'doc', expectedVersion: 1, content: '', revisionId: 'revision', timestamp: new Date().toISOString() })
    const stored = createWorkflowYDoc()
    Y.applyUpdate(stored.ydoc, (await canvas.getSnapshot('workflow'))!.snapshotBin)
    for (const update of await canvas.listUpdates('workflow')) Y.applyUpdate(stored.ydoc, update.updateBin)
    expect([...stored.shotBindings.keys()]).toEqual([])
    stored.ydoc.destroy()
  })
  test('a failed outer transaction also rolls back its nested canvas and text writes', async () => {
    await expect(series.withStudioWrite({ accountId: 'account' }, async repository => {
      await repository.replaceContent({ accountId: 'account', documentId: 'doc', expectedVersion: 1, content: '', revisionId: 'revision', timestamp: new Date().toISOString() })
      throw new Error('Interrupted commit')
    })).rejects.toThrow('Interrupted commit')
    expect(await series.findDocumentById('account', 'doc')).toMatchObject({ version: 1 })
    expect((await snapshot()).nodes).toHaveLength(1)
  })
  test('manual insertion and deletion persist bound nodes in the same transaction', async () => {
    const added = original + '\n\n#shot 2 [sh_0002]\nduration: 5s\n---\nSecond.'
    await series.replaceContent({ accountId: 'account', documentId: 'doc', expectedVersion: 1, content: added, revisionId: 'revision1', timestamp: new Date().toISOString() })
    const inserted = await snapshot()
    expect(inserted.nodes).toHaveLength(2)
    expect(Object.keys(inserted.shotBindings).sort()).toEqual(['doc:sh_0001', 'doc:sh_0002'])
    await series.replaceContent({ accountId: 'account', documentId: 'doc', expectedVersion: 2, content: '', revisionId: 'revision2', timestamp: new Date().toISOString() })
    expect((await snapshot()).nodes).toHaveLength(0)
    expect((await snapshot()).shotBindings).toEqual({})
  })
  test('unchanged prose still commits its video prompt and seals a non-replayable receipt', async () => {
    const timestamp = new Date().toISOString()
    await series.createProposal({ id: 'proposal', accountId: 'account', documentId: 'doc', baseVersion: 1,
      baseContentHash: 'test', proposedContent: original, sourceMessageId: 'message', timestamp })
    const input = { accountId: 'account', documentId: 'doc', proposalId: 'proposal', actorType: 'ai' as const,
      baseVersion: 1, expectedCurrentVersion: 1, changeKind: 'ai' as const, content: original, revisionId: 'revision', timestamp, videoSync }
    expect(await series.applyProposalContent(input)).toMatchObject({ outcome: 'applied', document: { version: 1 } })
    expect((await snapshot()).nodes[0]?.data.config).toMatchObject({ task: { prompt: 'New prompt' } })
    const count = (await canvas.listUpdates('workflow')).length
    expect(await series.applyProposalContent(input)).toMatchObject({ outcome: 'proposal_state_conflict' })
    expect(await canvas.listUpdates('workflow')).toHaveLength(count)
  })
  test('a stale storyboard base rolls back even when the caller supplies the latest expected version', async () => {
    await write()
    await expect(series.replaceContent({ accountId: 'account', documentId: 'doc', expectedVersion: 2,
      content: 'Unexpected rewrite', revisionId: 'revision2', timestamp: new Date().toISOString(), videoSync })).rejects.toThrow()
    expect(await series.findDocumentById('account', 'doc')).toMatchObject({ version: 2, content: original.replace('First.', 'Revised.') })
  })
  test('client update appends wait for the canvas transaction lock', async () => {
    let appended = false
    let pending: Promise<unknown> | undefined
    const y = createWorkflowYDoc()
    y.meta.set('concurrent-client', true)
    await db.transaction(async tx => {
      await tx.select().from(workflowYjsSnapshots).where(eq(workflowYjsSnapshots.workflowId, 'workflow')).for('update')
      pending = canvas.appendUpdate({ id: 'client-update', workflowId: 'workflow', updateBin: Y.encodeStateAsUpdate(y.ydoc) }).then(() => { appended = true })
      await new Promise(resolve => setTimeout(resolve, 40))
      expect(appended).toBe(false)
    })
    await pending
    expect(appended).toBe(true)
    y.ydoc.destroy()
  })
})
