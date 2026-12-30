import { describe, expect, test } from 'bun:test'
import { assetReferenceRequirements, assetReferenceRevision, type StoryAsset } from '@mina/contracts/modules/story-assets'
import { canRecompileAssetPlanItem, PlanGraphSchema } from '@mina/contracts/modules/agent/plan-graph'
import { compileAssetImagePlan } from '../compiler/compile-asset-image-plan'
import { recoverAssetPlan } from './asset-plan-recovery'
import { ModelRegistry } from '../../tasks/models/model-registry'
import { DevImageSpec } from '../../tasks/models/dev/image.spec'
import type { AgentPlanRecord } from '../repositories/agent-plans.repository'

const time = '2026-01-01T00:00:00.000Z'
const fixture = () => {
  const asset: StoryAsset = { id: 'hero', accountId: 'account', refKey: 'char_1', name: '陈尘', assetType: 'character',
    aliases: [], attributes: {}, images: [], voices: [], createdAt: time, updatedAt: time, scope: { type: 'project', id: 'project' },
    variants: [{ id: 'hero-base', accountId: 'account', storyAssetId: 'hero', refKey: 'var_1', stateKey: 'base', title: '默认', isDefault: true,
      sortOrder: 0, createdAt: time, updatedAt: time, productionContext: { population: { mode: 'subjects', description: '陈尘独自站立', subjects: [{ assetRef: 'char_pending-hero' }] },
        references: [{ renderKey: 'identity_anchor', title: '默认', description: '陈尘独自站立',
          population: { mode: 'subjects', description: '陈尘独自站立', subjects: [{ assetRef: 'char_pending-hero' }] } }] } }],
  }
  const modelRegistry = new ModelRegistry()
  modelRegistry.register(new DevImageSpec())
  const variant = asset.variants[0]!
  const reference = assetReferenceRequirements(asset, variant)[0]!
  const item = compileAssetImagePlan({ asset, targetVariant: variant, reference, locale: 'zh-Hans',
    capability: { maxImageInputs: 4, imageTaskDraft: ({ prompt }) => ({ kind: 'image_generation', provider: 'dev', model: 'dev-image',
      prompt, params: { count: 2, size: '1024x1024' }, media: { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [] } }) },
    variants: [{ key: 'identity_anchor', prompt: '保存好的自由格式提示词，不应重新请求模型' }],
  })
  // A plan stored before named people stopped being image inputs: it failed on the pending subject.
  item.status = 'failed'
  item.report.issues = [{ code: 'scene_subject_reference_missing', severity: 'error', params: { refKey: 'char_pending-hero' } }]
  const plan: AgentPlanRecord = { id: 'plan', accountId: 'account', chainKey: 'assets.extract', status: 'partial', createdAt: time, updatedAt: time,
    sourceText: '剧本', planGraph: { items: [item] }, items: [{ id: 'item', itemIndex: 0, sourceText: '剧本', generatedText: 'original response',
      title: item.title, status: 'failed', compileReport: item.report }] }
  const extractionResponses = [JSON.stringify({ newEntities: [{ tempRef: 'char_hero_name', assetType: 'character', name: '陈尘', description: '演员身份',
    baseProductionContext: { population: { mode: 'subjects', description: '陈尘独自站立', subjects: [{ assetRef: 'char_hero_name' }] } } }] })]
  return { plan, assets: [asset], modelRegistry, extractionResponses }
}

