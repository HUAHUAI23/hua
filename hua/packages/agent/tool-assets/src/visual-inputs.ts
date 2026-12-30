/** 按本次生成范围解析分镜和画布引用，候选图不计入已绑定图片。 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { CanvasId } from '@hua/ids'
import { parseStoryboardDocument } from '@hua/chains'
import { extractReferences } from '@hua/contracts'
import { effectiveOutput } from '@hua/flows'
import { assetNames } from '@hua/story-assets/types'
import { imageRequest, pendingImages, type AssetScope } from '@hua/story-assets'
import { requestedPromptVariant } from '@hua/compiler'

interface Target {
  documentId?: string
  shotIds?: readonly string[]
  nodeIds?: readonly string[]
  stage: 'storyboard' | 'video'
}

function unique(ids: readonly string[]) {
  if (!ids.length || ids.some(id => !id.trim())) throw new ToolArgsError(['请指定本次生成的镜头或节点。'])
  return [...new Set(ids)].sort()
}

function targets(ctx: Context, scope: AssetScope, canvasId: CanvasId | undefined, args: Target) {
  if (args.nodeIds) {
    if (args.documentId !== undefined || args.shotIds || !canvasId) throw new ToolArgsError(['请单独指定当前画布的生成节点。'])
    const { nodes } = ctx.canvas.read(canvasId)
    const byId = new Map(nodes.map(node => [node.id, node.data]))
    return unique(args.nodeIds).map(id => {
      const node = nodes.find(item => item.id === id)
      const kind = args.stage === 'video' ? 'video_generation' : 'image_generation'
      if (!node || node.data.nodeType !== kind) throw new ToolArgsError(['请用 canvas_read 核对节点及其生成类型。'])
      if (node.createdBy === 'plan') {
        throw new ToolArgsError([`节点 ${id} 由分镜编译生成，提示词可能缺少原始引用。请改传原分镜的 documentId 和本次 shotIds 核对参考图。`])
      }
      const { data } = node
      const media = Object.values(data.mediaSlots).flatMap(items => items.flatMap(({ source }) => {
        if (source.type === 'media_object') return [source.mediaObjectId]
        const upstream = byId.get(source.nodeId)
        if (upstream?.nodeType === 'local_upload' && upstream.media) return [upstream.media.mediaObjectId]
        return upstream && 'mediaView' in upstream ? effectiveOutput(upstream.mediaView) ?? [] : []
      }))
      return { id, label: data.title, prompts: [data.prompt], media, revision: digest(data) }
    })
  }
  const doc = ctx.documents.list(scope, { kind: 'storyboard' }).find(item => item.id === args.documentId)
  if (!doc || !args.shotIds) throw new ToolArgsError(['请指定当前工作区的分镜 documentId 和本次 shotIds。'])
  const { shots } = parseStoryboardDocument(ctx.documents.read(doc.id).content)
  return unique(args.shotIds).map(id => {
    const matches = shots.filter(shot => shot.shotId === id)
    const shot = matches[0]
    if (!shot || matches.length !== 1) throw new ToolArgsError([`请用 doc_read 核对缺失或重复的镜号 ${id}。`])
    const prompts = args.stage === 'storyboard' ? [shot.firstFrame || shot.body] : [shot.body, shot.firstFrame ?? '']
    return { id, label: `第${shot.index}镜`, prompts, media: [], revision: String(doc.currentVersion) }
  })
}

function digest(value: object) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/** 一次读取的范围、造型、图片和任务供模型结果及提问卡共同使用。 */
export function visualInputs(ctx: Context, scope: AssetScope, canvasId: CanvasId | undefined, args: Target) {
  const shots = targets(ctx, scope, canvasId, args)
  const assets = ctx.storyAssets.list(scope).map(asset => ctx.storyAssets.get(asset.id))
  const names = assetNames(assets)
  const byAsset = new Map(assets.map(asset => [asset.refKey, asset]))
  const variants = new Map(assets.flatMap(asset => [
    ...asset.variants.map(item => [item.refKey, item.id] as const),
    ...asset.images.map(item => [item.refKey, item.variantId] as const),
  ]))
  const images = assets.flatMap(asset => asset.images)
  const uses = shots.map(({ id, label, prompts, media }) => {
    const bound = new Set(media)
    const ids = new Set(images.filter(image => bound.has(image.mediaId)).map(image => image.variantId))
    for (const prompt of prompts) {
      const { text, choices } = names.encode(prompt)
      if (choices.length) throw new ToolArgsError([`${label} 有重名资产，请先确认：${choices.join('、')}。`])
      for (const { refKey, kind } of extractReferences(text)) {
        if (kind === 'voice' || kind === 'upload') continue
        const asset = byAsset.get(refKey)
        const variant = asset ? requestedPromptVariant(asset, text) : variants.get(refKey)
        if (!variant) throw new ToolArgsError([`${label} 的 @${refKey} 未绑定，请先核对引用。`])
        ids.add(variant)
      }
    }
    return { id, label, ids }
  })
  const style = ctx.styleProfiles.read(scope)?.image
  const target = digest([scope, canvasId, args.stage, args.documentId, shots])
  const inputs = assets.flatMap(asset => asset.variants.map(variant => {
    const affected = uses.filter(item => item.ids.has(variant.id)).map(({ id, label }) => ({ id, label }))
    const images = asset.images.filter(image => image.variantId === variant.id)
      .map(({ refKey, mediaId, isPrimary }) => ({ ref: refKey, mediaId, isPrimary }))
    const candidates = asset.candidates?.filter(image => image.variantId === variant.id).map(image => image.refKey) ?? []
    const tasks = pendingImages(ctx, variant)
    const ref = variant.refKey
    const label = names.display('@' + (asset.defaultVariantId === variant.id ? asset.refKey : ref))
    const revision = digest([target, variant.id, label, imageRequest(asset, variant, style, 'primary'), images, candidates, tasks])
    return { ref, label, type: asset.type, assetRef: asset.refKey, images, candidates, tasks, missing: !images.length, affected, revision }
  }))
  return { target, inputs }
}
