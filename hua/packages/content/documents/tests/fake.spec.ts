import { Context } from '@deepseek-ai/cordis'
import { createFakeDocuments } from '@hua/documents'
import { newProjectId } from '@hua/ids'
import { describe, expect, it, onTestFinished } from 'vitest'
import { checkListenerFailure, documentsContract } from './contract.ts'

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
  const docs = createFakeDocuments({ emit: version => { events.push(version) } })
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
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('documents', createFakeDocuments({
    logger: ctx.logger('hua-documents'),
    emit: version => { ctx.emit('hua/documents/updated', version) },
  }))
  checkListenerFailure(ctx)
})
