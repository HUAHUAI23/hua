import { expect, test } from 'bun:test'
import { KnowledgeEntityContentSchema } from '@mina/contracts/modules/knowledge'
import { checkExtractionResponse } from './extraction-candidates'

const scope = { spans: [{ id: 'owned', quote: '保持微笑🙂。例外：最后 0.4 秒可以说话。' }, { id: 'neighbor', quote: '相邻段落提供上下文。' }], ownedSpanIds: ['owned'] }
const evidence = [{ spanId: 'owned', quote: '保持微笑🙂。' }]
const entity = (key: string, title = 'Smile') => ({ kind: 'entity', key, entityKind: 'rule', content: KnowledgeEntityContentSchema.parse({ title, content: { principle: 'Keep the smile closed; speech is allowed only in the final interval.' }, applicability: { stages: ['video_prompt'] }, provenanceKind: 'documented', projections: [{ stage: 'video_prompt', slot: 'performance', text: 'Keep the smile closed before the final 0.4 seconds.' }] }), evidence })
const relation = (key: string, fromKey: string, toKey: string, relationType = 'requires') => ({ kind: 'relation', key, fromKey, toKey, relationType, origin: 'documented', rationale: 'The source states this relationship.', evidence })

test('catalog references resolve only exact selected keys and cannot be shadowed by model candidates', () => {
  const catalog = [{ key: 'catalog:fixed', temporaryKey: 'reference_fixed:entity', entityKind: 'concept' as const }]
  const result = checkExtractionResponse({ entities: [entity('a'), entity('catalog:fixed'), entity('catalog:invented')], relations: [relation('r', 'a', 'catalog:fixed', 'classified_as'), relation('missing', 'a', 'catalog:invented', 'classified_as'), relation('wrong-kind', 'catalog:fixed', 'a', 'requires')] }, 'window', scope, catalog, true)
  expect(result.candidates[3]!.proposal).toMatchObject({ fromKey: 'window:entity:0', toKey: 'reference_fixed:entity' })
  expect(result.candidates[3]!.issues).toEqual([])
  expect(result.candidates[1]!.issues.map(issue => issue.code)).toContain('DUPLICATE_TEMPORARY_KEY')
  expect(result.candidates[2]!.issues.map(issue => issue.code)).toContain('DUPLICATE_TEMPORARY_KEY')
  expect(result.candidates[4]!.issues.map(issue => issue.code)).toContain('MISSING_ENDPOINT')
  expect(result.candidates[5]!.issues.map(issue => issue.code)).toContain('INVALID_ENDPOINT_KIND')
  expect(result.candidates[3]!.raw).toMatchObject({ toKey: 'catalog:fixed' })
})

