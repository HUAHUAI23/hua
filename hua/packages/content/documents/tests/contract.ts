/** 内存和持久化服务共用的文档行为用例。 */
import type { Context } from '@deepseek-ai/cordis'
import { DocumentError, newDocumentId, type Documents } from '@hua/documents'
import { isUuidV7, newCanvasId, newProjectId } from '@hua/ids'
import { expect, it } from 'vitest'

const project = { kind: 'project', id: newProjectId() } as const
const input = { kind: 'script', title: '序幕', content: '夜🌙雨', author: 'person' } as const
const write = { expectedVersion: 1, author: 'agent' } as const

function isListenerWarning(value: unknown): value is { documentId: string; version: number; error: unknown } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record.documentId === 'string' && typeof record.version === 'number' && 'error' in record
}

/**
 * @param setup - 为各用例提供独立的空文档服务。
 */
export function documentsContract(setup: () => Documents | Promise<Documents>): void {
  it('isolates projects and canvases and lists only matching summaries in newest-first order', async () => {
    const docs = await setup()
    const canvas = { kind: 'canvas', id: newCanvasId() } as const
    const script = docs.create(project, input)
    const other = docs.create({ kind: 'project', id: newProjectId() }, input)
    const board = docs.create(project, { ...input, kind: 'storyboard' })
    const text = docs.create(canvas, { ...input, kind: 'text' })
    expect(isUuidV7(script.id)).toBe(true)
    expect(script).toMatchObject({ scope: project, kind: 'script', title: '序幕', currentVersion: 1 })
    expect(script).not.toHaveProperty('content')
    expect(other.id).not.toBe(script.id)
    expect(docs.list(canvas)).toEqual([text])
    expect(docs.list(project, { kind: 'storyboard' })).toEqual([board])
    expect(docs.list(project, { kind: 'text' })).toEqual([])
    const updated = docs.save(script.id, '修改', write)
    const summaries = docs.list(project)
    expect(summaries).toHaveLength(2)
    expect(summaries.find(view => view.id === script.id)).toMatchObject({ currentVersion: 2 })
    expect(summaries.find(view => view.id === script.id)?.updatedAt).toBeGreaterThanOrEqual(script.updatedAt)
    expect(summaries).toEqual(summaries.toSorted((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id)))
    expect(updated.version).toBe(2)
  })

  it('reads a historical UTF-16 range alongside the current pointer and rejects invalid offsets', async () => {
    const docs = await setup()
    const { id } = docs.create(project, input)
    docs.save(id, '', write)
    expect(docs.read(id)).toMatchObject({ documentId: id, version: 2, content: '', author: 'agent', basisRefs: [] })
    expect(docs.read(id, { version: 1, range: { from: 1, to: 3 } })).toMatchObject({
      document: { id, currentVersion: 2 }, version: 1, author: 'person', content: '🌙',
    })
    expect(docs.read(id, { version: 1, range: { from: 4, to: 4 } }).content).toBe('')
    for (const range of [{ from: -1, to: 1 }, { from: 2, to: 1 }, { from: 0, to: 5 }, { from: 0.5, to: 2 }]) {
      expect(() => docs.read(id, { version: 1, range })).toThrow(expect.objectContaining({ code: 'HUA_DOC_INVALID_RANGE' }))
    }
  })

  it('rejects stale saves and restores without changing the winning version or history', async () => {
    const docs = await setup()
    const { id } = docs.create(project, input)
    const first = docs.read(id)
    const second = docs.save(id, '胜出', write)
    const history = docs.history(id)
    const conflict = { code: 'HUA_DOC_VERSION_CONFLICT', currentVersion: 2 }
    expect(() => docs.save(id, '过期草稿', write)).toThrow(expect.objectContaining(conflict))
    expect(() => docs.restoreVersion(id, 1, write)).toThrow(expect.objectContaining(conflict))
    expect(docs.history(id)).toEqual(history)
    expect(docs.read(id)).toMatchObject(second)
    expect(first.document.currentVersion).toBe(1)
    const restored = docs.restoreVersion(id, 1, { expectedVersion: 2, author: 'system' })
    expect(restored).toMatchObject({ documentId: id, content: first.content, version: 3, author: 'system' })
    expect(docs.read(id, { version: 2 })).toMatchObject(second)
    const versions = docs.history(id)
    expect(versions.map(item => item.version)).toEqual([3, 2, 1])
    expect(versions.map(item => item.id)).toEqual([restored.id, second.id, first.id])
    expect(new Set(versions.map(item => item.id)).size).toBe(3)
    for (const item of versions) {
      expect(isUuidV7(item.id)).toBe(true)
      expect(item).not.toHaveProperty('content')
    }
  })

  it('preserves actual upstream versions across edits and recovers their staleness on restore', async () => {
    const docs = await setup()
    const upstream = docs.create(project, input)
    const unchanged = docs.create(project, { ...input, kind: 'text' })
    const ref = { documentId: upstream.id, version: 1 }
    const basisRefs = [ref, { documentId: unchanged.id, version: 1 }]
    const { id } = docs.create(project, { ...input, kind: 'storyboard', basisRefs })
    const fresh = { stale: false, changes: [] }
    expect(docs.staleness(id)).toEqual(fresh)
    docs.save(upstream.id, '上游改稿', write)
    const stale = { stale: true, changes: [{ ...ref, currentVersion: 2 }] }
    expect(docs.staleness(id)).toEqual(stale)
    expect(docs.save(id, '手动修改', write).basisRefs).toEqual(basisRefs)
    expect(docs.staleness(id)).toEqual(stale)
    docs.save(id, '同步', { ...write, expectedVersion: 2, basisRefs: [{ ...ref, version: 2 }] })
    expect(docs.staleness(id)).toEqual(fresh)
    expect(docs.restoreVersion(id, 1, { ...write, expectedVersion: 3 }).basisRefs).toEqual(basisRefs)
    expect(docs.staleness(id)).toEqual(stale)
    docs.save(id, '独立稿件', { ...write, expectedVersion: 4, basisRefs: [] })
    expect(docs.staleness(id)).toEqual(fresh)
    expect(docs.read(id, { version: 4 }).basisRefs).toEqual(basisRefs)
  })

  it('reports unavailable upstream documents and rejects invalid basis versions before mutation', async () => {
    const docs = await setup()
    const ref = { documentId: newDocumentId(), version: 1 }
    const invalid = [{ ...ref, version: 0 }]
    const failure = { code: 'HUA_DOC_INVALID_BASIS' }
    expect(() => docs.create(project, { ...input, basisRefs: invalid })).toThrow(expect.objectContaining(failure))
    expect(docs.list(project)).toEqual([])
    const { id } = docs.create(project, { ...input, basisRefs: [ref] })
    expect(() => docs.save(id, '修改', { ...write, basisRefs: invalid })).toThrow(expect.objectContaining(failure))
    expect(docs.history(id)).toHaveLength(1)
    expect(docs.staleness(id)).toEqual({ stale: true, changes: [{ ...ref, currentVersion: null }] })
  })

  it('distinguishes missing documents from missing versions without appending a failed restore', async () => {
    const docs = await setup()
    const missing = newDocumentId()
    expect(() => docs.read(missing)).toThrow(DocumentError)
    for (const call of [
      () => docs.read(missing), () => docs.history(missing), () => docs.staleness(missing),
      () => docs.save(missing, '', write), () => docs.restoreVersion(missing, 1, write),
    ]) {
      expect(call).toThrow(expect.objectContaining({ code: 'HUA_DOC_NOT_FOUND' }))
    }
    const view = docs.create(project, input)
    const notFound = { code: 'HUA_DOC_VERSION_NOT_FOUND' }
    expect(() => docs.read(view.id, { version: 0 })).toThrow(expect.objectContaining(notFound))
    expect(() => docs.restoreVersion(view.id, 2, write)).toThrow(expect.objectContaining(notFound))
    expect(docs.list(project)).toEqual([view])
    expect(docs.history(view.id)).toHaveLength(1)
  })

  it('isolates persisted scope and basis from caller mutations', async () => {
    const docs = await setup()
    const scope = { ...project }
    const ref = { documentId: docs.create(project, input).id, version: 1 }
    const view = docs.create(scope, { ...input, kind: 'storyboard', basisRefs: [ref] })
    scope.id = newProjectId()
    ref.version = 9
    const saved = docs.save(view.id, '修改', write)
    Object.assign(saved.basisRefs[0]!, { version: 7 })
    Object.assign(view.scope, { id: newProjectId() })
    expect(docs.read(view.id).document.scope).toEqual(project)
    expect(docs.history(view.id).map(item => item.basisRefs[0]?.version)).toEqual([1, 1])
  })
}

