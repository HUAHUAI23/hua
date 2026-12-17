import { Context } from '@deepseek-ai/cordis'
import { createFakeDocuments } from '@hua/documents'
import { describe, onTestFinished } from 'vitest'
import { documentsContract } from './contract.ts'

describe('ctx.documents with an in-memory service', () => {
  documentsContract(() => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('documents', createFakeDocuments())
    return ctx.documents
  })
})
