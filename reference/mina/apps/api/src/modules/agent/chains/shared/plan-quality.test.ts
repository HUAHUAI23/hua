import { describe, expect, test } from 'bun:test'
import type { PlanGraph } from '@mina/contracts/modules/agent/plan-graph'

import { planQualityData } from './plan-result'

describe('plan quality counts', () => {
  test('count failures, warnings, repairs and degradations by code without any model text', () => {
    const graph = { items: [
      { key: 'shot-1', title: '1', status: 'planned', nodes: [], edges: [], report: { blockedRefs: [], adjustments: [{ code: 'unknown_reference_removed', params: {} }],
        issues: [{ code: 'unknown_reference', severity: 'warning', message: 'secret prompt text', params: {} }, { code: 'state_substituted', severity: 'warning', params: {} }] } },
      { key: 'shot-2', title: '2', status: 'failed', nodes: [], edges: [], report: { blockedRefs: [], adjustments: [],
        issues: [{ code: 'model_unanswered', severity: 'error', params: { repairAttempts: 2 } }] } },
    ] } as unknown as PlanGraph
    const data = planQualityData('production.storyboard_to_video', graph)
    expect(data).toMatchObject({ items: 2, failed: 1, warnings: 2, maxRepairAttempts: 2,
      warn_unknown_reference: 1, warn_state_substituted: 1, fail_model_unanswered: 1, adjust_unknown_reference_removed: 1 })
    expect(JSON.stringify(data)).not.toContain('secret')
  })
})
