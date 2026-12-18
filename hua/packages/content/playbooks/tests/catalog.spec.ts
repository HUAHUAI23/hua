/** Playbooks SQLite provider 的方法快照和作品目录行为。 */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { openTestDatabase } from '@hua/db'
import { createDocumentsService, DOCUMENT_MIGRATIONS } from '@hua/documents'
import { newCanvasId } from '@hua/ids'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as playbooks from '@hua/playbooks'

describe('持久化方法与作品目录', () => {
  it('冻结已发布方法、校验原文版本、域隔离并稳定续查同毫秒分页', () => {
    const { database, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    database.registerMigrations('documents', DOCUMENT_MIGRATIONS)
    database.registerMigrations('playbooks', playbooks.PLAYBOOK_MIGRATIONS)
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
    const service = playbooks.createPlaybookCatalog({
      ctx, database, documents: ctx.documents, canAccess: item => item.kind === scope.kind && item.id === scope.id, onChanged: changed,
    })
    const stageId = brandString<playbooks.StageId>('draft')
    const stepId = brandString<playbooks.StepId>('write')
    const definition: playbooks.MethodDefinition = {
      name: '全剧写作', language: 'zh-Hans', formatVersion: 1, delivery: { stageId, stepId },
      stages: [{ id: stageId, title: '初稿', steps: [{
        id: stepId, title: '剧本', instruction: '按原文写全剧', scope: 'series', context: [{ kind: 'source' }],
      }] }],
    }
    const method = service.publish(scope, definition)
    const revised = service.publish(scope, { ...definition, name: '修订方法' })
    expect(revised.id).not.toBe(method.id)
    expect(service.method(method.id)).toEqual(method)
    expect(() => service.publish(other, definition)).toThrow(expect.objectContaining({ code: 'HUA_PLY_NOT_FOUND' }))
    const source = ctx.documents.create(scope, { kind: 'text', title: '原文', content: '初稿', author: 'person' })
    const input = { title: '作品', methodId: method.id, source: { documentId: source.id, version: 1 }, episodes: [{ episode: 1, title: '第一集' }] }
    let clock = 2000
    const now = vi.spyOn(Date, 'now').mockImplementation(() => ++clock)
    const work = service.create(scope, input)
    now.mockRestore()
    expect(work).toMatchObject({ revision: 1, method, source: input.source })
    expect(work.updatedAt).toBe(service.read(work.id).updatedAt)
    expect(work.updatedAt).toBe(service.list(scope).items.find(item => item.id === work.id)?.updatedAt)
    expect(service.list(scope).items).toMatchObject([{ id: work.id, title: '作品', progress: { completed: 0, total: 1 } }])
    expect(service.read(work.id).source).toEqual(input.source)
    expect(() => service.methods(other)).toThrow(expect.objectContaining({ code: 'HUA_PLY_NOT_FOUND' }))
    expect(() => service.create(other, input)).toThrow(expect.objectContaining({ code: 'HUA_PLY_NOT_FOUND' }))
    expect(() => service.create(scope, { ...input, episodes: [{ episode: 2, title: '跳号' }] }))
      .toThrow(expect.objectContaining({ code: 'HUA_PLY_INVALID_POSITION' }))

    const multiEpisode = service.create(scope, {
      ...input, title: '两集作品', episodes: [{ episode: 1, title: '第一集' }, { episode: 2, title: '第二集' }],
    })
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
      const firstPage = service.methods(scope, { limit: 1 })
      const secondPage = service.methods(scope, firstPage.next)
      const thirdPage = service.methods(scope, secondPage.next)
      const fourthPage = service.methods(scope, thirdPage.next)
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
