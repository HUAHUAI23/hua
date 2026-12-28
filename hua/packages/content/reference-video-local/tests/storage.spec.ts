/** 在同一临时库运行 DOC、MED 与 REF，只有媒体探测使用固定输出。 */
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ShotIdSchema } from '@hua/contracts'
import { Config, HuaDatabase, openTestDatabase, type HuaDb } from '@hua/db'
import * as documents from '@hua/documents'
import { newCanvasId, newGenTaskId, newProjectId, uuidv7, type MediaObjectId } from '@hua/ids'
import * as media from '@hua/media-store'
import type { ReferenceChanged, ReferenceId, RefRunId, Shot, ShotEdit } from '@hua/reference-video'
import * as local from '@hua/reference-video-local'
import * as assets from '@hua/story-assets'
import { expect, it, onTestFinished, vi } from 'vitest'
import { writeStoryboard } from '../src/storyboard.ts'

const scope = { kind: 'project', id: newProjectId() } as const
const other = { kind: 'canvas', id: newCanvasId() } as const
const notFound = { code: 'HUA_REF_NOT_FOUND' }
const busy = { code: 'HUA_REF_BUSY' }
const storageFailed = { code: 'HUA_REF_STORAGE_FAILED' }
const invalidRange = { code: 'HUA_REF_INVALID_RANGE' }
const shots = [0, 1000].map((startMs, i): Shot => ({
  shotId: ShotIdSchema.parse('sh_000' + String(i)), startMs, endMs: startMs + 1000,
  frameMs: [startMs], framing: '近景', camera: '固定', action: '挥手',
  transition: '切', videoPrompt: '人物挥手', refs: [], limitations: [],
}))
const candidates = shots.map(shot => ({ ...shot, camera: '推近' }))
const storyboard = { kind: 'storyboard', title: '分镜', content: JSON.stringify(shots), author: 'person' } as const

async function host(database: HuaDb, home: string) {
  const ctx = new Context()
  vi.stubEnv('HUA_HOME', home)
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    vi.unstubAllEnvs()
  })
  ctx.provide('huaDb', database)
  const probe = vi.fn(async (): Promise<unknown> => ({
    format: { duration: '2', format_name: 'mp4' },
    streams: [{ codec_type: 'video', width: 64, height: 32 }],
  }))
  ctx.provide('ffmpeg', { resolve: vi.fn(), run: vi.fn(), probe })
  await ctx.plugin(documents)
  await ctx.plugin(media)
  const plugin = ctx.plugin(local)
  await plugin
  const changed: ReferenceChanged[] = []
  ctx.on('hua/reference/changed', event => { changed.push(event) })
  let current: documents.DocumentScope = scope
  const revoked = new Set<MediaObjectId>()
  const service = local.createReferenceStorage(ctx, {
    current: () => current, canReadMedia: (_, id) => !revoked.has(id),
  })
  async function video(tag: string) {
    const file = join(home, tag)
    await writeFile(file, '0000ftypmp42video' + tag)
    return ctx.mediaStore.importFile(file, { purpose: 'upload' })
  }
  return { ctx, service, plugin, changed, revoked, video, probe, select: (value: documents.DocumentScope) => { current = value } }
}

async function setup(runShots: readonly Shot[] = candidates) {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const fixture = await host(database, dirname(path))
  const { ctx, service } = fixture
  const doc = ctx.documents.create(scope, storyboard)
  const video = await fixture.video('one')
  const attach = () => service.attach(scope, doc.id, video.id)
  const outbox = () => database.read(db => db.all(`SELECT entity_type,rev,op FROM cloud_outbox
    WHERE entity_type IN ('reference_video','media_ref') ORDER BY rowid`))
  const refs = () => database.read(db => db.all(`SELECT owner_kind,owner_id,role,media_id FROM media_refs WHERE deleted_at IS NULL`))
  function run(id: ReferenceId, state = 'succeeded', key = uuidv7()) {
    const runId = brandString<RefRunId>(uuidv7())
    database.transaction(db => db.run(`INSERT INTO reference_runs
      (id,scope_kind,scope_id,reference_id,session_id,request_key,input_hash,input_json,state,usage_json,
        seq,done,total,job_id,candidate_json,created_at,updated_at)
      VALUES (?,?,?,?,'session',?,'hash','{}',?,'{}',1,0,1,'job',?,1,1)`, [
      runId, scope.kind, scope.id, id, key, state, JSON.stringify({ version: 1, shots: runShots, limitations: [] }),
    ]))
    return runId
  }
  return { ...fixture, home: dirname(path), database, doc, original: video, attach, outbox, refs, run }
}

