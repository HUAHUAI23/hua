/** 删除前按当前资产作用域核对分镜正文、节点引用与已绑定媒体。 */
import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { parseStoryboardDocument } from '@hua/chains'
import type {} from '@hua/documents'
import { effectiveOutput } from '@hua/flows'
import type { AssetDetail } from '@hua/story-assets'
import { assetNames } from '@hua/story-assets/types'

/** 引用或资产变化后，旧的删除确认失效。 */
export function deletionPreview(ctx: Context, asset: AssetDetail) {
  const { scope } = asset
  const names = assetNames(ctx.storyAssets.list(scope))
  const keys = new Set([asset.refKey, ...asset.variants.map(v => v.refKey), ...asset.images.map(i => i.refKey)])
  const media = new Set(asset.images.map(image => image.mediaId))
  for (const video of asset.videos) media.add(video.mediaId)
  for (const voice of asset.voices) media.add(voice)
  function mentions(text: string) {
    const encoded = names.encode(text).text
    return [...encoded.matchAll(/(?<!@)@([\w-]+)/g)].some(match => keys.has(match[0].slice(1)))
  }

  const references: string[] = []
  const linkedDocs = new Set<string>()
  for (const doc of ctx.documents.list(scope, { kind: 'storyboard' })) {
    const { content } = ctx.documents.read(doc.id)
    if (!mentions(content)) continue
    linkedDocs.add(doc.id)
    const shots = parseStoryboardDocument(content).shots.filter(shot => mentions(shot.raw))
    const labels = shots.map(shot => `第${shot.index}镜${shot.shotId ? ' ' + shot.shotId : ''}`)
    references.push(`分镜《${doc.title}》(${doc.id}) ${labels.join('、') || '正文'}`)
  }
  const canvases = scope.kind === 'canvas' ? [ctx.canvas.get(scope.id)] : ctx.canvas.list({ projectId: scope.id })
  for (const canvas of canvases) {
    const { nodes } = ctx.canvas.read(canvas.id)
    const sources = new Set(nodes.filter(({ data }) => {
      if (data.nodeType === 'local_upload') return data.media && media.has(data.media.mediaObjectId)
      return 'mediaView' in data && effectiveOutput(data.mediaView)?.some(item => media.has(item))
    }).map(node => node.id))
    for (const { id, data } of nodes) {
      const used = ('prompt' in data && (mentions(data.prompt)
        || Object.values(data.mediaSlots).some(items => items.some(({ source }) =>
          source.type === 'media_object' ? media.has(source.mediaObjectId) : sources.has(source.nodeId)))
        || data.mediaView.versions.some(version => version.mediaIds.some(item => media.has(item)))))
        || (data.nodeType === 'text' && mentions(data.text))
        || (data.nodeType === 'document_ref' && linkedDocs.has(data.documentId))
        || sources.has(id)
      if (used) references.push(`画布《${canvas.title}》节点「${data.title}」(${id})`)
    }
  }
  const token = createHash('sha256').update(JSON.stringify([asset, references])).digest('hex')
  return { token, references }
}