test('extraction checks literal Unicode quotations and never trusts model-supplied source links', () => {
  const valid = entity('a'); valid.content.sources = [{ spanId: 'invented-source', role: 'support' }]
  const result = checkExtractionResponse({ entities: [valid, { ...entity('b'), evidence: [{ spanId: 'owned', quote: '禁止说话直到最后一秒。' }] }, { ...entity('c'), evidence: [{ spanId: 'owned', quote: '\ude42' }] }], relations: [] }, 'window0', scope)
  expect(result.candidates[0]?.issues).toEqual([])
  const proposal = result.candidates[0]!.proposal!
  expect(proposal.kind === 'entity' && proposal.content.sources).toEqual([{ spanId: 'owned', role: 'support' }])
  for (const candidate of result.candidates.slice(1)) { expect(candidate.issues.map(issue => issue.code)).toContain('INVALID_QUOTE'); expect(candidate.sourceSpanIds).toEqual([]) }
  expect(result.candidates[1]?.raw).toEqual({ ...entity('b'), evidence: [{ spanId: 'owned', quote: '禁止说话直到最后一秒。' }] })
})
test('same-title candidates use distinct IDs and references stay scoped to the extraction window', () => {
  const input = { entities: [entity('a'), entity('b')], relations: [relation('r', 'a', 'b')] }
  const first = checkExtractionResponse(input, 'window0', scope), second = checkExtractionResponse(input, 'window1', scope)
  expect(new Set([...first.candidates, ...second.candidates].map(candidate => candidate.temporaryKey)).size).toBe(6)
  expect(first.candidates[2]?.proposal).toMatchObject({ fromKey: 'window0:entity:0', toKey: 'window0:entity:1' })
  expect(second.candidates[2]?.proposal).toMatchObject({ fromKey: 'window1:entity:0', toKey: 'window1:entity:1' })
  expect(first.candidates[0]?.duplicateCandidateKeys).toEqual(['window0:entity:1'])
  expect(first.candidates).toHaveLength(3)
})
test('ambiguous temporary IDs, missing endpoints and context-only evidence remain blocked for review', () => {
  const result = checkExtractionResponse({ entities: [entity('same'), entity('same'), { ...entity('context'), evidence: [{ spanId: 'neighbor', quote: '相邻段落' }] }], relations: [relation('edge', 'same', 'context'), relation('missing', 'missing', 'context')] }, 'window', scope)
  expect(result.candidates[0]?.issues.map(issue => issue.code)).toContain('DUPLICATE_TEMPORARY_KEY')
  expect(result.candidates[1]?.issues.map(issue => issue.code)).toContain('DUPLICATE_TEMPORARY_KEY')
  expect(result.candidates[2]?.issues.map(issue => issue.code)).toContain('CONTEXT_ONLY')
  expect(result.candidates[3]?.issues.map(issue => issue.code)).toContain('MISSING_ENDPOINT')
  expect(result.candidates[4]?.issues.map(issue => issue.code)).toContain('MISSING_ENDPOINT')
})
test('invalid shapes, invented empirical claims and illegal relation kinds cannot become ready candidates', () => {
  const claimed = entity('claimed'); claimed.content.validation = { level: 'video_observed', artifactRefs: ['invented-artifact'], modelId: 'unverified-model', observedAt: '2026-09-28T00:00:00.000Z', taskDescription: 'The model claims it watched a video', notes: '' }
  const result = checkExtractionResponse({ entities: [claimed, { ...entity('concept'), entityKind: 'concept' }, { kind: 'entity', key: 'malformed', content: { applicability: { when: { field: '__proto__.secret', op: 'eq', value: true } } } }], relations: [relation('self', 'claimed', 'claimed'), relation('invalid', 'concept', 'claimed'), { ...relation('curator', 'claimed', 'concept', 'classified_as'), origin: 'curator_assertion' }] }, 'window', scope)
  expect(result.candidates[0]?.issues.map(issue => issue.code)).toContain('UNVERIFIED_CLAIM')
  expect(result.candidates[2]?.proposal).toBeNull(); expect(result.candidates[2]?.issues[0]?.code).toBe('INVALID_SHAPE')
  expect(result.candidates[3]?.issues.map(issue => issue.code)).toContain('SELF_RELATION')
  expect(result.candidates[4]?.issues.map(issue => issue.code)).toContain('INVALID_ENDPOINT_KIND')
  expect(result.candidates[5]?.issues.map(issue => issue.code)).toContain('INVALID_ORIGIN')
})
test('duplicate conflict suggestions preserve parallel conditions and incomplete-manual notes', () => {
  const direct = relation('one', 'a', 'b', 'conflicts_with'), reverse = relation('two', 'b', 'a', 'conflicts_with')
  const conditional = { ...relation('three', 'a', 'b', 'conflicts_with'), condition: { field: 'speech.mode', op: 'eq', value: 'synchronous' } }
  const result = checkExtractionResponse({ entities: [entity('a'), entity('b', 'Other rule')], relations: [direct, reverse, conditional], missingSections: ['Chapter 2 is absent'], observations: [{ kind: 'model_experience', text: 'The source describes a single model example.', spanIds: ['owned'] }] }, 'window', scope)
  expect(result.candidates[2]?.duplicateCandidateKeys).toEqual(['window:relation:1'])
  expect(result.candidates[3]?.duplicateCandidateKeys).toEqual(['window:relation:0'])
  expect(result.candidates[4]?.duplicateCandidateKeys).toEqual([])
  expect(result.missingSections).toEqual(['Chapter 2 is absent']); expect(result.observations).toHaveLength(1)
})