it.each(['generation_output', 'upload'] as const)('故事资产与参考视频复用 %s，不改变来源', async purpose => {
  const { ctx, service, doc, probe, home } = await setup()
  ctx.provide('canvas', { get: () => { throw new Error('unexpected canvas') } } as never)
  await ctx.plugin(assets)
  const store = ctx.mediaStore
  store.registerOwnerKind('task', 'local')
  store.registerOwnerScope('task', () => scope.id)
  async function importMedia(name: string, bytes: Buffer) {
    const path = join(home, name)
    await writeFile(path, bytes)
    const media = await store.importFile(path, { purpose })
    if (purpose === 'generation_output') store.ref(media.id, { kind: 'task', id: newGenTaskId(), role: 'result' })
    return media.id
  }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const image = await importMedia('image', png)
  const videoMediaId = await importMedia('clip', Buffer.from('0000ftypmp42video'))
  const reference = await importMedia('ref', Buffer.from('0000ftypmp42reference'))
  probe.mockResolvedValueOnce({ format: { duration: '2', format_name: 'mp4' }, streams: [{ codec_type: 'audio' }] })
  const voiceMediaId = await importMedia('voice', Buffer.from('0000ftypmp42audio'))
  const { referenceId } = service.attach(scope, doc.id, reference)
  const asset = ctx.storyAssets.upsert(scope, {
    type: 'character', name: 'Lin', createOnly: true, videoMediaId, voiceMediaId,
  }, { author: 'person' })
  ctx.storyAssets.addImage(asset.defaultVariantId, image)
  const list = (source?: 'upload' | 'generated') => store.list({ projectId: scope.id, ...(source && { source }) }).items.map(item => item.id)
  const generated = purpose === 'generation_output'
  expect(list(generated ? 'upload' : 'generated')).toEqual([])
  expect(new Set(list(generated ? 'generated' : 'upload'))).toEqual(new Set([image, videoMediaId, voiceMediaId, reference]))
  if (generated) {
    const uploaded = await store.importFile(join(home, 'image'), { purpose: 'upload' })
    ctx.storyAssets.addImage(asset.defaultVariantId, uploaded.id, {}, 'upload')
    expect(list('upload')).toEqual([image])
    expect(list('generated')).toContain(image)
    expect(list()).toHaveLength(4)
  }
  ctx.storyAssets.delete(asset.id)
  service.detach(referenceId)
  expect(list('upload')).toEqual([])
})

it('复刻选择和拆解手改独立于分镜，旧版与越权写入都不覆盖新版', async () => {
  const { service, attach, run } = await setup()
  const { referenceId: id } = attach()
  run(id)
  expect(service.readBrief(id)).toMatchObject({ rev: 1, focus: [], style: '' })
  const saved = service.updateBrief(id, 1, { focus: ['structure'], structure: '先慢后快' })
  expect(saved).toMatchObject({ rev: 2, focus: ['structure'], structure: '先慢后快' })
  expect(() => service.updateBrief(id, 1, { style: '雨夜' })).toThrow(expect.objectContaining({ code: 'HUA_DOC_VERSION_CONFLICT' }))
  expect(service.readBrief(id)).toEqual(saved)
  expect(service.read(id, { limit: 1 }).version).toBe(1)
  service.detach(id)
  expect(() => service.updateBrief(id, 2, { style: '阳光' })).toThrow(expect.objectContaining(notFound))
})

it('同版本重拆拒绝旧候选的改稿，只把确认过的字段覆盖到新观察上', async () => {
  const { service, attach, database, run } = await setup()
  const { referenceId: id } = attach()
  function complete(label: string) {
    const runId = run(id)
    const overview = { style: label, structure: label, narrative: label, cast: label }
    database.transaction(db => db.run('UPDATE reference_runs SET candidate_json=? WHERE id=?',
      [JSON.stringify({ version: 1, overview, shots: candidates, limitations: [] }), runId]))
    return runId
  }
  const a = complete('旧')
  const { rev } = service.readBrief(id)
  const b = complete('新')
  expect(service.readBrief(id)).toMatchObject({ rev, candidateId: b, structure: '新' })
  const patch = { style: '手改' }
  expect(() => service.updateBrief(id, rev, patch, a)).toThrow(expect.objectContaining({ code: 'HUA_DOC_VERSION_CONFLICT' }))
  expect(service.updateBrief(id, rev, patch, b)).toMatchObject({
    rev: rev + 1, style: '手改', structure: '新', narrative: '新', cast: '新',
  })
  expect(database.read(db => db.get('SELECT brief_json FROM reference_videos WHERE id=?', [id]))?.brief_json)
    .toBe(JSON.stringify(patch))
})

it('修改返回页不影响后续读取，DOC 更新后按新版本读取', async () => {
  const { ctx, service, doc, attach } = await setup()
  const { referenceId } = attach()
  const page = service.read(referenceId, { limit: 1 })
  Object.assign(page.shots[0]!.frameMs, { 0: 99 })
  expect(service.read(referenceId, { shotId: shots[0]!.shotId }).shots).toEqual([shots[0]])
  ctx.documents.save(doc.id, writeStoryboard(candidates), { expectedVersion: 1, author: 'person' })
  expect(service.read(referenceId, { limit: 1 })).toMatchObject({ version: 2, shots: [candidates[0]] })
})

