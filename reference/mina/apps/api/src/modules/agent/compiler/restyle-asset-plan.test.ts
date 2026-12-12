import { describe, expect, test } from 'bun:test'
import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import { assetStyleRevision } from '@mina/contracts/modules/story-assets'

import { restyleAssetPlanItems } from './restyle-asset-plan'
import { appendStylePrompt } from './style-injection'

const item = (variantId: string, prompt: string, styleRevision: string): PlanItem => ({
  key: `asset-${variantId}`, title: variantId, status: 'planned', identity: { kind: 'asset_variant', variantId },
  report: { issues: [], adjustments: [] }, edges: [],
  nodes: [{ key: `node-${variantId}`, nodeType: 'image_generation', title: variantId, prompt, promptMentions: [], mediaSlots: [],
    taskDraft: { kind: 'image_generation', provider: 'p', model: 'm', prompt, params: {} },
    assetBinding: { storyAssetId: 'asset', variantId, refKey: 'char_1', isPrimary: true, profile: { renderKey: 'identity_anchor', styleRevision, sourceRevision: 'asset-v1-x' } } }],
} as unknown as PlanItem)

const node = (planItem: PlanItem) => planItem.nodes[0] as unknown as { prompt: string; taskDraft: { prompt: string }; assetBinding: { profile: { styleRevision: string } } }

describe('restyling an asset image plan', () => {
  const style = { prompt: '写实明亮的洗护广告质感', negativePrompt: '可读文字' }
  const old = { prompt: '复古胶片', negativePrompt: '' }

  test('a plan made before the style existed takes the current style', () => {
    const result = restyleAssetPlanItems([item('v1', '人物正面全身设定图。', assetStyleRevision(undefined))], style)
    expect(result.restyledVariantIds).toEqual(['v1'])
    expect(node(result.items[0]!).prompt).toBe(appendStylePrompt('人物正面全身设定图。', style))
    expect(node(result.items[0]!).taskDraft.prompt).toBe(node(result.items[0]!).prompt)
    expect(node(result.items[0]!).assetBinding.profile.styleRevision).toBe(assetStyleRevision(style))
  })

  test('a plan made under another style has that style replaced, proven by its revision', () => {
    const result = restyleAssetPlanItems([item('v1', appendStylePrompt('洗发水瓶身。', { prompt: '复古胶片' }), assetStyleRevision(old))], style)
    expect(node(result.items[0]!).prompt).toBe(appendStylePrompt('洗发水瓶身。', style))
  })

  test('a current plan is untouched and a suffix that does not match its revision is not guessed', () => {
    const current = item('v1', appendStylePrompt('场景。', style), assetStyleRevision(style))
    const unknown = item('v2', '场景。\n\nStyle: 别的东西', assetStyleRevision(old))
    const result = restyleAssetPlanItems([current, unknown], style)
    expect(result.items[0]).toBe(current)
    expect(result.items[1]).toBe(unknown)
    expect(result.restyledVariantIds).toEqual([])
    expect(result.unrestyledVariantIds).toEqual(['v2'])
  })
})
