import { expect, test } from 'bun:test'
import type { KnowledgeLabResult } from '@mina/contracts/modules/knowledge'
import { knowledgeEvaluationMetrics } from './evaluation-metrics'

const item = (index: number, changes: Partial<KnowledgeLabResult['items'][number]> = {}): KnowledgeLabResult['items'][number] => ({
  entityId: `entry-${index}`, entityVersionId: `version-${index}`, title: `Entry ${index}`, projectionId: `projection-${index}`,
  outcome: 'selected', reasonCode: 'ranked_match', score: { specificity: 0, rrf: 1 / (index + 1) }, scope: {}, ...changes,
})

test('Recall@20 does not report full coverage when relevant instructions rank below twenty', () => {
  const items = Array.from({ length: 25 }, (_, index) => item(index))
  const metrics = knowledgeEvaluationMetrics([...items].reverse(), { expectedInclude: items.map(value => value.entityId), expectedExclude: ['entry-24'] })
  expect(metrics.recall).toBe(1)
  expect(metrics.recallAt20).toBe(0.8)
  expect(metrics.forbidden).toEqual(['entry-24'])
  expect(metrics.missing).toEqual([])
})

test('projections and scene repeats occupy one rank; dependencies count and excluded instructions do not', () => {
  const items = [
    ...Array.from({ length: 30 }, (_, index) => item(0, { projectionId: `repeat-${index}` })),
    item(1, { outcome: 'dependency' }), item(2, { outcome: 'excluded', score: null }),
  ]
  expect(knowledgeEvaluationMetrics(items, { expectedInclude: ['entry-0', 'entry-1', 'entry-1'], expectedExclude: ['entry-2'] })).toMatchObject({
    selected: ['entry-0', 'entry-1'], missing: [], forbidden: [], recall: 1, recallAt20: 1,
  })
  expect(knowledgeEvaluationMetrics([], { expectedInclude: [], expectedExclude: ['entry-2'] })).toMatchObject({ recall: 1, recallAt20: 1, forbidden: [] })
})

test('Recall@20 follows the actual model-assisted rank instead of reconstructing the old RRF order', () => {
  const items = Array.from({ length: 21 }, (_, index) => item(index, { score: { specificity: 0, rrf: 1 / (index + 1), rank: 21 - index } }))
  expect(knowledgeEvaluationMetrics(items, { expectedInclude: ['entry-20'], expectedExclude: [] }).recallAt20).toBe(1)
  expect(knowledgeEvaluationMetrics(items, { expectedInclude: ['entry-0'], expectedExclude: [] }).recallAt20).toBe(0)
})