it.runIf(process.env.HUA_REF_BENCH === '1')('500 镜 DOC 热缓存首屏 5 镜 Host P95 ≤ 100 ms', async () => {
  const { ctx, service, doc, attach } = await setup()
  const { referenceId } = attach()
  const draft = Array.from({ length: 500 }, (_, i) => ({
    ...shots[0]!, shotId: ShotIdSchema.parse('sh_' + String(i).padStart(4, '0')),
    startMs: i * 4, endMs: i * 4 + 4, frameMs: [i * 4],
  }))
  ctx.documents.save(doc.id, writeStoryboard(draft), { expectedVersion: 1, author: 'person' })
  const read = () => service.read(referenceId, { limit: 5 })
  expect(read().nextCursor).toBeDefined()
  const samples = Array.from({ length: 20 }, () => {
    const start = performance.now()
    const page = read()
    const elapsed = performance.now() - start
    expect(page.shots).toEqual(draft.slice(0, 5))
    return elapsed
  })
  const readMs = samples.sort((a, b) => a - b)[18]!
  console.info({ readMs })
  expect(readMs).toBeLessThanOrEqual(100)
})

it('重复加载只迁移一次，同源复用，换源先解除，提交后通知并保留文档', async () => {
  const { ctx, database, service, doc, attach, original, changed, outbox, refs, plugin, video } = await setup()
  await plugin.dispose()
  await ctx.plugin(local)
  expect(database.read(db => db.all("SELECT version FROM hua_migrations WHERE module='reference_video'"))).toEqual([{ version: 1 }, { version: 2 }])
  const counts: number[] = []
  ctx.on('hua/reference/changed', () => { counts.push(refs().length) })
  const first = attach()
  expect(attach()).toEqual(first)
  expect(first).toMatchObject({ sha256: original.sha256, durationMs: 2000, previewAvailable: true })
  expect(service.list(scope)).toEqual([first])
  const next = await video('two')
  expect(() => service.attach(scope, doc.id, next.id)).toThrow(expect.objectContaining(busy))
  expect(refs()).toEqual([{ owner_kind: 'reference_video', owner_id: first.referenceId, role: 'source', media_id: original.id }])
  service.detach(first.referenceId)
  service.detach(first.referenceId)
  expect(counts).toEqual([1, 0])
  expect(changed).toMatchObject([{ operation: 'attach', rev: 1 }, { operation: 'detach', rev: 2 }])
  expect(outbox()).toEqual(['upsert', 'delete'].flatMap((op, index) =>
    ['reference_video', 'media_ref'].map(entity_type => ({ entity_type, rev: index + 1, op }))))
  expect(service.list(scope)).toEqual([])
  expect(ctx.documents.read(doc.id).content).toBe(storyboard.content)
  expect(service.attach(scope, doc.id, next.id).referenceId).not.toBe(first.referenceId)
})

it('核对当前域、文档种类、原片可见性与视频流，撤权立即生效', async () => {
  const { ctx, service, doc, original, attach, revoked, select, probe, video } = await setup()
  const foreign = ctx.documents.create(other, storyboard)
  const text = ctx.documents.create(scope, { ...storyboard, kind: 'text' })
  const invalid = { code: 'HUA_REF_INVALID_SOURCE' }
  expect(() => service.attach(scope, foreign.id, original.id)).toThrow(expect.objectContaining(notFound))
  expect(() => service.attach(scope, text.id, original.id)).toThrow(expect.objectContaining(invalid))
  probe.mockResolvedValueOnce({ format: { format_name: 'mp4', duration: '2' }, streams: [{ codec_type: 'audio' }] })
  const audio = await video('audio')
  expect(() => service.attach(scope, doc.id, audio.id)).toThrow(expect.objectContaining(invalid))
  const { referenceId } = attach()
  revoked.add(original.id)
  expect(attach).toThrow(expect.objectContaining(notFound))
  expect(service.list(scope)).toEqual([])
  expect(() => service.read(referenceId, { limit: 1 })).toThrow(expect.objectContaining(notFound))
  expect(() => { service.detach(referenceId) }).toThrow(expect.objectContaining(notFound))
  revoked.clear()
  select(other)
  expect(attach).toThrow(expect.objectContaining(notFound))
  expect(() => service.list(scope)).toThrow(expect.objectContaining(notFound))
  expect(service.list(other)).toEqual([])
  expect(() => service.read(referenceId, { limit: 1 })).toThrow(expect.objectContaining(notFound))
  expect(() => { service.detach(referenceId) }).toThrow(expect.objectContaining(notFound))
})

