/** 在同一临时库运行 DOC、MED 与 REF，只有媒体探测使用固定输出。 */
import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ShotIdSchema } from '@hua/contracts'
import { Config, HuaDatabase, openTestDatabase, type HuaDb } from '@hua/db'
import * as documents from '@hua/documents'
import { newCanvasId, newProjectId, uuidv7, type MediaObjectId } from '@hua/ids'
import * as media from '@hua/media-store'
import type { ReferenceChanged, ReferenceId, RefRunId, Shot } from '@hua/reference-video'
import * as local from '@hua/reference-video-local'
import { expect, it, onTestFinished, vi } from 'vitest'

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

async function setup() {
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
      runId, scope.kind, scope.id, id, key, state, JSON.stringify({ version: 1, shots: candidates, limitations: [] }),
    ]))
    return runId
  }
  return { ...fixture, database, doc, original: video, attach, outbox, refs, run }
}

it('重复加载只迁移一次，同源复用，换源先解除，提交后通知并保留文档', async () => {
  const { ctx, database, service, doc, attach, original, changed, outbox, refs, plugin, video } = await setup()
  await plugin.dispose()
  await ctx.plugin(local)
  expect(database.read(db => db.all("SELECT version FROM hua_migrations WHERE module='reference_video'"))).toEqual([{ version: 1 }])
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
