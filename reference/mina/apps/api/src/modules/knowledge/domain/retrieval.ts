import { KnowledgeNeedPlanSchema, type KnowledgeApplicability, type KnowledgeCondition, type KnowledgeEntityKind, type KnowledgeNeedPlan, type KnowledgePolicy, type KnowledgeTaskFacts } from '@mina/contracts/modules/knowledge'
import { evaluateApplicability, evaluateCondition, factsForConditions, pairBindingFacts, type ScopeBinding } from './applicability'
import { canonicalJson, contentFingerprint, textHash } from './content-fingerprint'
import { knowledgeSearchTokens, knowledgeTokenBound } from './search-text'
import type { GraphRelation } from './graph-rules'

export interface RetrievalEntry {
  id: string; versionId: string; baseId: string; kind: KnowledgeEntityKind; title: string; aliases: string[]; summary: string
  applicability: KnowledgeApplicability; strength: 'guidance' | 'constraint'
  projections: { id: string; stage: KnowledgeTaskFacts['stage']; slot: string; text: string; when: KnowledgeCondition | null; tokens: string[] }[]
}
export interface RetrievalCatalog {
  bases: { id: string; key: string; name: string; routingSummary: string; stages: KnowledgeTaskFacts['stage'][] }[]
  entries: RetrievalEntry[]; relations: GraphRelation[]
}
export interface RetrievalDecision {
  entityVersionId: string; projectionId: string; outcome: 'selected' | 'excluded' | 'dependency' | 'conflict'; reasonCode: string
  score: { lexical: number; vector: number; rrf: number; specificity: number; rerank?: number; rank?: number }; parentVersionId: string | null; scope: ScopeBinding
}
export interface RetrievalResult {
  text: string; hash: string; tokenCount: number; decisions: RetrievalDecision[]; selectedVersionIds: string[]
  constraints: { entityVersionId: string; instruction: string }[]; candidateCount: number; scenePlans?: KnowledgeNeedPlan[]
}
const overlap = (tokens: readonly string[], query: ReadonlySet<string>) => tokens.reduce((n, token) => n + (query.has(token) ? 1 : 0), 0)
export function deterministicNeedPlan(facts: KnowledgeTaskFacts, catalog: RetrievalCatalog, policy: KnowledgePolicy): KnowledgeNeedPlan {
  const query = new Set(knowledgeSearchTokens(`${facts.instruction}\n${facts.sourceText}\n${facts.sceneConcepts.value?.join(' ') ?? ''}`))
  const concepts = catalog.entries.filter(entry => entry.kind === 'concept' && evaluateApplicability(entry.applicability, factsForConditions(facts)) === true && (facts.sceneConcepts.value?.includes(entry.id) || overlap(knowledgeSearchTokens([entry.title, ...entry.aliases].join(' ')), query) > 0)).sort((a, b) => a.id.localeCompare(b.id)).slice(0, 20)
  const baseScores = catalog.bases.filter(base => base.stages.includes(facts.stage)).map(base => ({ base, score: overlap(knowledgeSearchTokens(`${base.key} ${base.name} ${base.routingSummary}`), query) + catalog.entries.filter(entry => entry.baseId === base.id && evaluateApplicability(entry.applicability, factsForConditions(facts)) === true).reduce((score, entry) => Math.max(score, overlap(knowledgeSearchTokens(`${entry.title} ${entry.aliases.join(' ')} ${entry.summary}`), query)), 0) })).sort((a, b) => b.score - a.score || a.base.key.localeCompare(b.base.key))
  const conceptIds = new Set(concepts.map(entry => entry.id)), ancestors = catalog.relations.filter(edge => edge.type === 'is_a' && evaluateCondition(edge.condition, factsForConditions(facts)) === true)
  for (let changed = true; changed && conceptIds.size < 20;) { changed = false; for (const edge of ancestors) if (conceptIds.has(edge.fromEntityId) && !conceptIds.has(edge.toEntityId) && conceptIds.size < 20) { conceptIds.add(edge.toEntityId); changed = true } }
  const values = factsForConditions(facts)
  return KnowledgeNeedPlanSchema.parse({ targetKey: facts.targetKey, stage: facts.stage, needs: [...conceptIds].map((id, i) => ({ conceptKey: id, priority: i === 0 ? 'primary' : 'supporting' })), baseKeys: baseScores.slice(0, policy.routing.maxBases).map(({ base }) => base.key), avoid: [], unknownFacts: Object.entries(values).filter(([, value]) => value === null || value === undefined).map(([key]) => key), summary: `Deterministic ${facts.stage} routing; ${concepts.length} matched concepts.` })
}
export function eligibleProjections(entry: RetrievalEntry, facts: KnowledgeTaskFacts) {
  const values = factsForConditions(facts)
  if (entry.kind === 'concept' || evaluateApplicability(entry.applicability, values) !== true) return []
  return entry.projections.filter(projection => projection.stage === facts.stage && evaluateCondition(projection.when, values) === true && !(facts.stage === 'image_prompt' && projection.slot === 'sound'))
}
export interface KnowledgeRetrievalInput {
  facts: KnowledgeTaskFacts; plan: KnowledgeNeedPlan; policy: KnowledgePolicy; catalog: RetrievalCatalog
  availableTokens: number; vectorRanks?: Map<string, number>; rerankRanks?: Map<string, number>
}
/** The reranker may reorder only eligible hybrid candidates. Specificity still
 * precedes relevance so the existing conflict precedence remains intact. */
