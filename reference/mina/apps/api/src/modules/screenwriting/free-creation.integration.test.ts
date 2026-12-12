import { afterAll,beforeAll,describe,expect,test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { eq } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { scriptCastEntries,scriptDocuments,scriptStageRuns,scriptStepRuns,scriptStepRunOutputs } from '../../db/schema'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleScreenwritingRepository } from './screenwriting.drizzle-repository'
import { ScriptDocumentsService } from './services/script-documents.service'
import { ScriptCastService } from './services/script-cast.service'
import type { ScriptModelGateway } from './capability/model-gateway'
import { readScriptUserMessage } from './capability/context-assembler'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `free_creation_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('free creation persistence', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let repository: DrizzleScreenwritingRepository, documents: ScriptDocumentsService
  const timestamp = new Date().toISOString()
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 5, onnotice: () => {} })
    await createSchemaTables(client, ['accounts', 'scripts', 'script_playbooks', 'script_playbook_stages', 'script_documents', 'script_document_versions', 'script_document_proposals', 'script_document_proposal_revisions', 'script_configuration_requests', 'script_cast_entries', 'script_episodes', 'script_sessions', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs', 'script_step_run_outputs'])
    await client.unsafe("INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('author', 'user', 'Author', 'author')")
    db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleScreenwritingRepository(db); documents = new ScriptDocumentsService(repository)
    await repository.createScript({ accountId: 'author', id: 'story', title: '自由创作', locale: 'zh-Hans', timestamp })
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })
  test('final schema stores arbitrary author prose and versions directly', async () => {
    const content = '作者自己的 🐈 标题\n姓名＝阿岚；$schema 是台词。'
    await repository.createDocument({ accountId: 'author', scriptId: 'story', id: 'source', docType: 'custom_material', title: '自定义材料', content, versionId: 'source-v1', timestamp })
    expect(await documents.get('author', 'source')).toMatchObject({ version: 1, content, contentFormat: 'freeform' })
    expect(await repository.findDocumentVersion('author', 'source', 1)).toMatchObject({ content })
  })
  test('a restored version brings back the basis it was written from', async () => {
    await repository.createEpisodes({ accountId: 'author', episodes: [{ id: 'episode', scriptId: 'story', number: 1, title: '第一集' }], timestamp })
    const outline = await repository.createDocument({ accountId: 'author', scriptId: 'story', id: 'outline', docType: 'episode_beatsheet', episodeId: 'episode', contentFormat: 'freeform', bodySectionId: 'sec_body', title: '细纲', content: '阿岚离开。没有标记。', versionId: 'outline-v1', timestamp })
    const body = await repository.createDocument({ accountId: 'author', scriptId: 'story', id: 'body', docType: 'episode_screenplay', episodeId: 'episode', contentFormat: 'freeform', bodySectionId: 'sec_body', title: '正文', content: '阿岚：走吧。', versionId: 'body-v1', timestamp })
    await documents.finalize('author', outline.id)
    await repository.replaceDocument({ accountId: 'author', documentId: body.id, expectedVersion: 1, content: '阿岚：走吧。', basisRefs: { [outline.id]: 1 }, actorType: 'ai', changeKind: 'ai', versionId: 'body-v2', timestamp })
    await documents.finalize('author', body.id)
    expect(await repository.findDocumentVersion('author', body.id, 2)).toMatchObject({ basisRefs: { [outline.id]: 1 } })
    await documents.save({ accountId: 'author', documentId: outline.id, expectedVersion: 1, content: '阿岚留下。' }); await documents.finalize('author', outline.id)
    await repository.replaceDocument({ accountId: 'author', documentId: body.id, expectedVersion: 2, content: '阿岚：我留下。', basisRefs: { [outline.id]: 2 }, actorType: 'ai', changeKind: 'ai', versionId: 'body-v3', timestamp })
    // A manual edit keeps the basis; a restore brings back the restored version's.
    expect(await documents.save({ accountId: 'author', documentId: body.id, expectedVersion: 3, content: '阿岚：我真的留下。' })).toMatchObject({ basisRefs: { [outline.id]: 2 } })
    await documents.restore({ accountId: 'author', documentId: body.id, expectedCurrentVersion: 4, sourceVersion: 2 })
    expect(await documents.get('author', body.id)).toMatchObject({ version: 5, content: '阿岚：走吧。', basisRefs: { [outline.id]: 1 } })
    await expect(documents.save({ accountId: 'author', documentId: body.id, expectedVersion: 1, content: '过时保存' })).rejects.toMatchObject({ code: 'SCRIPT_DOCUMENT_VERSION_CONFLICT' })
    expect(await repository.findDocument('stranger', body.id)).toBeUndefined()
  })
  test('arbitrary character fields, evidence, account isolation, explicit merge and cross-worker idempotence', async () => {
    let calls = 0
    const gateway: ScriptModelGateway = {
      async extractStructuredData(input) {
        calls++
        return { value: input.schema.parse({ characters: [
          { name: '阿岚🐈', aliases: ['岚'], description: '旅人', attributes: { 魔法: { 元素: ['风', '雨'] } }, sourceDocumentId: 'source', quote: '姓名＝阿岚', uncertainty: '' },
          { name: '未具名的旅人', aliases: [], description: '可能是阿岚', attributes: {}, sourceDocumentId: 'invented', quote: '', uncertainty: '身份不确定' },
        ] }), usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 } }
      }, async generateCreativeText() { throw new Error('unused') },
    }
    const service = new ScriptCastService(db, gateway), second = new ScriptCastService(db, gateway)
    const request = { requestId: 'extract-one', documentIds: ['source'], instruction: '保留魔法设定' }
    const attempts = await Promise.allSettled([service.extract('author', 'story', request), second.extract('author', 'story', request)])
    expect(attempts.some(item => item.status === 'fulfilled')).toBe(true)
    expect(calls).toBe(1)
    let entries = await service.extract('author', 'story', request)
    expect(calls).toBe(1); expect(entries).toHaveLength(2)
    const first = entries.find(item => item.sources.length)!, other = entries.find(item => !item.sources.length)!
    expect(first).toMatchObject({ status: 'candidate', attributes: { 魔法: { 元素: ['风', '雨'] } }, sources: [{ version: 1, verified: true }] })
    expect(other.uncertainty).toContain('未能核实')
    await expect(service.list('stranger', 'story')).rejects.toMatchObject({ code: 'SCRIPT_NOT_FOUND' })
    const saved = { id: first.id, expectedRevision: 1, name: first.name, aliases: first.aliases, description: first.description, attributes: first.attributes, status: 'accepted' as const }
    entries = await service.save('author', 'story', saved)
    await expect(service.save('author', 'story', saved)).rejects.toMatchObject({ code: 'SCRIPT_CAST_VERSION_CONFLICT' })
    entries = await service.save('author', 'story', { ...saved, id: other.id, expectedRevision: 1, mergeIntoId: first.id, mergeIntoRevision: 2 })
    expect(entries.find(item => item.id === first.id)).toMatchObject({ revision: 3, status: 'accepted' })
    expect(entries.find(item => item.id === other.id)?.status).toBe('dismissed')
    expect((await db.select().from(scriptDocuments).where(eq(scriptDocuments.id, 'source')))[0]?.content).toContain('$schema 是台词。')
  })
  let stepCounter = 0
  async function stepDraft(storyId: string, text: string) {
    const id = `auto-${++stepCounter}`, documentId = `draft-${storyId}`, stageId = `stage-${storyId}`
    if (!await repository.findScript('author', storyId)) {
      await repository.createScript({ accountId: 'author', id: storyId, title: storyId, locale: 'zh-Hans', timestamp })
      await repository.createDocument({ accountId: 'author', scriptId: storyId, id: documentId, title: '本步稿件', docType: 'custom_material', content: '旧稿没有新人物', versionId: `v-${storyId}`, timestamp })
      await db.insert(scriptStageRuns).values({ id: stageId, accountId: 'author', scriptId: storyId, stage: 1, status: 'awaiting_checkpoint' })
    }
    await db.insert(scriptStepRuns).values({ id, accountId: 'author', stageRunId: stageId, stage: 1, step: stepCounter, status: 'succeeded', finishedAt: new Date(Date.now() + stepCounter) })
    const proposal = await repository.createDocumentProposal({ id: `proposal-${id}`, accountId: 'author', documentId, sourceStepRunId: id, baseVersion: 1, proposedContent: text, timestamp })
    await db.insert(scriptStepRunOutputs).values({ id: `output-${id}`, accountId: 'author', stepRunId: id, documentId, sectionId: 'sec_body', mode: 'replace', proposalId: proposal.id })
    return { id, documentId, proposal }
  }
  function automaticGateway(work: (data: any) => Promise<any> | any): ScriptModelGateway {
    return { async generateCreativeText() { throw new Error('Only character extraction uses structure') },
      async extractStructuredData(input) { await input.beforeCall?.(); return { value: input.schema.parse(await work(readScriptUserMessage(input.user))), usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 } } } }
  }
  const character = (documentId: string, description = '旅人') => ({ name: '阿岚', aliases: ['岚'], description, attributes: { 魔法: { 元素: ['风', '雨'] } }, sourceDocumentId: documentId, quote: '阿岚', uncertainty: '' })

  test('each step indexes its actual pending manuscript, updates a stable card and protects author edits', async () => {
    const first = await stepDraft('auto-story', '阿岚来到城里。'), requests: any[] = []
    const gateway = automaticGateway(data => { requests.push(data); return { characters: [character(first.documentId, data.sources[0].content)] } })
    const service = new ScriptCastService(db, gateway), otherWorker = new ScriptCastService(db, gateway)
    await Promise.all([service.syncStep('author', 'auto-story', first.id), otherWorker.syncStep('author', 'auto-story', first.id)])
    expect(requests).toHaveLength(1); expect(requests[0].sources[0].content).toBe('阿岚来到城里。')
    const [one] = await service.list('author', 'auto-story')
    expect(one).toMatchObject({ status: 'candidate', sources: [{ proposalId: first.proposal.id, stepRunId: first.id, verified: true }] })
    const second = await stepDraft('auto-story', '阿岚决定留在城里。')
    await service.syncStep('author', 'auto-story', second.id)
    let entries = await service.list('author', 'auto-story')
    expect(entries).toHaveLength(1); expect(entries[0]).toMatchObject({ id: one!.id, revision: 2, description: '阿岚决定留在城里。' })
    await service.save('author', 'auto-story', { ...entries[0]!, description: '作者亲自设定', status: 'accepted', expectedRevision: 2 })
    const third = await stepDraft('auto-story', '阿岚的新计划。')
    await service.syncStep('author', 'auto-story', third.id)
    entries = await service.list('author', 'auto-story')
    expect(entries).toHaveLength(1); expect(entries[0]).toMatchObject({ description: '作者亲自设定', revision: 3, status: 'accepted' })
    expect((await repository.findDocument('author', first.documentId))?.content).toBe('旧稿没有新人物')
    await expect(service.refresh('stranger', 'auto-story', 'foreign')).rejects.toMatchObject({ code: 'SCRIPT_NOT_FOUND' })
  })

  for (const change of ['draft', 'author', 'new-step'] as const) test(`automatic character result respects concurrent ${change} changes`, async () => {
    const storyId = `race-${change}`, source = await stepDraft(storyId, '阿岚原始稿件。')
    let release!: () => void, started!: () => void
    const paused = new Promise<void>(resolve => { release = resolve }), ready = new Promise<void>(resolve => { started = resolve })
    const service = new ScriptCastService(db, automaticGateway(async () => { started(); await paused; return { characters: [character(source.documentId)] } }))
    const pending = service.syncStep('author', storyId, source.id)
    await ready
    if (change === 'draft') await documents.saveProposalDraft({ accountId: 'author', documentId: source.documentId, proposalId: source.proposal.id, expectedUpdatedAt: source.proposal.updatedAt, content: '没有这个人物了。' })
    if (change === 'author') await service.save('author', storyId, { name: '阿岚', aliases: [], description: '作者明确的设定', attributes: {}, status: 'accepted', expectedRevision: 0 })
    if (change === 'new-step') await stepDraft(storyId, '新一步换了另一位主角。')
    release(); await pending
    const entries = await service.list('author', storyId)
    if (change === 'author') {
      expect(entries).toHaveLength(1); expect(entries[0]?.description).toBe('作者明确的设定')
    } else { expect(entries).toHaveLength(0); expect(await service.state('author', storyId)).toMatchObject({ status: 'obsolete' }) }

  })

  test('failed extraction preserves the draft, does not retry automatically, and explicit refresh is idempotent', async () => {
    const source = await stepDraft('failed-auto', '阿岚坐在岸边。'); let calls = 0
    const service = new ScriptCastService(db, automaticGateway(() => { if (++calls === 1) throw new Error('provider unavailable'); return { characters: [character(source.documentId)] } }))
    await service.syncStep('author', 'failed-auto', source.id)
    expect(await service.state('author', 'failed-auto')).toMatchObject({ status: 'failed' })
    await service.syncStep('author', 'failed-auto', source.id); expect(calls).toBe(1)
    expect((await repository.findDocumentProposal('author', source.documentId, source.proposal.id))?.proposedContent).toBe('阿岚坐在岸边。')
    await service.refresh('author', 'failed-auto', 'explicit-retry')
    await service.refresh('author', 'failed-auto', 'explicit-retry'); expect(calls).toBe(2)
    expect(await service.state('author', 'failed-auto')).toMatchObject({ status: 'complete', count: 1 })
    expect(await service.list('author', 'failed-auto')).toHaveLength(1)
  })
  test('scheduler recovers a completed step missed by the process and dismissed characters stay removed', async () => {
    const source = await stepDraft('scheduler-auto', '阿岚归来。'); let calls = 0
    const service = new ScriptCastService(db, automaticGateway(() => { calls++; return { characters: [character(source.documentId)] } }))
    await service.tick(); expect(calls).toBe(1)
    const [entry] = await service.list('author', 'scheduler-auto')
    expect(entry?.sources[0]?.stepRunId).toBe(source.id)
    await service.save('author', 'scheduler-auto', { ...entry!, expectedRevision: entry!.revision, status: 'dismissed' })
    await service.refresh('author', 'scheduler-auto', 'after-dismiss')
    expect((await service.list('author', 'scheduler-auto')).filter(item => item.status !== 'dismissed')).toHaveLength(0)
  })
  test('an extracted profile from a changed draft is not injected as a current character', async () => {
    const source = await stepDraft('stale-profile', '阿岚初稿。')
    const service = new ScriptCastService(db, automaticGateway(() => ({ characters: [character(source.documentId)] })))
    await service.syncStep('author', 'stale-profile', source.id)
    expect(await service.list('author', 'stale-profile')).toHaveLength(1)
    await documents.saveProposalDraft({ accountId: 'author', documentId: source.documentId, proposalId: source.proposal.id, expectedUpdatedAt: source.proposal.updatedAt, content: '这个版本没有人物。' })
    expect(await service.list('author', 'stale-profile')).toMatchObject([{ name: '阿岚', sourceChanged: true }])
  })

  test('review notes update one stable character across refreshes and preserve omitted aliases and attributes', async () => {
    const source = await stepDraft('uncertain-updates', '阿岚初稿。')
    let calls = 0
    const service = new ScriptCastService(db, automaticGateway(data => ({ characters: [{
      ...character(source.documentId, `revision ${++calls}`),
      ...(calls > 1 ? { aliases: [], attributes: { 年龄: '未知' } } : {}),
      existingId: data.existing[0]?.id ?? null, uncertainty: '年龄还需要核对',
    }] })))
    await service.syncStep('author', 'uncertain-updates', source.id)
    const [first] = await service.list('author', 'uncertain-updates')
    await service.refresh('author', 'uncertain-updates', 'second')
    await service.refresh('author', 'uncertain-updates', 'third')
    expect(await service.list('author', 'uncertain-updates')).toMatchObject([{
      id: first!.id, revision: 3, description: 'revision 3', aliases: ['岚'], uncertainty: '年龄还需要核对',
      attributes: { 魔法: { 元素: ['风', '雨'] }, 年龄: '未知' },
    }])
    expect(await service.list('author', 'uncertain-updates')).toHaveLength(1)
  })

  test('existing same-name cards never multiply, and an explicit ID can update one without merging namesakes', async () => {
    const source = await stepDraft('legacy-duplicates', '阿岚初稿。')
    await db.insert(scriptCastEntries).values(['legacy-first', 'legacy-second'].map(id => ({
      id, accountId: 'author', scriptId: 'legacy-duplicates', name: '阿岚', description: id,
    })))
    let existingId: string | null = null
    const service = new ScriptCastService(db, automaticGateway(() => ({ characters: [{
      ...character(source.documentId, '新的资料'), existingId, uncertainty: '需要核对来源',
    }] })))
    await service.syncStep('author', 'legacy-duplicates', source.id)
    let entries = await service.list('author', 'legacy-duplicates')
    expect(entries).toHaveLength(2)
    expect(entries.every(item => item.revision === 1)).toBe(true)
    existingId = 'legacy-second'
    await service.refresh('author', 'legacy-duplicates', 'identified')
    entries = await service.list('author', 'legacy-duplicates')
    expect(entries).toHaveLength(2)
    expect(entries.find(item => item.id === 'legacy-first')).toMatchObject({ description: 'legacy-first', revision: 1 })
    expect(entries.find(item => item.id === 'legacy-second')).toMatchObject({ description: '新的资料', revision: 2, uncertainty: '需要核对来源' })
  })

  test('an explicit merge remains one profile when later extraction omits the ID', async () => {
    const source = await stepDraft('merged-cards', '阿岚初稿。')
    const service = new ScriptCastService(db, automaticGateway(() => ({ characters: [character(source.documentId)] })))
    await service.syncStep('author', 'merged-cards', source.id)
    const [first] = await service.list('author', 'merged-cards')
    const created = await service.save('author', 'merged-cards', { name: '阿岚', aliases: [], description: '重复卡片', attributes: {}, status: 'candidate', expectedRevision: 0 })
    const duplicate = created.find(item => item.id !== first!.id)!
    await service.save('author', 'merged-cards', { ...duplicate, expectedRevision: duplicate.revision, status: 'candidate', mergeIntoId: first!.id, mergeIntoRevision: first!.revision })
    await service.refresh('author', 'merged-cards', 'after-merge')
    const entries = await service.list('author', 'merged-cards')
    expect(entries).toHaveLength(2)
    expect(entries.filter(item => item.status !== 'dismissed')).toMatchObject([{ id: first!.id, revision: 3 }])
    expect(entries.find(item => item.id === duplicate.id)?.status).toBe('dismissed')
  })

  test('manual extraction reconciles repeated batches and concurrent requests without overwriting author profiles', async () => {
    const source = await stepDraft('manual-updates', '阿岚初稿。')
    const gateway = automaticGateway(() => ({ characters: [character(source.documentId), {
      ...character(source.documentId, '更多资料'), uncertainty: '年龄待核对',
    }] }))
    const service = new ScriptCastService(db, gateway), other = new ScriptCastService(db, gateway)
    const input = { documentIds: [source.documentId], instruction: '' }
    await Promise.all([
      service.extract('author', 'manual-updates', { ...input, requestId: 'manual-a' }),
      other.extract('author', 'manual-updates', { ...input, requestId: 'manual-b' }),
    ])
    let entries = await service.list('author', 'manual-updates')
    expect(entries).toHaveLength(1)
    expect(entries[0]!.revision).toBe(4)
    const first = entries[0]!
    await service.save('author', 'manual-updates', { ...first, expectedRevision: first.revision, status: 'accepted', description: '作者设定' })
    await service.extract('author', 'manual-updates', { ...input, requestId: 'manual-c' })
    entries = await service.list('author', 'manual-updates')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ id: first.id, status: 'accepted', description: '作者设定', revision: 5 })
  })


  test('character indexing reads stage results only once per text, as a compact index, and stays off when switched off', async () => {
    const requests: any[] = []
    const service = new ScriptCastService(db, automaticGateway(data => { requests.push(data); return { characters: [character(data.sources[0].documentId)] } }))
    // An intermediate step is a plan: it is marked skipped, so the scheduler does not pick it up either.
    const plan = await stepDraft('cost-cast', '第一步：人物方案。')
    await service.syncStep('author', 'cost-cast', plan.id, 'intermediate')
    expect(requests).toHaveLength(0)
    expect(await service.state('author', 'cost-cast')).toBeUndefined()
    const result = await stepDraft('cost-cast', '阿岚回到雾港。')
    await service.syncStep('author', 'cost-cast', result.id, 'stage_result')
    expect(requests).toHaveLength(1)
    // The same text again costs nothing; the existing cast travels without source quotes.
    const again = await stepDraft('cost-cast', '阿岚回到雾港。')
    await service.syncStep('author', 'cost-cast', again.id, 'stage_result')
    expect(requests).toHaveLength(1)
    expect(await service.state('author', 'cost-cast')).toMatchObject({ status: 'complete', count: 0 })
    const changed = await stepDraft('cost-cast', '阿岚离开雾港。')
    await service.syncStep('author', 'cost-cast', changed.id, 'stage_result')
    expect(requests).toHaveLength(2)
    expect(Object.keys(requests[1].existing[0]).sort()).toEqual(['aliases', 'attributes', 'description', 'id', 'name', 'status'])
    // Switched off, finished stages leave the cast alone; the author's Refresh still reads everything.
    expect(await service.saveSettings('author', 'cost-cast', { autoSync: false })).toBe(false)
    const quiet = await stepDraft('cost-cast', '阿岚在灯塔。')
    await service.syncStep('author', 'cost-cast', quiet.id, 'stage_result')
    expect(requests).toHaveLength(2)
    expect(await service.autoSync('author', 'cost-cast')).toBe(false)
    await service.refresh('author', 'cost-cast', 'manual-after-off')
    expect(requests).toHaveLength(3)
    expect(requests[2].sources[0].content).toBe('阿岚在灯塔。')
  })
})