it('引用写入失败时一起回滚绑定、候选、媒体引用和 outbox，不发通知', async () => {
  const { database, service, attach, refs, changed, outbox, run } = await setup()
  database.transaction(db => {
    db.exec(`CREATE TRIGGER fail_reference AFTER INSERT ON cloud_outbox
      WHEN NEW.entity_type='media_ref' BEGIN SELECT RAISE(ABORT,'media write failed'); END`)
  })
  expect(attach).toThrow(expect.objectContaining(storageFailed))
  expect(refs()).toEqual([])
  expect(service.list(scope)).toEqual([])
  expect(outbox()).toEqual([])
  expect(changed).toEqual([])
  database.transaction(db => { db.exec('DROP TRIGGER fail_reference') })
  const { referenceId } = attach()
  const runId = run(referenceId)
  database.transaction(db => {
    db.exec(`CREATE TRIGGER fail_release AFTER INSERT ON cloud_outbox
      WHEN NEW.entity_type='media_ref' BEGIN SELECT RAISE(ABORT,'release failed'); END`)
  })
  expect(() => { service.detach(referenceId) }).toThrow(expect.objectContaining(storageFailed))
  expect(refs()).toHaveLength(1)
  expect(service.read(referenceId, { runId, limit: 2 }).shots).toEqual(candidates)
  expect(outbox()).toHaveLength(2)
  expect(changed).toHaveLength(1)
})

it('每个绑定只允许一次活动运行，终态方可解除，清除候选并保留域内请求键', async () => {
  const { database, attach, service, run, refs, changed } = await setup()
  const { referenceId } = attach()
  const id = run(referenceId, 'queued', 'request')
  expect(() => run(referenceId, 'running')).toThrow(/UNIQUE/)
  for (const state of ['queued', 'running', 'cancelling']) {
    database.transaction(db => db.run('UPDATE reference_runs SET state=? WHERE id=?', [state, id]))
    expect(() => { service.detach(referenceId) }).toThrow(expect.objectContaining(busy))
    expect(refs()).toHaveLength(1)
    expect(changed).toHaveLength(1)
  }
  database.transaction(db => db.run("UPDATE reference_runs SET state='cancelled' WHERE id=?", [id]))
  service.detach(referenceId)
  expect(database.read(db => db.get('SELECT candidate_json,request_key FROM reference_runs WHERE id=?', [id])))
    .toEqual({ candidate_json: null, request_key: 'request' })
  const next = attach()
  expect(() => run(next.referenceId, 'queued', 'request')).toThrow(/UNIQUE/)
  expect(() => service.read(next.referenceId, { runId: id, limit: 1 })).toThrow(expect.objectContaining(notFound))
})

it('按镜号和页读 DOC 与候选，分别拒绝旧版本、旧序号及串用的游标', async () => {
  const { ctx, doc, database, attach, service, run } = await setup()
  const { referenceId } = attach()
  const runId = run(referenceId)
  const first = service.read(referenceId, { limit: 1 })
  const preview = service.read(referenceId, { runId, limit: 1 })
  expect(first).toMatchObject({ shots: [shots[0]], version: 1, run: { runId, seq: 1 } })
  expect(preview.shots).toEqual([candidates[0]])
  const cursor = first.nextCursor
  const previewCursor = preview.nextCursor
  if (!cursor || !previewCursor || !shots[1]) throw new Error('缺少第二页')
  const shotId = shots[1].shotId
  expect(service.read(referenceId, { shotId }).shots).toEqual([shots[1]])
  expect(service.read(referenceId, { runId, shotId }).shots).toEqual([candidates[1]])
  expect(service.read(referenceId, { limit: 1, cursor }).shots).toEqual([shots[1]])
  expect(service.read(referenceId, { runId, limit: 1, cursor: previewCursor }).shots).toEqual([candidates[1]])
  expect(() => service.read(referenceId, { runId, limit: 1, cursor })).toThrow(expect.objectContaining(invalidRange))
  expect(() => service.read(referenceId, { limit: 0 })).toThrow(expect.objectContaining(invalidRange))
  const next = run(referenceId)
  expect(() => service.read(referenceId, { runId: next, limit: 1, cursor: previewCursor })).toThrow(expect.objectContaining(invalidRange))
  ctx.documents.save(doc.id, storyboard.content, { expectedVersion: 1, author: 'person' })
  expect(() => service.read(referenceId, { limit: 1, cursor })).toThrow(expect.objectContaining(invalidRange))
  expect(service.read(referenceId, { runId, limit: 1, cursor: previewCursor }).version).toBe(2)
  database.transaction(db => db.run('UPDATE reference_runs SET seq=2 WHERE id=?', [runId]))
  expect(() => service.read(referenceId, { runId, limit: 1, cursor: previewCursor })).toThrow(expect.objectContaining(invalidRange))
  expect(service.read(referenceId, { limit: 1 }).run?.runId).toBe(next)
})

