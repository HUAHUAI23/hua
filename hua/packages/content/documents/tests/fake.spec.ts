import { Context } from '@deepseek-ai/cordis'
import { createFakeDocuments } from '@hua/documents'
import { newProjectId } from '@hua/ids'
import { describe, expect, it, onTestFinished } from 'vitest'
import { documentsContract } from './contract.ts'

const eventProject = { kind: 'project', id: newProjectId() } as const
const eventInput = { kind: 'script', title: '序幕', content: '开场', author: 'person' } as const
const eventWrite = { expectedVersion: 1, author: 'agent' } as const

describe('ctx.documents with an in-memory service', () => {
  documentsContract(() => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('documents', createFakeDocuments())
    return ctx.documents
  })
})

it('emits an immutable update for every committed version', () => {
  const events: unknown[] = []
  const docs = createFakeDocuments({ emit: version => events.push(version) })
  const view = docs.create(eventProject, eventInput)
  const saved = docs.save(view.id, '第二版', eventWrite)
  docs.restoreVersion(view.id, 1, { expectedVersion: 2, author: 'system' })
  expect(events).toHaveLength(3)
  expect(events.map(event => (event as { version: number }).version)).toEqual([1, 2, 3])
  expect(events[0]).toMatchObject({ documentId: view.id, content: eventInput.content })
  expect(events[1]).toMatchObject({ id: saved.id, content: '第二版' })
  expect(events[0]).not.toBe(events[1])
})


it('returns committed results when a fake update listener throws', () => {
  const docs = createFakeDocuments({ emit: () => { throw new Error('listener failed') } })
  const view = docs.create(eventProject, eventInput)
  expect(docs.read(view.id)).toMatchObject({ version: 1, content: '开场' })
  const saved = docs.save(view.id, '第二版', eventWrite)
  expect(docs.read(view.id)).toMatchObject(saved)
  expect(docs.restoreVersion(view.id, 1, { expectedVersion: 2, author: 'system' }))
    .toMatchObject({ version: 3, content: '开场' })
  expect(docs.history(view.id).map(item => item.version)).toEqual([3, 2, 1])
  expect(() => docs.save(view.id, '冲突', eventWrite))
    .toThrow(expect.objectContaining({ code: 'HUA_DOC_VERSION_CONFLICT', currentVersion: 3 }))
})
