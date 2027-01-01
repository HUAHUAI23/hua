/** Playbooks SQLite provider 的方法快照和作品目录行为。 */
import { readFileSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { Config, HuaDatabase, openTestDatabase } from '@hua/db'
import { createDocumentsService, DOCUMENT_MIGRATIONS } from '@hua/documents'
import { newCanvasId, uuidv7 } from '@hua/ids'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { fingerprint } from '../src/stored-method.ts'
import * as playbooks from '@hua/playbooks'

function setup(legacy = false) {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('documents', DOCUMENT_MIGRATIONS)
  const migrations = playbooks.PLAYBOOK_MIGRATIONS
  const unregister = database.registerMigrations('playbooks', legacy ? migrations.slice(0, 3) : migrations)
  for (const table of ['documents', 'document_versions']) {
    database.registerBackupTable({ table, entityType: table === 'documents' ? 'document' : 'document_version' })
  }
  for (const table of ['script_methods', 'scripts', 'script_checkpoints']) {
    database.registerBackupTable({ table, entityType: table.slice(0, -1) })
  }
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  ctx.provide('documents', createDocumentsService(ctx))
  const scope = { kind: 'canvas', id: newCanvasId() } as const
  const other = { kind: 'canvas', id: newCanvasId() } as const
  const changed = vi.fn()
  const checkpoint = vi.fn()
  const onCheckpoint = vi.fn()
  ctx.on('hua/playbooks/checkpoint', checkpoint)
  const service = playbooks.createPlaybookCatalog({
    ctx, database, documents: ctx.documents, canAccess: item => item.kind === scope.kind && item.id === scope.id,
    onChanged: changed, onCheckpoint,
  })
  const stageId = brandString<playbooks.StageId>('draft')
  const stepId = brandString<playbooks.StepId>('write')
  const definition: playbooks.MethodDefinition = {
    name: '全剧写作', language: 'zh-Hans', formatVersion: 1, delivery: { stageId, stepId },
    stages: [{ id: stageId, title: '初稿', steps: [{
      id: stepId, title: '剧本', instruction: '按原文写全剧', scope: 'series', context: [{ kind: 'source' }],
    }] }],
  }
  return { database, ctx, scope, other, changed, checkpoint, onCheckpoint, service, definition, unregister }
}

const legacyMethods = JSON.parse(readFileSync(new URL('./fixtures/legacy-methods.json', import.meta.url), 'utf8')) as playbooks.MethodDefinition[]

describe('持久化方法与作品目录', () => {
  it.each(legacyMethods.flatMap(legacy => [false, true].map(explicit => ({ legacy, explicit }))))(
    '升级后 $legacy.name 仍可选，只保留主动指定的默认方法 (explicit=$explicit)', ({ legacy, explicit }) => {
      const { database, scope, service, unregister } = setup(true)
      const id = brandString<playbooks.MethodId>(uuidv7())
      const json = JSON.stringify(legacy)
      database.transaction(db => {
        db.writeSyncable('script_methods', {
          id, scope_kind: scope.kind, scope_id: scope.id, name: legacy.name,
          definition_json: json, fingerprint: fingerprint(json),
        })
      })
      unregister()
      const migrations = playbooks.PLAYBOOK_MIGRATIONS
      database.registerMigrations('playbooks', migrations.slice(0, 6))()
      expect(service.listMethods(scope).defaultMethod?.id).toBe(id)
      const work = service.createFromText(scope, {
        title: '旧作', methodId: id, text: '渡口', requestId: brandString<playbooks.RequestId>(uuidv7()),
      }, 'person')
      if (explicit) {
        const personal = service.publish(scope, { ...legacy, name: '个人方法' })
        service.setDefaultMethod(scope, personal.id)
        service.setDefaultMethod(scope, id)
      }
      database.registerMigrations('playbooks', migrations)
      const page = service.listMethods(scope)
      expect(page.defaultMethod?.id).toBe(explicit ? id : undefined)
      expect(page.items.map(item => item.id)).toContain(id)
      expect(service.read(work.id).method).toMatchObject({ ...legacy, id })
    },
  )

  it('从迁移 3 升级并重新登记后可打开旧作品，简介取创建版原文', () => {
    const { database, ctx, scope, definition, service, unregister } = setup(true)
    const personal = { ...definition, name: '四步短剧' }
    const method = { id: brandString<playbooks.MethodId>(uuidv7()), ...personal }
    const json = JSON.stringify(personal)
    const source = ctx.documents.create(scope, { title: '第一版', kind: 'text', content: '# 序章', author: 'person' })
    ctx.documents.save(source.id, '第二版', { author: 'person', expectedVersion: 1 })
    const id = brandString<playbooks.ScriptId>(uuidv7())
    database.transaction(db => {
      db.writeSyncable('script_methods', {
        id: method.id, scope_kind: scope.kind, scope_id: scope.id, name: method.name,
        definition_json: json, fingerprint: fingerprint(json),
      })
      db.writeSyncable('scripts', {
        id, scope_kind: scope.kind, scope_id: scope.id, title: '旧作', method_id: method.id,
        source_document_id: source.id, source_version: 1, revision: 1,
        episodes_json: '[]',
      })
    })
    const stored = () => database.read(db => db.get('SELECT fingerprint, definition_json FROM script_methods WHERE id=?', [method.id]))
    const before = stored()
    unregister()
    database.registerMigrations('playbooks', playbooks.PLAYBOOK_MIGRATIONS)()
    database.registerMigrations('playbooks', playbooks.PLAYBOOK_MIGRATIONS)
    expect(stored()).toEqual(before)
    expect(service.listMethods(scope).defaultMethod?.id).toBe(method.id)
    expect(service.read(id)).toMatchObject({
      title: '旧作', excerpt: '序章', archived: false, episodeCount: null,
      method, focus: { ...method.delivery, episode: null }, actions: ['estimate'],
    })
    service.update({ scriptId: id, expectedRevision: 1 }, { kind: 'archive' })
    const read = vi.spyOn(ctx.documents, 'read')
    expect(service.list(scope).items).toMatchObject([{ id, archived: true, excerpt: '序章' }])
    expect(read).not.toHaveBeenCalled()
  })

  it('备份恢复保留当时的长期要求，之后清空不改变备份', () => {
    const { database, ctx, scope, service, definition } = setup()
    const work = service.createFromText(scope, {
      title: '相遇', methodId: service.publish(scope, definition).id, requestId: brandString<playbooks.RequestId>(uuidv7()),
      text: '海上',
    }, 'person')
    const scriptId = work.id
    service.update({ scriptId, expectedRevision: 1 }, { kind: 'setCreativeNotes', text: '不用旁白' })
    const path = database.backup()
    service.update({ scriptId, expectedRevision: 2 }, { kind: 'setCreativeNotes', text: '  ' })
    expect(service.read(scriptId).creativeNotes).toBeUndefined()
    const restored = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
    try {
      const catalog = playbooks.createPlaybookCatalog({ ctx, database: restored, documents: ctx.documents, canAccess: () => true })
      expect(catalog.read(scriptId)).toMatchObject({ creativeNotes: '不用旁白', revision: 2 })
    } finally {
      restored.close()
    }
  })

  it('原文、作品和备份队列原子提交，丢失回执后重放只创建一份', () => {
    const { ctx, database, scope, service, definition, changed } = setup()
    const methodId = service.publish(scope, definition).id
    const input = { title: '相遇', methodId, requestId: brandString<playbooks.RequestId>(uuidv7()),
      text: '\n# 海上。\n第二行' }
    const updated = vi.fn()
    ctx.on('hua/documents/updated', updated)
    database.transaction(db => { db.exec("CREATE TRIGGER fail_create BEFORE INSERT ON scripts BEGIN SELECT RAISE(ABORT,'disk full'); END") })
    expect(() => service.createFromText(scope, input, 'person')).toThrow(expect.objectContaining({ code: 'HUA_PLY_STORAGE_FAILED' }))
    expect(ctx.documents.list(scope)).toEqual([])
    expect(database.read(db => db.all('SELECT id FROM cloud_outbox'))).toHaveLength(1)
    expect(updated).not.toHaveBeenCalled()
    database.transaction(db => { db.exec('DROP TRIGGER fail_create') })
    const created = service.createFromText(scope, input, 'person')
    const restarted = playbooks.createPlaybookCatalog({ ctx, database, documents: ctx.documents, canAccess: () => true })
    expect(restarted.createFromText(scope, input, 'person')).toEqual(created)
    expect(ctx.documents.list(scope)).toHaveLength(1)
    expect(changed).toHaveBeenCalledTimes(2)
    expect(updated).toHaveBeenCalledOnce()
    expect(() => restarted.createFromText(scope, { ...input, text: '变更' }, 'person'))
      .toThrow(expect.objectContaining({ code: 'HUA_PLY_REQUEST_CONFLICT' }))
    expect(service.list(scope).items).toMatchObject([{ excerpt: '海上。', archived: false, episodeCount: null }])
    expect(() => service.update({ scriptId: created.id, expectedRevision: 1 }, { kind: 'addEpisode', title: '二' }))
      .toThrow(expect.objectContaining({ code: 'HUA_PLY_INVALID_POSITION' }))
  })

  it('冻结已发布方法、校验原文版本、域隔离并稳定续查同毫秒分页', () => {
    const { database, ctx, scope, other, changed, service, definition } = setup()
    const method = service.publish(scope, definition)
    const revised = service.publish(scope, { ...definition, name: '修订方法' })
    expect(revised.id).not.toBe(method.id)
    expect(service.method(method.id)).toEqual(method)
    expect(() => service.publish(other, definition)).toThrow(expect.objectContaining({ code: 'HUA_PLY_NOT_FOUND' }))
    const source = ctx.documents.create(scope, { kind: 'text', title: '原文', content: '初稿', author: 'person' })
    const input = { title: '作品', methodId: method.id, source: { documentId: source.id, version: 1 } }
    let clock = 2000
    const now = vi.spyOn(Date, 'now').mockImplementation(() => ++clock)
    const work = service.create(scope, input)
    now.mockRestore()
    expect(work).toMatchObject({ revision: 1, method, source: input.source })
    expect(work.updatedAt).toBe(service.read(work.id).updatedAt)
    expect(work.updatedAt).toBe(service.list(scope).items.find(item => item.id === work.id)?.updatedAt)
    expect(service.list(scope).items).toMatchObject([{ id: work.id, title: '作品', progress: { completed: 0, total: 1 } }])
    expect(service.read(work.id).source).toEqual(input.source)
    expect(() => service.listMethods(other)).toThrow(expect.objectContaining({ code: 'HUA_PLY_NOT_FOUND' }))
    expect(() => service.create(other, input)).toThrow(expect.objectContaining({ code: 'HUA_PLY_NOT_FOUND' }))
    expect(() => service.update({ scriptId: work.id, expectedRevision: 1 }, { kind: 'setEpisodeCount', count: 2, confirmed: false }))
      .toThrow(expect.objectContaining({ code: 'HUA_PLY_INVALID_POSITION' }))

    const multiEpisode = service.create(scope, { ...input, title: '目录损坏' })
    database.transaction(db => {
      db.run('UPDATE scripts SET episodes_json=? WHERE id=?', [JSON.stringify([
        { episode: 1, title: '第一集' }, { episode: 1, title: '第二集' },
      ]), multiEpisode.id])
    })
    expect(() => service.read(multiEpisode.id)).toThrow(expect.objectContaining({ code: 'HUA_PLY_STORAGE_FAILED' }))
    expect(() => service.list(scope)).toThrow(expect.objectContaining({ code: 'HUA_PLY_STORAGE_FAILED' }))

    ctx.documents.save(source.id, '新版原文', { author: 'person', expectedVersion: 1 })
    expect(() => service.create(scope, input)).toThrow(expect.objectContaining({ code: 'HUA_PLY_STALE_INPUT' }))

    vi.spyOn(Date, 'now').mockReturnValue(1234)
    try {
      const third = service.publish(scope, { ...definition, name: '第三种方法' })
      const fourth = service.publish(scope, { ...definition, name: '第四种方法' })
      expect(third.updatedAt).toBe(1234)
      expect(fourth.updatedAt).toBe(1234)
      const firstPage = service.listMethods(scope, { limit: 1 })
      const secondPage = service.listMethods(scope, firstPage.next)
      const thirdPage = service.listMethods(scope, secondPage.next)
      const fourthPage = service.listMethods(scope, thirdPage.next)
      const ids = [...firstPage.items, ...secondPage.items, ...thirdPage.items, ...fourthPage.items].map(row => row.id)
      expect(new Set(ids)).toHaveProperty('size', 4)
      expect(fourthPage.next).toBeUndefined()
      const pagedIds = [firstPage, secondPage, thirdPage, fourthPage].flatMap(page => page.items.map(item => item.id))
      expect(pagedIds).toEqual(database.read(db => db.all('SELECT id FROM script_methods ORDER BY updated_at DESC, id DESC').map(row => row.id)))
    } finally {
      vi.restoreAllMocks()
    }
    expect(changed).toHaveBeenCalledTimes(6)
    expect(changed.mock.calls[0]?.[0]).toMatchObject({ scope, methodId: method.id })
    expect(database.read(db => db.all('SELECT id FROM script_methods ORDER BY updated_at DESC, id DESC'))).toHaveLength(4)
  })
})

function restored() {
  const fixture = setup()
  const { database, ctx, scope, service, definition } = fixture
  const { stageId, stepId } = definition.delivery
  const method = service.publish(scope, {
    ...definition,
    stages: [{
      ...definition.stages[0]!, episodic: { resumeStep: stepId, batchSize: 3, continuity: 1 },
      steps: [{ ...definition.stages[0]!.steps[0]!, scope: 'episode', context: [{ kind: 'source' }, { kind: 'continuity', count: 1 }] }],
    }],
  })
  const docs = ctx.documents
  const original = docs.create(scope, { kind: 'text', title: '原文', content: '原文', author: 'person' })
  const source = { documentId: original.id, version: 1 }
  const episodes = [1, 2, 3].map(episode => ({ episode, title: String(episode) }))
  const { id } = service.create(scope, { methodId: method.id, title: '三集', source })
  service.update({ scriptId: id, expectedRevision: 1 }, { kind: 'setEpisodeCount', count: 3, confirmed: false })
  let previous: playbooks.Checkpoint | undefined
  for (const { episode, title } of episodes) {
    const position = { stageId, stepId, episode }
    const inputs = [{ ...source, position: null }]
    const materials = previous ? [...inputs, {
      documentId: previous.documentId, version: previous.version, position: previous.position, checkpointId: previous.id, sourceSeq: 1,
    }] : inputs
    const script = docs.create(scope, {
      kind: 'script', title, content: title, author: 'agent',
      basisRefs: materials.map(({ documentId, version }) => ({ documentId, version })),
    })
    database.transaction(db => {
      db.writeSyncable('script_checkpoints', {
        id: uuidv7(), script_id: id, stage_id: stageId, step_id: stepId, episode_no: episode, seq: 1,
        parent_id: null, document_id: script.id, version: 1, inputs_json: JSON.stringify(materials), author: 'agent',
      })
      db.writeSyncable('scripts', { id, revision: episode + 1 })
    })
    previous = service.read(id, position).checkpoints[0]!
  }
  fixture.changed.mockClear()
  const step = { stageId, stepId, episode: 2, expectedRevision: 4, scriptId: id }
  const second = service.handoff(id, 2)
  const draft = { ...second, version: 2 }
  docs.save(second.documentId, '手改', { author: 'person', expectedVersion: 1 })
  return { ...fixture, docs, id, step, second, draft }
}

it('首次分集由集号还原集键，缩减尾集再增加时不复用旧键', () => {
  const { database, id, service, step } = restored()
  const keys = () => database.read(db => db.get('SELECT episode_keys FROM scripts WHERE id=?', [id])?.episode_keys)
  expect(keys()).toBeNull()
  expect(service.read(id).episodeKeys).toEqual([1, 2, 3])
  const smaller = service.update(step, { kind: 'setEpisodeCount', count: 2, confirmed: true })
  expect(keys()).not.toBeNull()
  service.update({ scriptId: id, expectedRevision: smaller.revision }, { kind: 'setEpisodeCount', count: 3, confirmed: false })
  expect(service.read(id).episodeKeys).toEqual([1, 2, 4])
})

it('无运行记录时按采纳版本交接，第二集改稿和恢复均追加版本，第三集仍引用旧稿', () => {
  const { docs, service, scope, database, id, step, second, draft, checkpoint, onCheckpoint, changed } = restored()
  const first = service.handoff(id, 1)
  const original = service.read(id, step).checkpoints[0]!
  expect(original).toMatchObject({ ...second, kind: 'adopt' })
  expect(original).not.toHaveProperty('runId')
  expect(service.list(scope).items[0]?.progress.completed).toBe(3)
  expect(service.read(id, step).actions).toEqual(['amend'])
  expect(() => service.handoff(id, 2)).toThrow(expect.objectContaining({ code: 'HUA_PLY_STALE_INPUT' }))
  expect(() => service.amend({ ...step, expectedRevision: 3 }, draft))
    .toThrow(expect.objectContaining({ code: 'HUA_PLY_REVISION_CONFLICT' }))
  const outbox = () => database.read(db => db.all('SELECT entity_type FROM cloud_outbox ORDER BY rowid'))
  const before = outbox().length
  const amended = service.amend(step, draft)
  expect(service.amend(step, draft)).toEqual(amended)
  expect(service.read(id, step)).toEqual(amended)
  expect(outbox().slice(before)).toEqual([{ entity_type: 'script_checkpoint' }, { entity_type: 'script' }])
  expect(changed).toHaveBeenCalledTimes(1)
  const event = { ...draft, scriptId: id, revision: 5, position: original.position, seq: 2 }
  expect(checkpoint).toHaveBeenCalledExactlyOnceWith(event)
  expect(onCheckpoint).toHaveBeenCalledExactlyOnceWith(event)
  expect(service.handoff(id, 2)).toEqual(draft)
  expect(service.list(scope).items[0]?.progress.completed).toBe(3)
  expect(service.read(id).focus.episode).toBe(3)
  const restoredVersion = docs.restoreVersion(second.documentId, 1, { author: 'person', expectedVersion: 2 })
  const latest = { ...second, version: restoredVersion.version }
  const latestAmended = service.amend({ ...step, expectedRevision: 5 }, latest)
  expect(service.read(id, step)).toEqual(latestAmended)
  expect(service.read(id, step).checkpoints).toEqual([
    original,
    { ...original, ...draft, kind: 'amend', id: amended.checkpoints[1]!.id, seq: 2, parentId: original.id },
    { ...original, ...latest, kind: 'amend', id: latestAmended.checkpoints[2]!.id, seq: 3, parentId: amended.checkpoints[1]!.id },
  ])
  expect(service.handoff(id, 1)).toEqual(first)
  expect(service.handoff(id, 2)).toEqual(latest)
  expect(() => service.handoff(id, 3)).toThrow(expect.objectContaining({ code: 'HUA_PLY_STALE_INPUT' }))
  expect(service.read(id, { ...step, episode: 3 }).changes).toEqual([{ ...second, position: original.position, currentVersion: 3 }])
})

it('从旧检查点重做后重新加载，跨集传递失效，仍能切回手改稿继续', () => {
  const { docs, service, id, step, draft } = restored()
  const amended = service.amend(step, draft)
  const [original, manual] = amended.checkpoints
  const target = { scriptId: id, position: amended.focus, expectedRevision: amended.revision, checkpointId: original!.id, mode: 'redo' } as const
  const plan = service.previewReopen(target)
  expect(plan.affected.map(item => item.position.episode)).toEqual([3])
  expect(() => service.reopen({ ...target, mode: 'continue' }, plan.fingerprint, 'person'))
    .toThrow(expect.objectContaining({ code: 'HUA_PLY_STALE_INPUT' }))
  const reopened = service.reopen(target, plan.fingerprint, 'person')
  expect(reopened.progress.completed).toBe(1)
  expect(reopened.actions).toContain('estimate')
  expect(reopened.checkpoints.at(-1)).toMatchObject({ kind: 'reopen', mode: 'redo', sourceId: original!.id, version: 3 })
  expect(() => service.handoff(id, 2)).toThrow(expect.objectContaining({ code: 'HUA_PLY_STALE_INPUT' }))
  expect(docs.read(draft.documentId).content).toBe('2')
  expect(docs.read(draft.documentId, { version: 2 }).content).toBe('手改')
  expect(() => service.reopen(target, plan.fingerprint, 'person'))
    .toThrow(expect.objectContaining({ code: 'HUA_PLY_REVISION_CONFLICT' }))
  const back = { ...target, checkpointId: manual!.id, expectedRevision: reopened.revision, mode: 'continue' } as const
  const next = service.reopen(back, service.previewReopen(back).fingerprint, 'person')
  expect(next.focus.episode).toBe(3)
  expect(next.progress.completed).toBe(2)
  expect(docs.read(draft.documentId).content).toBe('手改')
  expect(service.handoff(id, 2).version).toBe(4)
  const read = vi.spyOn(docs, 'read')
  const history = service.history(id)
  expect(read).not.toHaveBeenCalled()
  expect(history.revision).toBe(next.revision)
  expect(history.groups.map(group => group.position.episode)).toEqual([1, 2, 3])
  expect(history.groups[1]).toEqual({
    position: amended.focus, documentId: draft.documentId,
    records: [
      { id: service.read(id, step).checkpoints.at(-1)!.id, version: 4, kind: 'continue' },
      { id: reopened.checkpoints.at(-1)!.id, version: 3, kind: 'redo' },
      { id: manual!.id, version: 2, kind: 'amend' },
      { id: original!.id, version: 1, kind: 'adopt' },
    ],
  })
})

it('预览沿实际引用传递到第三集，确认期间下游稿变化则不写入', () => {
  const { docs, service, id, step } = restored()
  const first = service.read(id, { ...step, episode: 1 })
  const cp = first.checkpoints[0]!
  const target = { scriptId: id, position: first.focus, expectedRevision: first.revision, checkpointId: cp.id, mode: 'redo' } as const
  const plan = service.previewReopen(target)
  expect(plan.affected.map(item => [item.position.episode, item.version])).toEqual([[2, 2], [3, 1]])
  docs.save(plan.affected[1]!.documentId, '第三集新稿', { author: 'person', expectedVersion: 1 })
  expect(() => service.reopen(target, plan.fingerprint, 'person')).toThrow(expect.objectContaining({ code: 'HUA_PLY_STALE_INPUT' }))
  expect(docs.read(cp.documentId).version).toBe(1)
})

it('活动运行阻止手改，写作品失败则同时回滚检查点、修订和 outbox', () => {
  const { database, id, step, draft, service, checkpoint, changed } = restored()
  const original = service.read(id, step).checkpoints[0]!
  const target = { scriptId: id, position: original.position, expectedRevision: 4, checkpointId: original.id, mode: 'redo' } as const
  const { fingerprint } = service.previewReopen(target)
  const run = uuidv7()
  database.transaction(db => db.run(`INSERT INTO script_runs
    (id, created_at, updated_at, script_id, request_id, request_hash, position_json, inputs_json, target_json, state)
    VALUES (?, 1, 1, ?, ?, 'hash', ?, '[]', '{}', 'unknown')`, [run, id, uuidv7(), JSON.stringify(step)]))
  expect(() => service.amend(step, draft)).toThrow(expect.objectContaining({ code: 'HUA_PLY_BUSY' }))
  expect(() => service.previewReopen(target)).toThrow(expect.objectContaining({ code: 'HUA_PLY_BUSY' }))
  expect(() => service.reopen(target, fingerprint, 'person')).toThrow(expect.objectContaining({ code: 'HUA_PLY_BUSY' }))
  database.transaction(db => {
    db.run("UPDATE script_runs SET state='failed' WHERE id=?", [run])
    db.exec("CREATE TRIGGER prevent_edit BEFORE UPDATE ON scripts BEGIN SELECT RAISE(ABORT, 'rollback'); END")
  })
  const before = database.read(db => db.all('SELECT * FROM cloud_outbox'))
  expect(() => service.amend(step, draft)).toThrow(expect.objectContaining({ code: 'HUA_PLY_STORAGE_FAILED' }))
  expect(() => service.reopen(target, fingerprint, 'person')).toThrow(expect.objectContaining({ code: 'HUA_PLY_STORAGE_FAILED' }))
  expect(database.read(db => db.get('SELECT current_version FROM documents WHERE id=?', [draft.documentId]))).toEqual({ current_version: 2 })
  expect(database.read(db => db.all('SELECT * FROM cloud_outbox'))).toEqual(before)
  expect(service.read(id, step)).toMatchObject({ revision: 4, checkpoints: [{ seq: 1 }] })
  expect(changed).not.toHaveBeenCalled()
  expect(checkpoint).not.toHaveBeenCalled()
})

it('历史版本丢失或存储依据不一致时阻止相关位置交接', () => {
  const { database, id, step, draft, second, service } = restored()
  service.amend(step, draft)
  database.transaction(db => db.run('UPDATE document_versions SET deleted_at=1 WHERE document_id=? AND version=1', [second.documentId]))
  expect(service.handoff(id, 2)).toEqual(draft)
  const third = { ...step, episode: 3 }
  expect(service.read(id, third).changes).toContainEqual(expect.objectContaining({ ...second, currentVersion: null }))
  expect(service.read(id, third).actions).toEqual([])
  database.transaction(db => db.run("UPDATE script_checkpoints SET inputs_json='[]' WHERE episode_no=2 AND seq=2"))
  expect(() => service.handoff(id, 2)).toThrow(expect.objectContaining({ code: 'HUA_PLY_STALE_INPUT' }))
  database.transaction(db => db.run("UPDATE script_checkpoints SET inputs_json='[{}]' WHERE episode_no=2 AND seq=2"))
  expect(() => service.read(id, step)).toThrow(expect.objectContaining({ code: 'HUA_PLY_STORAGE_FAILED' }))
})

it('列表与焦点切换复用依据，DOC 变更和历史墓碑在作品修订不变时使预览失效', () => {
  const { database, docs, id, service, scope, step } = restored()
  const first = service.handoff(id, 1)
  const read = vi.spyOn(docs, 'read')
  const summary = service.list(scope).items[0]!
  expect(summary.progress.completed).toBe(3)
  expect(read).toHaveBeenCalled()
  read.mockClear()
  expect(service.read(id, step).actions).toEqual(['amend'])
  expect(service.read(id, { ...step, episode: 1 }).actions).toContain('handoff')
  expect(read).not.toHaveBeenCalled()

  docs.save(first.documentId, '改稿', { expectedVersion: 1, author: 'person' })
  expect(service.list(scope).items[0]).toMatchObject({ revision: summary.revision, progress: { completed: 3 } })
  expect(service.read(id, step).changes).not.toContainEqual(expect.objectContaining({ ...first }))
  database.transaction(db => db.run('UPDATE document_versions SET deleted_at=1 WHERE document_id=? AND version=1', [first.documentId]))
  expect(service.read(id, step).changes).toContainEqual(expect.objectContaining({ ...first, currentVersion: null }))
})

it('方法 2 保存阶段、模块与确认方式，拒绝缺失、重复和跨组重复的模块键', () => {
  const { service, scope, definition } = setup()
  const old = service.publish(scope, definition)
  const stage = definition.stages[0]!
  const module = { key: 'M01', name: '节奏', body: '动静相间', activateWhen: ['长段落'], isEnabled: true, version: 2 }
  const step = { ...stage.steps[0]!, checkpoint: 'auto_if_ready' as const, mayActivate: ['M01'] }
  const updated = {
    ...definition, formatVersion: 2, modules: [module],
    stages: [{ ...stage, instruction: '先写场景', openingMessage: '欢迎', deliverable: '正文', steps: [step] }],
  }
  const saved = service.publish(scope, updated)
  expect(service.method(saved.id)).toMatchObject(updated)
  expect(service.method(old.id)).toEqual(old)
  for (const patch of [
    { formatVersion: 1 }, { formatVersion: 3 }, { modules: [] }, { modules: [module, module] },
    { modules: [{ ...module, version: 0 }] }, { modules: [{ ...module, activateWhen: [' '] }] },
    { stages: [{ ...stage, steps: [{ ...step, modules: ['M01'] }] }] },
    { stages: [{ ...stage, steps: [step, { ...step, id: brandString<playbooks.StepId>('later') }] }] },
  ]) {
    expect(() => service.publish(scope, { ...updated, ...patch })).toThrow(expect.objectContaining({ code: 'HUA_PLY_INVALID_METHOD' }))
  }
})

it('按作品修订保护人物，合并保留双方文字和分集选择，交接只复制当前设定', () => {
  const { service, id, step, database, ctx } = restored()
  const edit = (change: playbooks.ScriptChange) => service.update({ scriptId: id, expectedRevision: service.read(id).revision }, change)
  const add = (name: string, goal: string) => edit({ kind: 'addCharacter', profile: { name, goal } }).characters!.at(-1)!
  const a = add(' 阿海 ', '等船')
  expect(() => service.update(step, { kind: 'deleteCharacter', id: a.id })).toThrow(expect.objectContaining({ code: 'HUA_PLY_REVISION_CONFLICT' }))
  expect(() => add('阿海', '同名')).toThrow(expect.objectContaining({ code: 'HUA_PLY_REQUEST_CONFLICT' }))
  expect(() => add(' ', '空名')).toThrow(expect.objectContaining({ code: 'HUA_PLY_MISSING_INPUT' }))
  expect(() => edit({ kind: 'mergeCharacters', keep: a.id, remove: a.id })).toThrow()
  const b = add('海哥', '寻人')
  edit({ kind: 'selectCharacters', position: step, ids: [b.id] })
  edit({ kind: 'mergeCharacters', keep: a.id, remove: b.id })
  const other = playbooks.createPlaybookCatalog({ ctx, database, documents: ctx.documents, canAccess: () => true })
  expect(other.read(id, step).characters).toMatchObject([{ name: '阿海', goal: '等船\n寻人', selected: true }])
  expect(other.read(id, { ...step, episode: 1 }).characters?.[0]?.selected).toBe(true)
  const copy = other.handoff(id, 1)
  expect(copy.characters).toEqual([{ id: a.id, name: '阿海', goal: '等船\n寻人', address: '', personality: '', relationships: '' }])
  edit({ kind: 'deleteCharacter', id: a.id })
  expect(copy.characters?.[0]?.name).toBe('阿海')
  expect(service.handoff(id, 1)).not.toHaveProperty('characters')
})

it('分集取消所有人物后保留空选择，新增和自动整理只补入默认参考，删集后跟随永久集键', () => {
  const { service, id, step, docs, draft, database, ctx } = restored()
  const edit = (change: playbooks.ScriptChange) => service.update({ scriptId: id, expectedRevision: service.read(id).revision }, change)
  edit({ kind: 'addCharacter', profile: { name: '阿海' } })
  edit({ kind: 'selectCharacters', position: step, ids: [] })
  const next = edit({ kind: 'addCharacter', profile: { name: '林澈' } })
  docs.save(draft.documentId, '小江：目标：等船', { author: 'person', expectedVersion: 2 })
  service.amend({ ...step, expectedRevision: next.revision }, { documentId: draft.documentId, version: 3 })
  const other = playbooks.createPlaybookCatalog({ ctx, database, documents: ctx.documents, canAccess: () => true })
  const selected = (episode: number) => other.read(id, { ...step, episode }).characters!.filter(c => c.selected).map(c => c.name)
  expect(selected(2)).toEqual([])
  expect(selected(1)).toEqual(['阿海', '林澈', '小江'])
  edit({ kind: 'deleteEpisode', episode: 1, confirmed: true })
  expect(selected(1)).toEqual([])
  expect(selected(2)).toEqual(['阿海', '林澈', '小江'])
  edit({ kind: 'setEpisodeCount', count: 1, confirmed: true })
  edit({ kind: 'setEpisodeCount', count: 2, confirmed: false })
  expect(selected(2)).toEqual(['阿海', '林澈', '小江'])
})

it('采用手改稿时保留作者清空的字段和有出入的来源，可逐项确认', () => {
  const { service, step, docs, draft, id } = restored()
  const a = service.update(step, { kind: 'addCharacter', profile: { name: '阿海', goal: '等船', personality: '' } }).characters![0]!
  const quote = '阿海：目标：找人，性格：急躁，关系：阿水的哥哥，称呼：海哥'
  docs.save(draft.documentId, quote + '\nName: Lin\nGoal: wait', { author: 'person', expectedVersion: 2 })
  const ref = { documentId: draft.documentId, version: 3 }
  const adopted = service.amend({ ...step, expectedRevision: 5 }, ref)
  expect(adopted.characters).toMatchObject([
    { name: '阿海', goal: '等船', personality: '', relationships: '阿水的哥哥', address: '海哥', differences: [
      { field: 'goal', proposed: '找人', quote, ...ref }, { field: 'personality', proposed: '急躁', ...ref },
    ] },
    { name: 'Lin', goal: 'wait' },
  ])
  const changed = service.update({ scriptId: id, expectedRevision: adopted.revision }, {
    kind: 'editCharacter', id: a.id, patch: { goal: '找人' },
  })
  expect(changed.characters?.[0]).toMatchObject({
    goal: '找人', sources: { goal: { ...ref, quote } }, differences: [{ field: 'personality' }],
  })
})

it.each([
  '本章目标：写完第一幕\n剧情目标：找到线索\n目标：找到妹妹',
  'Chapter goal: Finish act one\nPlot Goal: Find a clue\nGoal: Leave town',
])('字段前的普通文案不能充当人物名，正文仍需模型整理 %s', text => {
  const { service, step, docs, draft } = restored()
  docs.save(draft.documentId, text, { author: 'person', expectedVersion: 2 })
  const view = service.amend(step, { documentId: draft.documentId, version: 3 })
  expect(view.characters).toEqual([])
  expect(view.characterSync).toMatchObject([{ state: 'pending', documentId: draft.documentId, version: 3 }])
})
