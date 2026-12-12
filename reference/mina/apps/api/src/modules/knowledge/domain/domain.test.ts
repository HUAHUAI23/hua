import { describe, expect, test } from 'bun:test'
import type { KnowledgeCondition } from '@mina/contracts/modules/knowledge'
import { evaluateApplicability, evaluateCondition, pairBindingFacts } from './applicability'
import { canonicalJson, contentFingerprint, textHash } from './content-fingerprint'
import { relationIdentity, validateGraph, type GraphEntity, type GraphRelation } from './graph-rules'
import { validateSourceSpan } from './source-spans'

const entities: GraphEntity[] = ['A', 'B', 'C', 'D'].map(id => ({ id, versionId: `${id}1`, kind: 'method' }))
const edge = (from: string, to: string, change: Partial<GraphRelation> = {}): GraphRelation => ({ id: `${from}-${to}`, type: 'requires', fromEntityId: from, toEntityId: to, fromVersionId: `${from}1`, toVersionId: `${to}1`, condition: null, origin: 'curator_assertion', rationale: 'Reviewed dependency', evidenceSpanIds: [], ...change })

describe('three-valued applicability', () => {
  test('unknown under not remains unknown; never coerces fact values', () => {
    const condition: KnowledgeCondition = { not: { field: 'speech.mode', op: 'eq', value: 'synchronous' } }
    expect(evaluateCondition(condition, {})).toBe('unknown')
    expect(evaluateCondition(condition, { 'speech.mode': 'voiceover' })).toBe(true)
    expect(evaluateCondition({ field: 'binding.sameActor', op: 'eq', value: false }, { 'binding.sameActor': 'false' })).toBe('unknown')
  })
  test('all/any preserve unknown without overriding known false/true', () => {
    const unknown: KnowledgeCondition = { field: 'model.id', op: 'eq', value: 'seedance' }
    const known: KnowledgeCondition = { field: 'stage', op: 'eq', value: 'video_prompt' }
    expect(evaluateCondition({ all: [unknown, known] }, { stage: 'image_prompt' })).toBe(false)
    expect(evaluateCondition({ any: [unknown, known] }, { stage: 'video_prompt' })).toBe(true)
    expect(evaluateCondition({ all: [unknown, known] }, { stage: 'video_prompt' })).toBe('unknown')
  })
  test('unknown model and unknown exclusions fail eligibility', () => {
    const applicability = { version: 1 as const, stages: ['video_prompt' as const], modelIds: ['seedance'], when: null, unless: null }
    expect(evaluateApplicability(applicability, { stage: 'video_prompt' })).toBe('unknown')
    expect(evaluateApplicability(applicability, { stage: 'video_prompt', 'model.id': 'other' })).toBe(false)
    expect(evaluateApplicability({ ...applicability, modelIds: [], unless: { field: 'speech.mode', op: 'eq', value: 'synchronous' } }, { stage: 'video_prompt' })).toBe('unknown')
  })
  test('closed lips conflict only for same actor, overlapping interval and synchronous speech', () => {
    const condition: KnowledgeCondition = { all: [
      { field: 'binding.sameActor', op: 'eq', value: true }, { field: 'binding.timeOverlaps', op: 'eq', value: true }, { field: 'speech.mode', op: 'eq', value: 'synchronous' },
    ] }
    const first = { actorIds: ['A'], interval: { start: 0, end: 3 } }
    const overlap = pairBindingFacts(first, { actorIds: ['A'], interval: { start: 2, end: 8 } })
    expect(evaluateCondition(condition, { ...overlap, 'speech.mode': 'synchronous' })).toBe(true)
    expect(evaluateCondition(condition, { ...overlap, 'speech.mode': 'inner_monologue' })).toBe(false)
    expect(evaluateCondition(condition, { ...pairBindingFacts(first, { actorIds: ['A'], interval: { start: 3, end: 8 } }), 'speech.mode': 'synchronous' })).toBe(false)
    expect(evaluateCondition(condition, { ...pairBindingFacts(first, { actorIds: ['B'], interval: { start: 0, end: 8 } }), 'speech.mode': 'synchronous' })).toBe(false)
  })
})
describe('whole graph semantics', () => {
  test('finds complete cycle beyond displayed neighbors', () => {
    const issues = validateGraph(entities, [edge('A', 'B'), edge('B', 'C'), edge('C', 'D'), edge('D', 'A')])
    expect(issues).toEqual([{ code: 'cycle', relationId: 'D-A', path: ['A', 'B', 'C', 'D', 'A'] }])
  })
  test('parallel edges retain their type and normalized conditions', () => {
    const condition: KnowledgeCondition = { all: [{ field: 'stage', op: 'eq', value: 'video_prompt' }, { field: 'binding.sameActor', op: 'eq', value: true }] }
    const conflict = edge('A', 'B', { type: 'conflicts_with', condition })
    expect(relationIdentity(conflict)).toBe(relationIdentity({ ...conflict, fromEntityId: 'B', toEntityId: 'A', condition: { all: [...condition.all].reverse() } }))
    expect(validateGraph(entities, [edge('A', 'B'), edge('A', 'B', { type: 'recommends' }), conflict, { ...conflict, condition: null }])).toEqual([])
    expect(validateGraph(entities, [conflict, { ...conflict, id: 'duplicate' }])).toContainEqual({ code: 'duplicate', relationId: 'duplicate' })
  })
  test('rejects stale endpoints, bad kinds and unsupported hard assertions', () => {
    expect(validateGraph(entities, [edge('A', 'B', { fromVersionId: 'A0', origin: 'inferred', rationale: 'similar text' })])).toEqual([
      { code: 'endpoint_stale', relationId: 'A-B' }, { code: 'evidence_missing', relationId: 'A-B' },
    ])
    expect(validateGraph(entities, [edge('A', 'B', { type: 'is_a' })])).toEqual([{ code: 'endpoint_kind', relationId: 'A-B' }])
  })
})
test('canonical fingerprints and Unicode evidence preserve exact content', () => {
  expect(contentFingerprint({ a: 1, b: [2, 3] })).toBe(contentFingerprint({ b: [2, 3], a: 1 }))
  expect(() => canonicalJson({ a: undefined })).toThrow()
  const span = { id: 's', documentVersionId: 'd', ordinal: 0, headingPath: [], charStart: 1, charEnd: 3, pageStart: null, pageEnd: null, quote: '🙂中', quoteHash: textHash('🙂中') }
  expect(validateSourceSpan('a🙂中文', span)).toBe(true)
  expect(validateSourceSpan('a🙂中文', { ...span, quoteHash: textHash('forged') })).toBe(false)
})
