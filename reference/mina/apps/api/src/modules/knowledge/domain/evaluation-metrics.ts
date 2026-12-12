import type { KnowledgeEvaluationCase, KnowledgeLabResult } from '@mina/contracts/modules/knowledge'

type Decision = KnowledgeLabResult['items'][number]
const score = (item: Decision, key: 'specificity' | 'rrf' | 'rank') => {
  const value = item.score && typeof item.score === 'object' ? (item.score as Record<string, unknown>)[key] : undefined
  return typeof value === 'number' && Number.isFinite(value) ? value : key === 'rank' ? Infinity : 0
}

/** Measure unique selected entities; multiple projections/scenes do not consume extra ranks. */
export function knowledgeEvaluationMetrics(items: Decision[], expected: Pick<KnowledgeEvaluationCase['content'], 'expectedInclude' | 'expectedExclude'>) {
  const ranked = items.filter(item => item.outcome === 'selected' || item.outcome === 'dependency')
    .sort((a, b) => score(a, 'rank') - score(b, 'rank') || score(b, 'specificity') - score(a, 'specificity') || score(b, 'rrf') - score(a, 'rrf') || a.entityVersionId.localeCompare(b.entityVersionId))
  const selected = [...new Set(ranked.map(item => item.entityId))], selectedIds = new Set(selected), top20 = new Set(selected.slice(0, 20))
  const required = [...new Set(expected.expectedInclude)], prohibited = [...new Set(expected.expectedExclude)]
  const missing = required.filter(id => !selectedIds.has(id)), forbidden = prohibited.filter(id => selectedIds.has(id))
  return {
    selected, missing, forbidden,
    recall: required.length ? 1 - missing.length / required.length : 1,
    recallAt20: required.length ? required.filter(id => top20.has(id)).length / required.length : 1,
  }
}
