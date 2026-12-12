import { expect, test } from 'bun:test'
import { DEFAULT_KNOWLEDGE_POLICY, KnowledgeTaskFactsSchema, type KnowledgeCondition, type KnowledgeTaskFacts } from '@mina/contracts/modules/knowledge'
import { deterministicNeedPlan, rankKnowledgeCandidates, retrieveKnowledge, type RetrievalCatalog, type RetrievalEntry } from './retrieval'
import { knowledgeSearchTokens } from './search-text'
import type { GraphRelation } from './graph-rules'
import { knowledgePlanningRequest, knowledgeRerankingRequest } from './model-retrieval'

export const fixtureFacts = (stage: KnowledgeTaskFacts['stage'], changes: Partial<KnowledgeTaskFacts> = {}): KnowledgeTaskFacts => KnowledgeTaskFactsSchema.parse({ targetKey: 'target:fixture', stage, chainKey: 'fixture', instruction: 'restrained gaze', sourceText: 'Preserve source dialogue and identity.', modelId: { value: null, source: 'runtime_model_config' }, styleKeys: { value: null, source: 'persisted_source' }, sceneConcepts: { value: null, source: 'persisted_source' }, actorIds: { value: ['actor-a'], source: 'persisted_source' }, durationSeconds: { value: 8, source: 'persisted_source' }, shotMode: { value: 'single', source: 'persisted_source' }, dialogue: { value: 'Hello.', source: 'persisted_source' }, speechMode: { value: null, source: 'persisted_source' }, referenceAvailable: { value: true, source: 'persisted_source' }, allowedFields: { value: null, source: 'persisted_source' }, assetBindings: [], beats: [], ...changes })
const entry = (id: string, stage: KnowledgeTaskFacts['stage'], changes: Partial<RetrievalEntry> = {}): RetrievalEntry => ({ id, versionId: `version-${id}`, baseId: 'base', kind: 'method', title: id, aliases: [], summary: '', applicability: { version: 1, stages: [stage], modelIds: [], when: null, unless: null }, strength: 'guidance', projections: [{ id: `projection-${id}`, stage, slot: 'performance', text: `restrained gaze ${id}`, when: null, tokens: knowledgeSearchTokens(`restrained gaze ${id}`) }], ...changes })
const edge = (from: string, to: string, type: GraphRelation['type'] = 'requires', condition: KnowledgeCondition | null = null): GraphRelation => ({ id: `${from}:${to}:${type}`, type, fromEntityId: from, toEntityId: to, fromVersionId: `version-${from}`, toVersionId: `version-${to}`, condition, origin: 'curator_assertion', rationale: 'Fixture review.', evidenceSpanIds: [] })
type Case = { name: string; entries(stage: KnowledgeTaskFacts['stage']): RetrievalEntry[]; relations?: GraphRelation[]; facts?: Partial<KnowledgeTaskFacts>; budget?: number; include?: string[]; exclude?: string[]; reason?: string }
const cases: Case[] = [
  { name: 'applicable generic guidance', entries: s => [entry('a', s)], include: ['a'] },
  { name: 'other-stage projection excluded', entries: s => [entry('a', s === 'image_prompt' ? 'video_prompt' : 'image_prompt')], exclude: ['a'] },
  { name: 'unknown model excludes model-only guidance', entries: s => [entry('a', s, { applicability: { version: 1, stages: [s], modelIds: ['model-a'], when: null, unless: null } })], exclude: ['a'] },
  { name: 'wrong model excluded', entries: s => [entry('a', s, { applicability: { version: 1, stages: [s], modelIds: ['model-a'], when: null, unless: null } })], facts: { modelId: { value: 'model-b', source: 'runtime_model_config' } }, exclude: ['a'] },
  { name: 'actual model configuration matches', entries: s => [entry('a', s, { applicability: { version: 1, stages: [s], modelIds: ['model-a'], when: null, unless: null } })], facts: { modelId: { value: 'model-a', source: 'runtime_model_config' } }, include: ['a'] },
  { name: 'three-level required closure', entries: s => ['a', 'b', 'c'].map(id => entry(id, s)), relations: [edge('a', 'b'), edge('b', 'c')], include: ['a', 'b', 'c'] },
  { name: 'missing required endpoint excludes seed', entries: s => [entry('a', s)], relations: [edge('a', 'missing')], exclude: ['a'], reason: 'dependency_inapplicable' },
  { name: 'unknown dependency condition cannot be ignored', entries: s => [entry('a', s), entry('b', s)], relations: [edge('a', 'b', 'requires', { field: 'speech.mode', op: 'eq', value: 'synchronous' })], exclude: ['a'], reason: 'dependency_condition_unknown' },
  { name: 'false dependency condition is inactive', entries: s => [entry('a', s)], relations: [edge('a', 'missing', 'requires', { field: 'shot.durationSeconds', op: 'gte', value: 30 })], include: ['a'] },
  { name: 'dependency cycle is rejected defensively', entries: s => [entry('a', s), entry('b', s)], relations: [edge('a', 'b'), edge('b', 'a')], exclude: ['a', 'b'], reason: 'dependency_cycle' },
  { name: 'conflicting equally applicable seeds both excluded', entries: s => [entry('a', s), entry('b', s)], relations: [edge('a', 'b', 'conflicts_with')], exclude: ['a', 'b'], reason: 'unresolved_conflict' },
  { name: 'internal dependency conflict rejects bundle', entries: s => [entry('a', s), entry('b', s)], relations: [edge('a', 'b'), edge('a', 'b', 'conflicts_with')], exclude: ['a'], reason: 'internal_dependency_conflict' },
  { name: 'inactive conflict retains applicable methods', entries: s => [entry('a', s), entry('b', s)], relations: [edge('a', 'b', 'conflicts_with', { field: 'shot.durationSeconds', op: 'gte', value: 30 })], include: ['a', 'b'] },
  { name: 'unknown negated applicability stays unknown', entries: s => [entry('a', s, { applicability: { version: 1, stages: [s], modelIds: [], when: { not: { field: 'speech.mode', op: 'eq', value: 'synchronous' } }, unless: null } })], exclude: ['a'] },
  { name: 'known prohibited condition excludes entry', entries: s => [entry('a', s, { applicability: { version: 1, stages: [s], modelIds: [], when: null, unless: { field: 'speech.hasDialogue', op: 'eq', value: true } } })], exclude: ['a'] },
  { name: 'zero available budget preserves facts without knowledge', entries: s => [entry('a', s)], budget: 0, exclude: ['a'], reason: 'dependency_bundle_over_budget' },
  { name: 'whole dependency bundle must fit budget', entries: s => [entry('a', s), entry('b', s, { projections: [{ id: 'projection-b', stage: s, slot: 'performance', text: 'Long required instruction. '.repeat(300), when: null, tokens: [] }] })], relations: [edge('a', 'b')], budget: 1000, exclude: ['a', 'b'], reason: 'dependency_bundle_over_budget' },
  { name: 'unknown projection condition excludes projection', entries: s => [entry('a', s, { projections: [{ id: 'projection-a', stage: s, slot: 'performance', text: 'restrained gaze', tokens: ['gaze'], when: { field: 'speech.mode', op: 'eq', value: 'synchronous' } }] })], exclude: ['a'] },
  { name: 'concepts route without injecting definitions', entries: s => [entry('a', s, { kind: 'concept', title: 'restrained gaze' }), entry('b', s)], include: ['b'], exclude: ['a'] },
  { name: 'reference-dependent guidance requires known reference', entries: s => [entry('a', s, { applicability: { version: 1, stages: [s], modelIds: [], when: { field: 'assets.referenceAvailable', op: 'eq', value: true }, unless: null } })], facts: { referenceAvailable: { value: false, source: 'persisted_source' } }, exclude: ['a'] },
]
for (const stage of ['storyboard', 'image_prompt', 'video_prompt'] as const) for (const scenario of cases) test(`retrieval benchmark ${stage}: ${scenario.name}`, () => {
  const facts = fixtureFacts(stage, scenario.facts), original = JSON.stringify(facts), catalog: RetrievalCatalog = { bases: [{ id: 'base', key: 'performance', name: 'Performance', routingSummary: 'restrained gaze', stages: [stage] }], entries: scenario.entries(stage), relations: scenario.relations ?? [] }
  const plan = deterministicNeedPlan(facts, catalog, DEFAULT_KNOWLEDGE_POLICY), result = retrieveKnowledge({ facts, plan, policy: DEFAULT_KNOWLEDGE_POLICY, catalog, availableTokens: scenario.budget ?? 10000 })
  for (const id of scenario.include ?? []) expect(result.selectedVersionIds).toContain(`version-${id}`)
  for (const id of scenario.exclude ?? []) expect(result.selectedVersionIds).not.toContain(`version-${id}`)
  if (scenario.reason) expect(result.decisions.some(decision => decision.reasonCode === scenario.reason)).toBe(true)
  expect(result.tokenCount).toBeLessThanOrEqual(Math.min(scenario.budget ?? 10000, DEFAULT_KNOWLEDGE_POLICY.budgets[stage]))
  expect(JSON.stringify(facts)).toBe(original)
  expect(retrieveKnowledge({ facts, plan, policy: DEFAULT_KNOWLEDGE_POLICY, catalog, availableTokens: scenario.budget ?? 10000 }).hash).toBe(result.hash)
  const reranked = retrieveKnowledge({ facts, plan, policy: DEFAULT_KNOWLEDGE_POLICY, catalog, availableTokens: scenario.budget ?? 10000, rerankRanks: new Map([...catalog.entries].reverse().map((entry, index) => [entry.versionId, index + 1])) })
  for (const id of scenario.include ?? []) expect(reranked.selectedVersionIds).toContain(`version-${id}`)
  for (const id of scenario.exclude ?? []) expect(reranked.selectedVersionIds).not.toContain(`version-${id}`)
})