describe('stored asset plan recovery', () => {
  test('offers recovery only for saved image drafts with repairable dependencies', () => {
    const input = fixture(), item = input.plan.planGraph!.items[0]!
    expect(canRecompileAssetPlanItem(item)).toBe(true)
    expect(canRecompileAssetPlanItem({ ...item, nodes: [] })).toBe(false)
    item.report.issues = [{ code: 'image_plan_generation_failed', severity: 'error', params: { errorCode: 'AI_BILLING_FAILED' } }]
    expect(canRecompileAssetPlanItem(item)).toBe(false)
    expect(recoverAssetPlan(input)).toEqual({ graph: input.plan.planGraph!, assetVariantRepairs: [] })
  })

  test('repairs historical pending aliases without new model calls, preserving prompts and generation settings', () => {
    const input = fixture()
    const original = structuredClone(input.plan)
    expect(input.plan.planGraph!.items[0]!.status).toBe('failed')
    const result = recoverAssetPlan(input)
    expect(PlanGraphSchema.safeParse(result.graph).success).toBe(true)
    expect(result.graph.items[0]!.status).toBe('planned')
    expect(result.graph.items[0]!.edges).toEqual([])
    const node = result.graph.items[0]!.nodes[0]!
    expect(node.prompt).toBe(original.planGraph!.items[0]!.nodes[0]!.prompt)
    expect(node.taskDraft).toEqual(original.planGraph!.items[0]!.nodes[0]!.taskDraft)
    expect(node.key).toBe(original.planGraph!.items[0]!.nodes[0]!.key)
    expect(result.assetVariantRepairs).toEqual([{ variantId: 'hero-base', expectedUpdatedAt: time,
      productionContext: { population: { mode: 'subjects', description: '陈尘独自站立', subjects: [{ assetRef: 'char_1' }] },
        references: [{ renderKey: 'identity_anchor', title: '默认', description: '陈尘独自站立',
          population: { mode: 'subjects', description: '陈尘独自站立', subjects: [{ assetRef: 'char_1' }] } }] } }])
    expect(input.plan).toEqual(original)
    const corrected = { ...input.assets[0]!.variants[0]!, productionContext: result.assetVariantRepairs[0]!.productionContext }
    if (node.nodeType !== 'image_generation') throw new Error('Expected image')
    expect(node.assetBinding?.profile?.sourceRevision).toBe(assetReferenceRevision(input.assets[0]!, corrected, 'identity_anchor'))
  })

  test('does not guess undeclared references or overwrite assets edited since the plan', () => {
    const input = fixture()
    // Story presence no longer blocks an image, so the stored draft recovers without inventing an alias.
    const unresolved = recoverAssetPlan({ ...input, extractionResponses: [] })
    expect(unresolved.graph.items[0]!.status).toBe('planned')
    expect(unresolved.assetVariantRepairs).toEqual([])
    input.assets[0]!.variants[0]!.description = '用户新改的造型'
    expect(() => recoverAssetPlan(input)).toThrow('Assets changed')
  })

  test('keeps already successful and unsupported failures unchanged and is idempotent', () => {
    const input = fixture()
    const recovered = recoverAssetPlan(input)
    const plan = { ...input.plan, planGraph: recovered.graph, status: 'planned' as const }
    expect(recoverAssetPlan({ ...input, plan })).toEqual({ graph: recovered.graph, assetVariantRepairs: [] })
    input.plan.planGraph!.items[0]!.report.issues.push({ code: 'model_unavailable', severity: 'error', params: {} })
    expect(recoverAssetPlan(input)).toEqual({ graph: input.plan.planGraph!, assetVariantRepairs: [] })
  })
})


test('a saved dependent prompt can recover after its missing base is supplied without another model call', () => {
  const input = fixture()
  const asset = input.assets[0]!
  const base = asset.variants[0]!
  delete base.productionContext
  const modern = { ...base, id: 'hero-modern', refKey: 'var_modern', stateKey: 'modern', title: 'Modern', isDefault: false,
    inheritsFromVariantId: base.id, description: 'Modern clothing' }
  asset.variants.push(modern)
  const reference = assetReferenceRequirements(asset, modern)[0]!
  const item = compileAssetImagePlan({ asset, targetVariant: modern, reference, locale: 'zh-Hans',
    inheritedSourceNodeKey: 'missing-base-prompt',
    selectedPictures: [{ label: 'coat', role: 'reference', source: { type: 'media_object', mediaObjectId: 'attachment' } }],
    capability: { maxImageInputs: 4, imageTaskDraft: ({ prompt }) => ({ kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt, params: {}, media: { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [] } }) },
    variants: [{ key: reference.renderKey, prompt: 'Paid modern prompt' }],
  })
  item.status = 'failed'
  item.report.issues = [{ code: 'variant_source_plan_missing', severity: 'error', params: {} }]
  input.plan.planGraph = { items: [item] }
  expect(recoverAssetPlan(input).graph.items[0]!.status).toBe('failed')
  asset.images.push({ id: 'supplied-image', storyAssetId: asset.id, variantId: base.id,
    refKey: 'img_supplied', mediaObjectId: 'supplied-media', isPrimary: true, sortOrder: 0, createdAt: time, updatedAt: time })
  const result = recoverAssetPlan(input).graph.items[0]!
  expect(result.status).toBe('planned')
  expect(result.nodes[0]!.key).toBe(item.nodes[0]!.key)
  expect(result.nodes[0]!.prompt).toBe('Paid modern prompt')
  expect(result.nodes[0]!.mediaSlots[1]).toMatchObject({ role: 'reference', label: 'coat', order: 1, required: true,
    source: { type: 'media_object', mediaObjectId: 'attachment' } })
  expect(result.nodes[0]!.mediaSlots[0]!.source).toEqual({ type: 'media_object', mediaObjectId: 'supplied-media' })
})