it('损坏的候选不影响已存分镜，未知正文不作为空稿返回', async () => {
  const { ctx, doc, database, attach, service, run } = await setup()
  const { referenceId } = attach()
  const runId = run(referenceId)
  database.transaction(db => db.run(`UPDATE reference_runs SET candidate_json='{"version":2}' WHERE id=?`, [runId]))
  expect(service.read(referenceId, { limit: 2 }).shots).toEqual(shots)
  expect(() => service.read(referenceId, { runId, limit: 2 })).toThrow(expect.objectContaining(storageFailed))
  const content = '手写分镜'
  ctx.documents.save(doc.id, content, { expectedVersion: 1, author: 'person' })
  expect(() => service.read(referenceId, { limit: 2 })).toThrow(expect.objectContaining({ code: 'HUA_REF_INVALID_SHOT' }))
  expect(ctx.documents.read(doc.id).content).toBe(content)
})

it('备份恢复到无原件和缓存的新目录，保留 DOC 分镜和绑定，不依赖运行记录', async () => {
  const { database, attach, run, original, doc } = await setup()
  const { referenceId } = attach()
  const runId = run(referenceId)
  const path = database.backup()
  const home = dirname(path)
  const restored = HuaDatabase.open({ ...Config({}), path, backupDirectory: join(home, 'restored-backups') })
  onTestFinished(() => { restored.close() })
  // 本地 SQLite 整库快照包含运行表，模拟云空间只还原创作实体。
  restored.transaction(db => { db.exec('DELETE FROM reference_runs') })
  const { service } = await host(restored, home)
  expect(service.list(scope)).toMatchObject([{ referenceId, previewAvailable: false, sha256: original.sha256 }])
  const page = service.read(referenceId, { limit: 2 })
  expect(page.shots).toEqual(shots)
  expect(page.run).toBeUndefined()
  expect(page.reference).toMatchObject({ documentId: doc.id, previewAvailable: false })
  expect(() => service.read(referenceId, { runId, limit: 1 })).toThrow(expect.objectContaining(notFound))
  expect(() => service.attach(scope, doc.id, original.id)).toThrow(expect.objectContaining({ code: 'HUA_REF_INVALID_SOURCE' }))
  service.detach(referenceId)
  expect(service.list(scope)).toEqual([])
})

it('相同 DOC 版本的不同绑定不能串用游标，数据库拒绝重复绑定和跨域运行', async () => {
  const { ctx, database, doc, original, service, attach, run } = await setup()
  const first = attach()
  const second = service.attach(scope, ctx.documents.create(scope, storyboard).id, original.id)
  const cursor = service.read(first.referenceId, { limit: 1 }).nextCursor
  if (!cursor) throw new Error('缺少第二页')
  expect(() => service.read(second.referenceId, { limit: 1, cursor })).toThrow(expect.objectContaining(invalidRange))
  expect(() => {
    database.transaction(db => {
      db.writeSyncable('reference_videos', {
        id: uuidv7(), scope_kind: scope.kind, scope_id: scope.id, document_id: doc.id,
        media_object_id: original.id, sha256: original.sha256, duration_ms: first.durationMs,
      })
    })
  }).toThrow(/UNIQUE/)
  const id = run(first.referenceId)
  expect(() => database.transaction(db => db.run('UPDATE reference_runs SET scope_id=? WHERE id=?', [other.id, id])))
    .toThrow(/FOREIGN KEY/)
  expect(() => {
    database.transaction(db => { db.writeSyncable('reference_runs', { id, deleted: true }) })
  }).toThrow(expect.objectContaining({ code: 'HUA_DB_TABLE_NOT_SYNCABLE' }))
  service.detach(first.referenceId)
  expect(service.list(scope)).toEqual([second])
})

it('拒绝越界、空区间、小数和跨域采样，未通过校验时不启动解码', async () => {
  const { ctx, service, attach, select } = await setup()
  const { referenceId } = attach()
  const probe = vi.spyOn(ctx.mediaDerive, 'probe')
  const run = vi.spyOn(ctx.ffmpeg, 'run')
  for (const [startMs, endMs] of [[-1, 2], [1, 1], [2, 1], [0.5, 2], [0, 2001]] as const) {
    await expect(service.sample(referenceId, { startMs, endMs })).rejects.toMatchObject(invalidRange)
  }
  const range = { startMs: 0, endMs: 2000 }
  select(other)
  await expect(service.sample(referenceId, range)).rejects.toMatchObject(notFound)
  expect(probe).not.toHaveBeenCalled()
  select(scope)
  probe.mockRejectedValueOnce(new media.MediaError('HUA_MEDIA_UNAVAILABLE'))
  await expect(service.sample(referenceId, range)).rejects.toMatchObject({ code: 'HUA_REF_SAMPLE_FAILED' })
  expect(run).not.toHaveBeenCalled()
})