test('model planning accepts only supplied routes and concepts without changing source facts or unknowns', () => {
  const facts = fixtureFacts('video_prompt'), original = JSON.stringify(facts)
  const catalog: RetrievalCatalog = { bases: [{ id: 'base', key: 'performance', name: 'Performance', routingSummary: 'gaze', stages: ['video_prompt'] }, { id: 'other', key: 'image-only', name: 'Image only', routingSummary: '', stages: ['image_prompt'] }], entries: [entry('concept', 'video_prompt', { kind: 'concept' })], relations: [] }
  const baseline = deterministicNeedPlan(facts, catalog, DEFAULT_KNOWLEDGE_POLICY), request = knowledgePlanningRequest(facts, catalog, baseline, 1, 24000)!
  const response = { baseKeys: ['performance'], needs: [{ conceptKey: 'concept', priority: 'primary' }], summary: 'Performance is useful for this scene.' }
  expect(request.parse(JSON.stringify(response))).toMatchObject({ ...response, targetKey: facts.targetKey, stage: facts.stage, unknownFacts: baseline.unknownFacts })
  for (const invalid of [{ ...response, baseKeys: ['image-only'] }, { ...response, baseKeys: ['performance', 'performance'] }, { ...response, needs: [{ conceptKey: 'invented', priority: 'primary' }] }, { ...response, facts: { dialogue: 'invented' } }]) expect(() => request.parse(JSON.stringify(invalid))).toThrow()
  expect(JSON.stringify(facts)).toBe(original)
  expect(knowledgePlanningRequest(facts, catalog, baseline, 1, 100)).toBeNull()
})