/**
 * @param ctx - 提供文档服务和更新日志的测试环境。
 */
export function checkListenerFailure(ctx: Context): void {
  const docs = ctx.documents
  const notifications: number[] = []
  ctx.on('hua/documents/updated', version => {
    notifications.push(version.version)
    throw new Error('listener failed')
  })
  const created = docs.create(project, input)
  const { id } = created
  expect(docs.read(id)).toMatchObject({ document: created, version: 1, content: input.content })
  const saved = docs.save(id, '第二版', write)
  expect(saved).toMatchObject({ version: 2, content: '第二版' })
  expect(docs.read(id)).toMatchObject(saved)
  const restored = docs.restoreVersion(id, 1, { expectedVersion: 2, author: 'system' })
  expect(restored).toMatchObject({ version: 3, content: input.content })
  expect(docs.read(id)).toMatchObject(restored)
  expect(() => docs.save(id, '冲突', write)).toThrow(expect.objectContaining({ code: 'HUA_DOC_VERSION_CONFLICT', currentVersion: 3 }))
  expect(() => docs.restoreVersion(id, 1, write)).toThrow(expect.objectContaining({ code: 'HUA_DOC_VERSION_CONFLICT', currentVersion: 3 }))
  expect(docs.history(id).map(item => item.version)).toEqual([3, 2, 1])
  expect(notifications).toEqual([1, 2, 3])
  const warnings = ctx.logger.buffer.filter(message => message.name === 'hua-documents' && message.type === 'warn')
  expect(warnings).toHaveLength(3)
  expect(isListenerWarning(null)).toBe(false)
  warnings.forEach((message, index) => {
    if (!isListenerWarning(message.args[1])) throw new Error('listener warning must include version metadata')
    expect(message.args[1].documentId).toBe(id)
    expect(message.args[1].version).toBe(index + 1)
    expect(message.args[1].error).toBeInstanceOf(AggregateError)
  })
}
