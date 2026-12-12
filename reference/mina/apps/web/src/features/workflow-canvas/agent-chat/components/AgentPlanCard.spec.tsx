import { expect, test } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AgentPlanRecord, PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import { I18nProvider } from '../../../../app/i18n-provider'
import { agentKeys } from '../api/chat-keys'
import { AgentPlanCard } from './AgentPlanCard'

const failedItem = (): PlanItem => ({ key: 'asset-hero', title: '陈尘 · 校服', status: 'failed', nodes: [], edges: [],
  report: { adjustments: [], blockedRefs: [], issues: [{ code: 'image_plan_generation_failed', severity: 'error',
    message: 'Configure an active token price for this knowledge retrieval model before using it.', params: {} }] },
})

function renderItem(item: PlanItem, retry?: { threadId: string; episodeId: string }): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const plan: AgentPlanRecord = { id: 'plan', accountId: 'account', chainKey: 'assets.extract', status: 'failed',
    sourceText: '', createdAt: '2026-09-30T08:55:42.000Z', updatedAt: '2026-09-30T08:55:42.000Z', items: [], planGraph: { items: [item] } }
  client.setQueryData(agentKeys.plan(plan.id), plan)
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { languages: ['zh-CN'], language: 'zh-CN' } })
  try {
    return renderToStaticMarkup(<QueryClientProvider client={client}><I18nProvider>
      <AgentPlanCard part={{ type: 'plan', planId: plan.id, chainKey: plan.chainKey, status: plan.status, itemCount: 1, failedCount: 1, blockedCount: 0 }}
        {...(retry ? { threadId: retry.threadId, section: { kind: 'episode_assets' as const, episodeId: retry.episodeId } } : {})} />
    </I18nProvider></QueryClientProvider>)
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
    else Reflect.deleteProperty(globalThis, 'navigator')
    client.clear()
  }
}

test('the saved failed plan shows the pricing cause and recovery advice without an ineffective repair action', () => {
  const html = renderItem(failedItem())
  expect(html).toContain('知识库检索模型尚未配置积分价格')
  expect(html).toContain('补齐缺图资产')
  expect(html).not.toContain('Configure an active token price')
  expect(html).not.toContain('修复编译')
  expect(html).not.toContain('已编译计划')
})

test('a failed saved dependency draft retains the repair action and explains its missing reference', () => {
  const item = failedItem()
  item.nodes = [{ key: 'node', nodeType: 'image_generation', title: '陈尘', prompt: 'Saved prompt', promptMentions: [], mediaSlots: [],
    assetBinding: { storyAssetId: 'hero', variantId: 'hero-base', refKey: 'char_hero', isPrimary: true },
    taskDraft: { kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: 'Saved prompt', params: {} } }]
  item.report.issues = [{ code: 'variant_source_image_missing', severity: 'error', params: {} }]
  const html = renderItem(item)
  expect(html).toContain('缺少可用的上游参考图')
  expect(html).toMatch(/<button[^>]*>修复编译<\/button>/)
})

test('a failed reference in an episode section offers its own retry instead of a disabled insert', () => {
  const item = { ...failedItem(), identity: { kind: 'asset_variant' as const, variantId: 'hero-base' } }
  const html = renderItem(item, { threadId: 'thread', episodeId: 'ep' })
  expect(html).toMatch(/<button[^>]*title="只重新规划失败的条目[^"]*"[^>]*>重试<\/button>/)
  // The header keeps a visible entry; the row action is revealed on hover or focus, like insert.
  expect(html).toMatch(/<button[^>]*>重试失败项（1）<\/button>/)
  expect(html).toMatch(/<button[^>]*class="[^"]*opacity-0[^"]*group-hover\/plan-item:opacity-100[^"]*"[^>]*>重试<\/button>/)
  expect(html).not.toContain('>插入<')
  // Outside an episode thread there is nowhere to land a retry.
  expect(renderItem(item)).not.toMatch(/>重试<\/button>/)
})

test('a shot that opens on a keyframe shows the count and the production model\'s own reason', () => {
  const item: PlanItem = { key: 'shot-7', title: '镜头 7', status: 'planned', edges: [], nodes: [{ key: 'shot-7-video', nodeType: 'video_generation',
    title: '镜头 7', prompt: '视频', promptMentions: [], mediaSlots: [],
    taskDraft: { kind: 'video_generation', provider: 'dev', model: 'dev-video', prompt: '视频', params: {} } }],
    report: { adjustments: [], blockedRefs: [], issues: [], keyframe: { reason: '李建国在门口、陈尘坐书桌前，一站一坐隔着半个寝室' } } }
  const html = renderItem(item)
  expect(html).toContain('关键帧 1')
  expect(html).toContain('李建国在门口、陈尘坐书桌前，一站一坐隔着半个寝室')
  const { keyframe: _keyframe, ...withoutKeyframe } = item.report
  expect(renderItem({ ...item, report: withoutKeyframe })).not.toContain('关键帧')
})