test('validated model reranking changes which complete entry fits the budget and rejects invented or duplicate IDs', () => {
  const facts = fixtureFacts('video_prompt'), catalog: RetrievalCatalog = { bases: [{ id: 'base', key: 'performance', name: 'Performance', routingSummary: 'gaze', stages: ['video_prompt'] }], entries: [entry('a', 'video_prompt'), entry('b', 'video_prompt'), entry('wrong-stage', 'image_prompt')], relations: [] }
  const plan = deterministicNeedPlan(facts, catalog, DEFAULT_KNOWLEDGE_POLICY), input = { facts, catalog, plan, policy: DEFAULT_KNOWLEDGE_POLICY, availableTokens: 10000 }
  const request = knowledgeRerankingRequest(input, 24000)!
  expect(JSON.parse(request.prompt).candidates.map((item: { versionId: string }) => item.versionId)).toEqual(['version-a', 'version-b'])
  for (const ids of [['version-a', 'version-a'], ['version-a', 'invented'], ['version-b']]) expect(() => request.parse(JSON.stringify({ orderedVersionIds: ids }))).toThrow()
  const rerankRanks = request.parse('{"orderedVersionIds":["version-b","version-a"]}')
  const full = retrieveKnowledge({ ...input, rerankRanks }).text
  expect(full.indexOf('restrained gaze b')).toBeLessThan(full.indexOf('restrained gaze a'))
  const budget = retrieveKnowledge({ ...input, catalog: { ...catalog, entries: [catalog.entries[0]!] } }).tokenCount
  expect(retrieveKnowledge({ ...input, availableTokens: budget }).selectedVersionIds).toEqual(['version-a'])
  const selected = retrieveKnowledge({ ...input, availableTokens: budget, rerankRanks })
  expect(selected.selectedVersionIds).toEqual(['version-b'])
  expect(selected.decisions.find(item => item.entityVersionId === 'version-b')?.score).toMatchObject({ rerank: 1, rank: 1 })
})

