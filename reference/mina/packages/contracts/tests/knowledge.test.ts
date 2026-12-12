import { describe, expect, test } from 'bun:test'
import { KnowledgeConditionSchema, KnowledgeProjectionSchema, KnowledgeReviewSchema, KnowledgeRuntimeSettingsSchema, KnowledgeGraphQuerySchema, KnowledgeSourceSpanSchema, CreateKnowledgeEntitySchema } from '../src/modules/knowledge'

describe('knowledge contracts', () => {
  test('accepts the scoped same-person synchronous speech condition', () => {
    expect(KnowledgeConditionSchema.safeParse({ all: [
      { field: 'stage', op: 'eq', value: 'video_prompt' },
      { field: 'speech.mode', op: 'eq', value: 'synchronous' },
      { field: 'binding.sameActor', op: 'eq', value: true },
      { field: 'binding.timeOverlaps', op: 'eq', value: true },
    ] }).success).toBe(true)
  })
  test.each([
    { field: '__proto__.admin', op: 'eq', value: true },
    { field: 'stage', op: 'eq', value: 'audio' },
    { field: 'shot.durationSeconds', op: 'gte', value: '8' },
    { field: 'speech.mode', op: 'containsAny', value: ['synchronous'] },
    { field: 'binding.sameActor', op: 'eq', value: 'true' },
    { field: 'stage', op: 'exists', value: 'yes' },
    { field: 'stage', op: 'eval', value: 'true' },
    { field: 'stage', op: 'eq', value: 'video_prompt', script: 'console.log(1)' },
  ])('rejects invalid field/operator/value %#', value => {
    expect(KnowledgeConditionSchema.safeParse(value).success).toBe(false)
  })
  test('bounds depth and leaf count before evaluation', () => {
    const leaf = { field: 'stage', op: 'eq', value: 'video_prompt' }
    expect(KnowledgeConditionSchema.safeParse({ not: { not: { not: leaf } } }).success).toBe(true)
    expect(KnowledgeConditionSchema.safeParse({ not: { not: { not: { not: leaf } } } }).success).toBe(false)
    expect(KnowledgeConditionSchema.safeParse({ all: [{ any: Array(11).fill(leaf) }, { any: Array(10).fill(leaf) }] }).success).toBe(false)
  })
  test('cannot declare sound projections as still images', () => {
    expect(KnowledgeProjectionSchema.safeParse({ stage: 'image_prompt', slot: 'sound', text: 'speak slowly' }).success).toBe(false)
  })
  test('review targets one exact version and requires a reason', () => {
    expect(KnowledgeReviewSchema.safeParse({ target: { kind: 'entity', versionId: 'v1' }, decision: 'approve', reason: 'checked against source' }).success).toBe(true)
    expect(KnowledgeReviewSchema.safeParse({ target: { kind: 'entity', versionId: 'v1', relationVersionId: 'v2' }, decision: 'approve', reason: 'checked' }).success).toBe(false)
  })
  test('defaults to no runtime rollout and bounds graph requests', () => {
    expect(KnowledgeRuntimeSettingsSchema.parse({})).toEqual({ enabled: false, enabledStages: [], rollout: { adminOnly: true, percentage: 0 } })
    expect(KnowledgeGraphQuerySchema.safeParse({ rootIds: ['a'], viewKind: 'release' }).success).toBe(false)
    expect(KnowledgeGraphQuerySchema.safeParse({ rootIds: ['a'], maxNodes: 201 }).success).toBe(false)
  })
  test('code point offsets differ from UTF-16 offsets', () => {
    const span = { id: 's', documentVersionId: 'd', ordinal: 0, headingPath: [], charStart: 0, charEnd: 2, pageStart: null, pageEnd: null, quote: '🙂中', quoteHash: 'a'.repeat(64) }
    expect(KnowledgeSourceSpanSchema.safeParse(span).success).toBe(true)
    expect(KnowledgeSourceSpanSchema.safeParse({ ...span, charEnd: 3 }).success).toBe(false)
  })
  test('extraction confidence cannot stand in for media validation evidence', () => {
    expect(CreateKnowledgeEntitySchema.safeParse({ primaryBaseId: 'b', kind: 'method', content: {
      title: 'method', content: {}, applicability: { stages: ['video_prompt'] }, provenanceKind: 'inferred', extractorConfidence: 1,
      validation: { level: 'video_observed' }, projections: [{ stage: 'video_prompt', slot: 'performance', text: 'look away' }],
    } }).success).toBe(false)
  })
})
