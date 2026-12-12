import { describe, expect, test } from 'bun:test'
import { ChatMessagePartSchema, CreateChatMessageSchema, type ChatMessagePart, type ChatQualityReviewPart } from '@mina/contracts/modules/chat'
import { qualityRepairRequest } from './quality-review-repair'

export const reviewFixture: ChatQualityReviewPart = {
  type: 'quality_review', subject: 'storyboard', status: 'completed', reviewId: 'qr_test',
  inputFingerprint: 'a'.repeat(64), reviewedAt: '2026-09-29T00:00:00.000Z', scope: 'selection', summary: 'A possible omission.',
  targets: [{ id: 'sh_0002', label: '2', fingerprint: 'b'.repeat(64) }, { id: 'sh_0003', label: '3', fingerprint: 'c'.repeat(64) }],
  findings: [{ id: 'finding_1', targetIds: ['sh_0002'], severity: 'suggestion', confidence: 'medium', title: 'Missing line',
    description: 'Confirm whether this omission is intentional.', evidence: [{ sourceId: 'script', quote: 'See you tomorrow.' }], suggestion: 'Restore the line if needed.' },
  { id: 'finding_2', targetIds: ['sh_0003'], severity: 'warning', confidence: 'low', title: 'Pacing',
    description: 'May need a pause.', evidence: [{ sourceId: 'script', quote: 'Waits.' }], suggestion: 'Consider a longer pause.' }],
}
const document: ChatMessagePart = { type: 'document', protocol: 'storyboard', text: 'storyboard',
  landing: { kind: 'committed', documentId: 'document_1', fromVersion: 1, toVersion: 2 } }
const args = { report: reviewFixture, messageId: 'assistant_1', parts: [document], selectedIds: ['finding_1'], text: 'Fix selected findings.' }

describe('quality review repair request', () => {
  test('only selected findings are scoped, with a durable report reference and idempotency key', () => {
    const request = qualityRepairRequest({ ...args, episodeId: 'episode_1' })!
    expect(CreateChatMessageSchema.safeParse(request).success).toBe(true)
    expect(request.chainKey).toBe('writing.storyboard')
    expect(request.documentTarget).toEqual({ docType: 'storyboard', episodeId: 'episode_1', baseVersion: 2 })
    expect(request.runIntent).toEqual({ mode: 'revise', targetIds: ['sh_0002'], qualityReview: { messageId: 'assistant_1', reviewId: 'qr_test', findingIds: ['finding_1'] } })
    expect(JSON.stringify(request.parts)).not.toContain('Pacing')
    expect(qualityRepairRequest(args)?.clientMessageId).toBe(request.clientMessageId)
  })
  test('empty, forged selections and unavailable/unsaved results cannot launch a revision', () => {
    expect(qualityRepairRequest({ ...args, selectedIds: [] })).toBeUndefined()
    expect(qualityRepairRequest({ ...args, selectedIds: ['fake'] })).toBeUndefined()
    expect(qualityRepairRequest({ ...args, parts: [] })).toBeUndefined()
    expect(qualityRepairRequest({ ...args, report: { ...reviewFixture, status: 'unavailable' } })).toBeUndefined()
    expect(ChatMessagePartSchema.safeParse(reviewFixture).success).toBe(true)
  })
  test('video repair follows the existing text revision chain, never rendering', () => {
    const request = qualityRepairRequest({ ...args, report: { ...reviewFixture, subject: 'video_prompts' } })
    expect(request?.chainKey).toBe('production.storyboard_to_video')
    expect(request?.runIntent?.mode).toBe('revise')
  })
  test('partial reports allow explicitly selected verified findings but reject unknown findings', () => {
    const report: ChatQualityReviewPart = { ...reviewFixture, status: 'partial', findings: [reviewFixture.findings[0]!],
      reason: 'invalid_response', diagnostics: { attempts: 2, issues: [{ attempt: 1, code: 'unknown_target', path: 'findings[1].targetIds[0]' }], normalizedFields: [] } }
    expect(ChatMessagePartSchema.safeParse(report).success).toBe(true)
    const intent = qualityRepairRequest({ ...args, report })?.runIntent
    expect(intent?.mode === 'revise' ? intent.targetIds : undefined).toEqual(['sh_0002'])
    expect(qualityRepairRequest({ ...args, report, selectedIds: ['finding_2'] })).toBeUndefined()
  })
  test('asset repairs use curation without a storyboard target', () => {
    const request = qualityRepairRequest({ ...args, parts: [], report: { ...reviewFixture, subject: 'assets' } })
    expect(request?.chainKey).toBe('assets.curation')
    expect(request?.documentTarget).toBeUndefined()
  })
  test('node proposals require the same unapplied form snapshot', () => {
    const formTarget = { baseHash: 'nfs_old', kind: 'video_generation' as const, mediaSlots: [], model: 'dev-video', params: {}, prompt: 'Old prompt', provider: 'dev', workflowId: 'workflow_1' }
    const parts: ChatMessagePart[] = [{ type: 'node_form_proposal', baseHash: 'nfs_old', summary: 'Proposed change', changes: [
      { id: 'prompt', field: 'prompt', before: 'Old prompt', after: 'New prompt', reason: 'Change' },
    ] }]
    const input = { ...args, parts, report: { ...reviewFixture, subject: 'node_form' as const }, formTarget }
    expect(qualityRepairRequest(input)?.formTarget).toBe(formTarget)
    expect(qualityRepairRequest({ ...input, formTarget: { ...formTarget, baseHash: 'nfs_changed' } })).toBeUndefined()
  })
})
