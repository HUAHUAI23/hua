import { describe, expect, test } from 'bun:test'
import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import type { ChatPlanPart } from '@mina/contracts/modules/chat'
import { bindMessages } from '../../../../lib/i18n-messages'

import {
  isPlanProjectionComplete,
  planItemCounts,
  planItemIssueCount,
  planItemErrorMessages,
  planItemRetryTarget,
  planRetryRequest,
  planSectionForEpisode,
} from './agent-plan-card-view'

const planPart: ChatPlanPart = {
  blockedCount: 1,
  chainKey: 'production.storyboard_to_video',
  failedCount: 1,
  itemCount: 4,
  planId: 'plan_1',
  status: 'partial',
  type: 'plan',
}

const planItem = ({
  key,
  status,
  ...patch
}: Partial<PlanItem> & Pick<PlanItem, 'key' | 'status'>): PlanItem => ({
  edges: [],
  key,
  nodes: [],
  report: {
    adjustments: [],
    blockedRefs: [],
    issues: [],
  },
  status,
  title: key,
  ...patch,
})

describe('agent plan card view helpers', () => {
  test('explains structured and historical pricing failures in both locales without exposing provider diagnostics', () => {
    for (const locale of ['zh-Hans', 'en'] as const) {
      const m = bindMessages(locale)
      const item = planItem({ key: 'failed', status: 'failed', report: { adjustments: [], blockedRefs: [], issues: [
        { code: 'image_plan_generation_failed', severity: 'error', message: 'private provider diagnostics',
          params: { errorCode: 'AI_BILLING_FAILED', messageKey: 'chat_error_knowledge_pricing_missing', reason: 'pricing_rule_not_found' } },
        { code: 'image_plan_generation_failed', severity: 'error', message: 'Configure an active token price for this knowledge retrieval model before using it.', params: {} },
      ] } })
      expect(planItemErrorMessages(item, m)).toEqual([m.chat_error_knowledge_pricing_missing()])
      item.report.issues = [{ code: 'image_plan_generation_failed', severity: 'error', message: 'private provider diagnostics', params: {} }]
      expect(planItemErrorMessages(item, m)).toEqual([m.workflow_canvas_agent_plan_generation_failed()])
      item.report.issues[0]!.params = { messageKey: 'chat_error_ai_billing_failed' }
      expect(planItemErrorMessages(item, m)).toEqual([m.chat_error_ai_billing_failed()])
    }
  })

  test('uses summary counts before the full plan graph loads', () => {
    expect(planItemCounts(planPart, [], 0)).toEqual({
      blocked: 1,
      failed: 1,
      insertable: 3,
      total: 4,
    })
  })

  test('uses loaded plan graph counts after plan data loads', () => {
    const items = [
      planItem({ key: 'ready', status: 'planned' }),
      planItem({ key: 'blocked', status: 'blocked' }),
      planItem({ key: 'failed', status: 'failed' }),
    ]

    expect(planItemCounts(planPart, items, 2)).toEqual({
      blocked: 1,
      failed: 1,
      insertable: 2,
      total: 3,
    })
  })

  test('counts only blocked refs and non-info issues as visible issues', () => {
    expect(planItemIssueCount(planItem({
      key: 'item',
      report: {
        adjustments: [],
        blockedRefs: [{ expectedKind: 'image', label: 'Hero', refKey: 'char_hero' }],
        issues: [
          { code: 'info', params: {}, severity: 'info' },
          { code: 'warning', params: {}, severity: 'warning' },
        ],
      },
      status: 'blocked',
    }))).toBe(2)
  })

  test('derives a historical plan section from the durable plan chain', () => {
    expect(planSectionForEpisode({ ...planPart, chainKey: 'assets.extract' }, 'episode_1')).toEqual({
      episodeId: 'episode_1',
      kind: 'episode_assets',
    })
    expect(planSectionForEpisode(planPart, 'episode_1')).toEqual({
      episodeId: 'episode_1',
      kind: 'episode_shots',
    })
    expect(planSectionForEpisode({ ...planPart, chainKey: 'writing.storyboard' }, 'episode_1')).toBeUndefined()
    expect(planSectionForEpisode(planPart, undefined)).toBeUndefined()
  })

  test('treats inserted and ledger-observed items as complete section projection', () => {
    expect(isPlanProjectionComplete({
      alreadyProjectedItemCount: 0,
      autoProject: true,
      hasSection: true,
      insertableItemCount: 2,
      projectedItemCount: 2,
    })).toBe(true)
    expect(isPlanProjectionComplete({
      alreadyProjectedItemCount: 2,
      autoProject: true,
      hasSection: true,
      insertableItemCount: 2,
      projectedItemCount: 0,
    })).toBe(true)
    expect(isPlanProjectionComplete({
      alreadyProjectedItemCount: 2,
      autoProject: false,
      hasSection: true,
      insertableItemCount: 2,
      projectedItemCount: 0,
    })).toBe(false)
  })
})

describe('failed plan item retry', () => {
  const failedAsset = planItem({ key: 'asset-a', status: 'failed', title: '蔡晓艳 · 三视图',
    identity: { kind: 'asset_variant', variantId: 'variant_1' } })
  const failedView = planItem({ key: 'asset-b', status: 'failed', title: '教室 · 讲台方向',
    identity: { kind: 'asset_variant', variantId: 'variant_2', renderKey: 'podium' } })
  const failedShot = planItem({ key: 'shot-3', status: 'failed', title: '镜头 3',
    identity: { kind: 'shot', documentId: 'doc_1', shotId: 'sh_3' } })

  test('targets exactly the failed reference or shot, never a planned item', () => {
    expect(planItemRetryTarget('assets.extract', failedAsset)).toBe('variant_1')
    expect(planItemRetryTarget('assets.extract', failedView)).toBe('variant_2#podium')
    expect(planItemRetryTarget('production.storyboard_to_video', failedShot)).toBe('sh_3')
    expect(planItemRetryTarget('assets.extract', { ...failedAsset, status: 'planned' })).toBeUndefined()
    expect(planItemRetryTarget('assets.extract', failedShot)).toBeUndefined()
  })

  test('is a fill-gaps run on the episode document of that chain', () => {
    const request = planRetryRequest({ chainKey: 'assets.extract', clientMessageId: 'retry_1', episodeId: 'ep_1',
      items: [failedAsset, failedView, planItem({ key: 'ok', status: 'planned' })], text: titles => `retry ${titles}` })
    expect(request).toEqual({
      chainKey: 'assets.extract', clientMessageId: 'retry_1',
      documentTarget: { docType: 'episode_script', episodeId: 'ep_1' },
      parts: [{ text: 'retry 蔡晓艳 · 三视图、教室 · 讲台方向', type: 'text' }],
      runIntent: { mode: 'fill_gaps', targetIds: ['variant_1', 'variant_2#podium'] },
    })
    const shotRetry = planRetryRequest({ chainKey: 'production.storyboard_to_video', clientMessageId: 'retry_2', episodeId: 'ep_1',
      items: [failedShot], text: titles => titles })
    expect(shotRetry?.documentTarget).toEqual({ docType: 'storyboard', episodeId: 'ep_1' })
    expect(shotRetry?.runIntent).toEqual({ mode: 'fill_gaps', targetIds: ['sh_3'] })
    expect(planRetryRequest({ chainKey: 'assets.extract', clientMessageId: 'retry_3', episodeId: 'ep_1',
      items: [planItem({ key: 'ok', status: 'planned' })], text: titles => titles })).toBeUndefined()
  })
})