const invalidShot = { code: 'HUA_REF_INVALID_SHOT' }
const left = ShotIdSchema.parse('sh_0000')
const second = ShotIdSchema.parse('sh_0001')

it('拆分沿用左镜，移动分界按半开区间分帧，合并保留手改和两侧引用', async () => {
  const { service, attach, ctx, doc } = await setup()
  const { referenceId: id } = attach()
  const edits: ShotEdit[] = [
    { kind: 'update', shotId: left, fields: { refs: ['红衣人'], videoPrompt: '手改节奏' } },
    { kind: 'split', shotId: left, atMs: 500 },
  ]
  const preview = service.previewSave(id, 1, edits)
  expect(ctx.documents.history(doc.id)).toHaveLength(1)
  expect(preview.changes).toMatchObject([
    { shotId: left, before: shots[0], after: { startMs: 0, endMs: 500, frameMs: [0] } },
    { after: { startMs: 500, endMs: 1000, frameMs: [], refs: ['红衣人'] } },
  ])
  const right = preview.changes[1]?.shotId
  if (!right || right === left || right === second) throw new Error('右镜须分配新号')
  expect(service.save(id, 1, edits, 'person').content).toBe(preview.content)
  service.save(id, 2, [
    { kind: 'boundary', left: right, right: second, atMs: 1001 },
    { kind: 'update', shotId: right, fields: { refs: ['白衣人'], transition: '淡出' } },
  ], 'person')
  expect(service.read(id, { limit: 3 }).shots).toMatchObject([
    { shotId: left, frameMs: [0] }, { shotId: right, frameMs: [1000] }, { shotId: second, frameMs: [] },
  ])
  const merge = [{ kind: 'merge', left, right }] as const
  expect(service.previewSave(id, 3, merge).changes[1]).toEqual({ shotId: right, before: service.read(id, { shotId: right }).shots[0] })
  service.save(id, 3, merge, 'person')
  expect(service.read(id, { limit: 3 }).shots).toMatchObject([
    { shotId: left, startMs: 0, endMs: 1001, frameMs: [0, 1000], transition: '淡出', refs: ['红衣人', '白衣人'], videoPrompt: '手改节奏' },
    { shotId: second, startMs: 1001, endMs: 2000, frameMs: [] },
  ])
})

it('重拆首批前取消仍显示最近成功候选和最新状态，有手稿时优先打开手稿', async () => {
  const { ctx, service, attach, database, run, doc } = await setup()
  const { referenceId: id } = attach()
  ctx.documents.save(doc.id, '', { expectedVersion: 1, author: 'person' })
  const first = run(id)
  const cancelled = run(id, 'cancelled')
  database.transaction(db => db.run('UPDATE reference_runs SET candidate_json=NULL WHERE id=?', [cancelled]))
  const latest = { runId: cancelled, state: 'cancelled' }
  expect(service.readPanel(id)).toMatchObject({ run: latest, shots: candidates })
  expect(service.readEditor(id)).toMatchObject({ source: 'candidate', runId: first, shots: candidates })
  expect(service.readBrief(id).candidateId).toBe(first)
  service.save(id, 2, [{ kind: 'adopt', runId: first, shotId: left },
    { kind: 'update', shotId: left, fields: { videoPrompt: '我的手稿' } }], 'person')
  const draft = [{ ...candidates[0], videoPrompt: '我的手稿' }]
  expect(service.readPanel(id)).toMatchObject({ run: latest, shots: draft })
  expect(service.readEditor(id)).toMatchObject({ source: 'document', shots: draft })
})

it('只插入本绑定成功候选，重复采纳不能覆盖手改，失败批次不追加版本', async () => {
  const { ctx, service, attach, run, doc, original } = await setup()
  const { referenceId: id } = attach()
  const otherDoc = ctx.documents.create(scope, { ...storyboard, content: '' })
  const foreign = service.attach(scope, otherDoc.id, original.id)
  const runId = run(id)
  const adopt = { kind: 'adopt', runId, shotId: left } as const
  ctx.documents.save(doc.id, '', { expectedVersion: 1, author: 'person' })
  expect(() => service.save(id, 2, [{ ...adopt, runId: run(foreign.referenceId) }], 'person'))
    .toThrow(expect.objectContaining(notFound))
  expect(service.readEditor(id)).toMatchObject({ source: 'candidate', runId, version: 2, shots: candidates })
  expect(() => service.save(id, 2, [{ ...adopt, runId: run(id, 'failed') }], 'agent'))
    .toThrow(expect.objectContaining(invalidShot))
  service.save(id, 2, [adopt, { kind: 'update', shotId: left, fields: { videoPrompt: '手动改稿' } }], 'person')
  expect(service.readEditor(id)).toMatchObject({
    source: 'document', version: 3, shots: [{ ...candidates[0], videoPrompt: '手动改稿' }],
  })
  const next = { ...adopt, shotId: second }
  expect(() => service.save(id, 3, [next, adopt], 'agent')).toThrow(expect.objectContaining(invalidShot))
  expect(ctx.documents.history(doc.id)).toHaveLength(3)
  service.save(id, 3, [next], 'agent')
  expect(service.read(id, { limit: 2 }).shots).toEqual([{ ...candidates[0], videoPrompt: '手动改稿' }, candidates[1]])
  expect(service.read(id, { runId, limit: 2 }).shots).toEqual(candidates)
})