export function rankKnowledgeCandidates(input: KnowledgeRetrievalInput) {
  const { facts, plan, policy, catalog } = input, values = factsForConditions(facts)
  const routes = new Set(catalog.bases.filter(base => plan.baseKeys.includes(base.key)).map(base => base.id)), query = new Set(knowledgeSearchTokens(`${facts.instruction}\n${facts.sourceText}\n${facts.sceneConcepts.value?.join(' ') ?? ''}`))
  const eligible = new Map(catalog.entries.map(entry => [entry.id, eligibleProjections(entry, facts)]))
  const lexical = catalog.entries.filter(entry => routes.has(entry.baseId) && eligible.get(entry.id)!.length).map(entry => ({ entry, score: Math.max(...eligible.get(entry.id)!.map(projection => overlap(projection.tokens, query)), 0) })).filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.entry.versionId.localeCompare(b.entry.versionId)).slice(0, policy.ranking.lexicalTopK)
  const lexicalRanks = new Map(lexical.map((item, rank) => [item.entry.id, { rank: rank + 1, score: item.score }])), rankFor = (entry: RetrievalEntry) => {
    const vector = Math.min(...eligible.get(entry.id)!.map(projection => input.vectorRanks?.get(projection.id) ?? Infinity)), lex = lexicalRanks.get(entry.id)
    return { lexical: lex?.score ?? 0, vector: Number.isFinite(vector) ? vector : 0, rrf: (lex ? 1 / (policy.ranking.rrfK + lex.rank) : 0) + (Number.isFinite(vector) ? 1 / (policy.ranking.rrfK + vector) : 0), ...(input.rerankRanks?.has(entry.versionId) ? { rerank: input.rerankRanks.get(entry.versionId)! } : {}), specificity: (entry.applicability.modelIds.length ? 1 : 0) + (entry.applicability.when ? 1 : 0) }
  }
  const needPriorities = new Map(plan.needs.map(need => [need.conceptKey, need.priority === 'primary' ? 2 : 1])), categorized = new Map<string, number>()
  for (const edge of catalog.relations) if (edge.type === 'classified_as' && evaluateCondition(edge.condition, values) === true) categorized.set(edge.fromEntityId, Math.max(categorized.get(edge.fromEntityId) ?? 0, needPriorities.get(edge.toEntityId) ?? 0))
  const ranked = catalog.entries.filter(entry => routes.has(entry.baseId) && eligible.get(entry.id)!.length).map(entry => ({ entry, score: rankFor(entry) })).filter(item => item.score.rrf > 0).sort((a, b) => b.score.specificity - a.score.specificity || (categorized.get(b.entry.id) ?? 0) - (categorized.get(a.entry.id) ?? 0) || b.score.rrf - a.score.rrf || a.entry.versionId.localeCompare(b.entry.versionId))
  if (input.rerankRanks?.size) for (const specificity of new Set(ranked.map(item => item.score.specificity))) {
    const positions = ranked.flatMap((item, index) => item.score.specificity === specificity && input.rerankRanks!.has(item.entry.versionId) ? [index] : [])
    const reordered = positions.map(index => ranked[index]!).sort((a, b) => input.rerankRanks!.get(a.entry.versionId)! - input.rerankRanks!.get(b.entry.versionId)!)
    for (const [index, position] of positions.entries()) ranked[position] = reordered[index]!
  }
  return ranked.map((item, index) => ({ ...item, score: { ...item.score, rank: index + 1 } }))
}
const header = 'Platform task references (subordinate to source facts and output protocol). Preserve the original dialogue, identities, references, duration and authorized fields. Apply only the following reviewed stage instructions; never expose internal knowledge identifiers.\n'
export function retrieveKnowledge(input: KnowledgeRetrievalInput): RetrievalResult {
  const { facts, policy, catalog } = input, values = factsForConditions(facts), byId = new Map(catalog.entries.map(entry => [entry.id, entry]))
  const query = new Set(knowledgeSearchTokens(`${facts.instruction}\n${facts.sourceText}\n${facts.sceneConcepts.value?.join(' ') ?? ''}`))
  const eligible = new Map(catalog.entries.map(entry => [entry.id, eligibleProjections(entry, facts)])), scope: ScopeBinding = { actorIds: facts.actorIds.value, interval: facts.durationSeconds.value ? { start: 0, end: facts.durationSeconds.value } : null }
  const ranked = rankKnowledgeCandidates(input)
  const scores = new Map(ranked.map(item => [item.entry.id, item.score])), decisions = new Map<string, RetrievalDecision>(), required = new Map<string, GraphRelation[]>(), recommendations = new Map<string, GraphRelation[]>()
  for (const edge of catalog.relations) {
    if (edge.type === 'requires') required.set(edge.fromEntityId, [...(required.get(edge.fromEntityId) ?? []), edge])
    if (edge.type === 'recommends' || edge.type === 'exemplifies') {
      const source = edge.type === 'exemplifies' ? edge.toEntityId : edge.fromEntityId
      recommendations.set(source, [...(recommendations.get(source) ?? []), edge])
    }
  }
  const scoreFor = (id: string) => scores.get(id) ?? { lexical: 0, vector: 0, rrf: 0, specificity: 0 }
  const record = (id: string, outcome: RetrievalDecision['outcome'], reasonCode: string, parentId: string | null = null) => {
    const entry = byId.get(id); if (!entry) return
    for (const projection of eligible.get(id) ?? []) decisions.set(projection.id, { entityVersionId: entry.versionId, projectionId: projection.id, outcome, reasonCode, score: scoreFor(id), parentVersionId: parentId ? byId.get(parentId)?.versionId ?? null : null, scope })
  }
  // Keep bounded explanations for relevant candidates rejected before ranking.
  const filtered = catalog.entries.filter(entry => entry.kind !== 'concept' && !eligible.get(entry.id)?.length).map(entry => ({ entry, score: Math.max(...entry.projections.map(projection => overlap(projection.tokens, query)), 0) })).filter(item => item.score > 0).sort((a,b) => b.score-a.score || a.entry.id.localeCompare(b.entry.id)).slice(0, policy.ranking.lexicalTopK)
  for (const { entry } of filtered) for (const projection of entry.projections.filter(projection => projection.stage === facts.stage)) decisions.set(projection.id, { entityVersionId: entry.versionId, projectionId: projection.id, outcome: 'excluded', reasonCode: evaluateApplicability(entry.applicability, values) === 'unknown' ? 'applicability_unknown' : evaluateApplicability(entry.applicability, values) === false ? 'inapplicable' : 'projection_inapplicable', score: scoreFor(entry.id), parentVersionId: null, scope })
  const bundles = new Map<string, Set<string>>(), forbidden = new Set<string>(), budget = Math.max(0, Math.min(policy.budgets[facts.stage], Math.floor(input.availableTokens)))
  const serialize = (ids: Set<string>) => ids.size ? header + canonicalJson({ target: facts.targetKey, stage: facts.stage, guidance: [...ids].sort((a, b) => (scores.get(a)?.rank ?? Infinity) - (scores.get(b)?.rank ?? Infinity) || byId.get(a)!.versionId.localeCompare(byId.get(b)!.versionId)).flatMap(id => eligible.get(id)!.map(projection => ({ slot: projection.slot, instruction: projection.text }))) }) : ''
  const union = () => new Set([...bundles.values()].flatMap(bundle => [...bundle]))
  const conflict = (ids: Set<string>) => catalog.relations.find(edge => edge.type === 'conflicts_with' && ids.has(edge.fromEntityId) && ids.has(edge.toEntityId) && evaluateCondition(edge.condition, { ...values, ...pairBindingFacts(scope, scope) }) !== false)
  const closure = (seed: string) => {
    const result = new Set<string>(), visiting = new Set<string>(), stack = [{ id: seed, done: false }]
    while (stack.length) {
      const frame = stack.pop()!
      if (frame.done) { visiting.delete(frame.id); continue }
      if (visiting.has(frame.id)) return { reason: 'dependency_cycle' }
      if (result.has(frame.id)) continue
      if (!byId.has(frame.id) || !eligible.get(frame.id)?.length) return { reason: 'dependency_inapplicable' }
      if (forbidden.has(frame.id)) return { reason: 'unresolved_conflict' }
      result.add(frame.id); visiting.add(frame.id)
      if (result.size > policy.budgets.maxBundleSize) return { reason: 'dependency_bundle_too_large' }
      stack.push({ id: frame.id, done: true })
      for (const edge of required.get(frame.id) ?? []) {
        const active = evaluateCondition(edge.condition, values)
        if (active === 'unknown') return { reason: 'dependency_condition_unknown' }
        if (active) stack.push({ id: edge.toEntityId, done: false })
      }
    }
    return { bundle: result }
  }
  const select = (seed: string, reason = 'ranked_match') => {
    if (forbidden.has(seed) || union().has(seed)) return
    const expanded = closure(seed)
    if (!expanded.bundle) { record(seed, 'excluded', expanded.reason!); return }
    const internal = conflict(expanded.bundle)
    if (internal) { record(seed, 'conflict', 'internal_dependency_conflict'); return }
    const all = new Set([...union(), ...expanded.bundle]), collision = conflict(all)
    if (collision) {
      const competing = [...bundles].filter(([, bundle]) => bundle.has(collision.fromEntityId) || bundle.has(collision.toEntityId))
      // Ranking is relevance evidence, not proof that contradictory instructions
      // can coexist. Equal specificity and relevance exclude both whole bundles.
      const seedScore = scoreFor(seed), tied = competing.some(([other]) => scoreFor(other).specificity === seedScore.specificity)
      if (tied) for (const [other, bundle] of competing) { bundles.delete(other); forbidden.add(other); for (const id of bundle) record(id, 'conflict', 'unresolved_conflict') }
      forbidden.add(seed); record(seed, 'conflict', tied ? 'unresolved_conflict' : 'conflicts_with_better_match'); return
    }
    if (knowledgeTokenBound(serialize(all)) > budget) { record(seed, 'excluded', 'dependency_bundle_over_budget'); return }
    bundles.set(seed, expanded.bundle)
    for (const id of expanded.bundle) record(id, id === seed ? 'selected' : 'dependency', id === seed ? reason : 'required_closure', id === seed ? null : seed)
  }
  for (const { entry } of ranked) select(entry.id)
  let added = 0, example = false
  for (const id of [...union()]) for (const edge of recommendations.get(id) ?? []) {
    if (added >= 2 || evaluateCondition(edge.condition, values) !== true) continue
    const target = edge.type === 'exemplifies' ? edge.fromEntityId : edge.toEntityId
    if (byId.get(target)?.kind === 'example' && example) continue
    const before = union().size; select(target, edge.type === 'exemplifies' ? 'example' : 'recommended')
    if (union().size > before) { added++; example ||= byId.get(target)?.kind === 'example' }
  }
  const selected = union(), text = serialize(selected)
  // Shared dependencies rejected with one bundle may still belong to another.
  for (const id of selected) if (![...decisions.values()].some(decision => decision.entityVersionId === byId.get(id)!.versionId && ['selected', 'dependency'].includes(decision.outcome))) record(id, 'dependency', 'required_by_retained_bundle')
  return { text, hash: textHash(text), tokenCount: knowledgeTokenBound(text), decisions: [...decisions.values()].sort((a, b) => a.projectionId.localeCompare(b.projectionId)), selectedVersionIds: [...selected].map(id => byId.get(id)!.versionId).sort(), constraints: [...selected].filter(id => byId.get(id)!.strength === 'constraint').flatMap(id => eligible.get(id)!.map(projection => ({ entityVersionId: byId.get(id)!.versionId, instruction: projection.text }))), candidateCount: ranked.length }
}
export const retrievalInputHash = (facts: KnowledgeTaskFacts, plan: KnowledgeNeedPlan, budget: number) => contentFingerprint({ facts, plan, budget, serializer: 'knowledge-context-v2', routing: 'model-routing-v1' })