test('candidates omitted from the model input keep their original hybrid positions', () => {
  const facts = fixtureFacts('video_prompt'), catalog: RetrievalCatalog = { bases: [{ id: 'base', key: 'performance', name: 'Performance', routingSummary: 'gaze', stages: ['video_prompt'] }], entries: ['a', 'b', 'c'].map(id => entry(id, 'video_prompt')), relations: [] }
  const plan = deterministicNeedPlan(facts, catalog, DEFAULT_KNOWLEDGE_POLICY)
  const ranked = rankKnowledgeCandidates({ facts, plan, catalog, policy: DEFAULT_KNOWLEDGE_POLICY, availableTokens: 3000, rerankRanks: new Map([['version-c', 1], ['version-a', 2]]) })
  expect(ranked.map(item => item.entry.versionId)).toEqual(['version-c', 'version-b', 'version-a'])
})

test('need planning follows concept ancestors and explains unknown applicability without injecting concept prose', () => {
  const stage = 'video_prompt', facts = fixtureFacts(stage), catalog: RetrievalCatalog = { bases: [{ id: 'base', key: 'performance', name: 'Performance', routingSummary: 'gaze', stages: [stage] }], entries: [entry('specific', stage, { kind: 'concept', title: 'restrained gaze' }), entry('general', stage, { kind: 'concept', title: 'Broad principle' }), entry('method', stage), entry('unknown', stage, { applicability: { version: 1, stages: [stage], modelIds: ['unknown-model'], when: null, unless: null } })], relations: [edge('specific', 'general', 'is_a'), edge('method', 'general', 'classified_as')] }
  const plan = deterministicNeedPlan(facts, catalog, DEFAULT_KNOWLEDGE_POLICY); expect(plan.needs.map(need => need.conceptKey)).toEqual(['specific', 'general'])
  const result = retrieveKnowledge({ facts, plan, policy: DEFAULT_KNOWLEDGE_POLICY, catalog, availableTokens: 3000 })
  expect(result.selectedVersionIds).toEqual(['version-method']); expect(result.decisions.find(item => item.entityVersionId === 'version-unknown')?.reasonCode).toBe('applicability_unknown'); expect(result.text).not.toContain('Broad principle')
})