it('采纳空首帧候选时预览与保存回读均省略首帧，不改原候选', async () => {
  const { ctx, service, attach, run, doc } = await setup(candidates.map(shot => ({ ...shot, imagePrompt: '' })))
  const { referenceId: id } = attach()
  ctx.documents.save(doc.id, '', { expectedVersion: 1, author: 'person' })
  const runId = run(id)
  const edits = [{ kind: 'adopt', runId, shotId: left }] as const
  const preview = service.previewSave(id, 2, edits)
  expect(preview.changes).toStrictEqual([{ shotId: left, after: candidates[0] }])
  expect(service.save(id, 2, edits, 'person').content).toBe(preview.content)
  expect(service.read(id, { shotId: left }).shots).toStrictEqual([candidates[0]])
  expect(service.read(id, { runId, shotId: left }).shots[0]?.imagePrompt).toBe('')
})

it.each(['', undefined])('显式传入 %j 清除首帧，省略字段保留原值', async imagePrompt => {
  const { service, attach } = await setup()
  const { referenceId: id } = attach()
  const update = { kind: 'update', shotId: left } as const
  service.save(id, 1, [{ ...update, fields: { imagePrompt: '旧提示词' } }], 'person')
  expect(service.previewSave(id, 2, [{ ...update, fields: {} }]).changes).toEqual([])
  const edits = [{ ...update, fields: { imagePrompt } }]
  const preview = service.previewSave(id, 2, edits)
  expect(preview.changes).toStrictEqual([{
    shotId: left, before: { ...shots[0], imagePrompt: '旧提示词' }, after: shots[0],
  }])
  expect(service.save(id, 2, edits, 'person').content).toBe(preview.content)
  expect(service.read(id, { limit: 2 }).shots).toStrictEqual(shots)
  expect(service.previewSave(id, 3, edits).changes).toEqual([])
})

it('同域资产可替换、清除，跨域或已删除的引用在提交时阻止整批保存', async () => {
  const { ctx, service, attach, doc } = await setup()
  await ctx.plugin(assets)
  const { referenceId: id } = attach()
  const asset = ctx.storyAssets.upsert(scope, { type: 'character', name: 'Lin' }, { author: 'person' })
  const denied = ctx.storyAssets.upsert(other, { type: 'character', name: 'Yun' }, { author: 'person' })
  const refs = ['@' + asset.refKey]
  const update = { kind: 'update', shotId: left, fields: { refs } } as const
  service.save(id, 1, [update], 'person')
  expect(service.read(id, { shotId: left }).shots[0]?.refs).toEqual(refs)
  for (const fields of [{ refs: ['@' + denied.refKey] }, { videoPrompt: '@char_missing 走近' }, { imagePrompt: '@@img_bad' }]) {
    expect(() => service.save(id, 2, [{ ...update, fields }], 'agent')).toThrow(expect.objectContaining(invalidShot))
  }
  const replace = [{ ...update, shotId: second }]
  service.previewSave(id, 2, replace)
  ctx.storyAssets.delete(asset.id)
  expect(() => service.save(id, 2, replace, 'person')).toThrow(expect.objectContaining(invalidShot))
  expect(ctx.documents.history(doc.id)).toHaveLength(2)
  service.save(id, 2, [{ ...update, fields: { refs: [] } }], 'person')
  expect(service.read(id, { shotId: left }).shots[0]?.refs).toEqual([])
})

it('拒绝越界帧、非递增帧、重叠、非法切点及空提示词，原文无法无损解析时定位行号', async () => {
  const { ctx, service, attach, doc } = await setup()
  const { referenceId: id } = attach()
  const first = shots[0]
  if (!first) throw new Error('缺少首镜')
  const blank = ctx.documents.create(scope, { ...storyboard, content: '' })
  const target = service.attach(scope, blank.id, service.read(id, { limit: 1 }).reference.mediaId)
  for (const frameMs of [[1000], [1, 1], [2, 1]]) {
    expect(() => service.save(target.referenceId, 1, [{ kind: 'add', shot: { ...first, frameMs } }], 'agent'))
      .toThrow(expect.objectContaining(invalidShot))
  }
  expect(ctx.documents.history(blank.id)).toHaveLength(1)
  const invalid: ShotEdit[] = [
    { kind: 'add', shot: first },
    { kind: 'split', shotId: left, atMs: 1000 },
    { kind: 'boundary', left: second, right: left, atMs: 800 },
    { kind: 'update', shotId: second, fields: { videoPrompt: '  ' } },
  ]
  for (const edit of invalid) {
    expect(() => service.save(id, 1, [{ kind: 'update', shotId: left, fields: { action: '新动作' } }, edit], 'agent'))
      .toThrow(expect.objectContaining(invalidShot))
  }
  expect(ctx.documents.read(doc.id)).toMatchObject({ version: 1, content: storyboard.content })
  const content = '#shot 1 [sh_0000]\nduration: 错误\n---\n手写旁白'
  ctx.documents.save(doc.id, content, { expectedVersion: 1, author: 'person' })
  expect(() => service.save(id, 2, [{ kind: 'split', shotId: left, atMs: 500 }], 'agent'))
    .toThrow(expect.objectContaining({ ...invalidShot, line: 2 }))
  expect(ctx.documents.read(doc.id)).toMatchObject({ version: 2, content })
})

it.each([
  [14, 'source: {'],
  [14, 'source: {"startMs":1000}'],
  [20, '转埸：切'],
  [21, '引用：['],
  [21, '引用：[1]'],
  [22, '视频提示词：'],
] as const)('第二镜多行动作后定位原文第 %i 行 %s，失败不追加 DOC 版本', async (line, replacement) => {
  const { ctx, service, doc, attach } = await setup()
  const { referenceId: id } = attach()
  const lines = writeStoryboard(shots.map(shot => shot.shotId === second ? { ...shot, action: '挥手\n回头' } : shot)).split('\n')
  lines[line - 1] = replacement
  const content = lines.join('\n')
  ctx.documents.save(doc.id, content, { expectedVersion: 1, author: 'person' })
  const edits = [{ kind: 'update', shotId: left, fields: { action: '向前' } }] as const
  const error = { ...invalidShot, line, shotId: second }
  expect(() => service.previewSave(id, 2, edits)).toThrow(expect.objectContaining(error))
  expect(() => service.save(id, 2, edits, 'person')).toThrow(expect.objectContaining(error))
  expect(ctx.documents.history(doc.id)).toHaveLength(2)
  expect(ctx.documents.read(doc.id)).toMatchObject({ version: 2, content })
})

it('双端预览后只提交胜出稿，响应丢失且已有后续改稿时按历史核对，不重复保存', async () => {
  const { ctx, service, attach, doc, select } = await setup()
  const { referenceId: id } = attach()
  const edits = [{ kind: 'split', shotId: left, atMs: 700 }] as const
  const preview = service.previewSave(id, 1, edits)
  const loser = [{ kind: 'update', shotId: left, fields: { action: '走远' } }] as const
  const otherPreview = service.previewSave(id, 1, loser)
  expect(service.findSavedVersion(id, 1, preview.content, 'person')).toBeUndefined()
  const save = ctx.documents.save.bind(ctx.documents)
  const lost = vi.spyOn(ctx.documents, 'save').mockImplementationOnce((...args) => {
    save(...args)
    throw new Error('响应丢失')
  })
  expect(() => service.save(id, 1, edits, 'person')).toThrow('响应丢失')
  lost.mockRestore()
  expect(() => service.save(id, 1, loser, 'agent')).toThrow(expect.objectContaining({
    code: 'HUA_DOC_VERSION_CONFLICT', currentVersion: 2,
  }))
  service.save(id, 2, loser, 'agent')
  expect(service.findSavedVersion(id, 1, preview.content, 'person')).toMatchObject({
    version: 2, content: preview.content, documentId: doc.id, basisRefs: [],
  })
  expect(service.findSavedVersion(id, 1, preview.content, 'agent')).toBeUndefined()
  expect(service.findSavedVersion(id, 1, otherPreview.content, 'person')).toBeUndefined()
  expect(ctx.documents.history(doc.id)).toHaveLength(3)
  select(other)
  expect(() => service.findSavedVersion(id, 1, preview.content, 'person')).toThrow(expect.objectContaining(notFound))
})

it('MED 经绑定作用域判断原片的项目访问权，缺少画布服务时显式失败，解除绑定后失去访问', async () => {
  const { ctx, attach, original, service } = await setup()
  const first = attach()
  expect(() => ctx.mediaStore.projectAccess(scope.id, original.id)).toThrow(expect.objectContaining({ code: 'HUA_MEDIA_OWNER_SCOPE_MISSING' }))
  ctx.provide('canvas', { get: () => { throw new Error('project scope does not read canvases') } } as never)
  await vi.waitFor(() => { expect(ctx.mediaStore.projectAccess(scope.id, original.id)).toBe(true) })
  expect(ctx.mediaStore.projectAccess(newProjectId(), original.id)).toBe(false)
  service.detach(first.referenceId)
  expect(ctx.mediaStore.projectAccess(scope.id, original.id)).toBe(false)
})
