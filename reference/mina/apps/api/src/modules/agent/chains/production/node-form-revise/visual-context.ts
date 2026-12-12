/** 为节点表单 AI 的每张视觉材料生成可与图片一一绑定的来源标签。 */
import type {
  NodeFormMediaItem,
  NodeFormSnapshot,
} from '@mina/contracts/modules/canvas/node-form-revise'
import type { StoryAsset } from '@mina/contracts/modules/story-assets'
import type { ResourceRole } from '@mina/contracts/modules/tasks'
import type { MinaLocale } from '@mina/i18n'

export interface NodeFormVisualCandidate {
  byteSize?: number
  label: string
  mediaObjectId: string
  mimeType?: string
}

export type NodeFormVideoCandidate = NodeFormVisualCandidate

type VisualStoryAsset = Pick<StoryAsset, 'name' | 'refKey'> & {
  images: Array<Pick<StoryAsset['images'][number], 'isPrimary' | 'mediaObjectId' | 'refKey'>>
}

const roleLabel = (locale: MinaLocale, role: ResourceRole | undefined, fallback?: string): string => {
  if (locale === 'zh-Hans') {
    if (role === 'first_frame') return '首帧（first_frame）'
    if (role === 'video_cover') return '视频封面（video_cover）'
    if (role === 'last_frame') return '尾帧（last_frame）'
    return fallback ?? role ?? '输出图片'
  }
  if (role === 'first_frame') return 'first frame (first_frame)'
  if (role === 'video_cover') return 'video cover (video_cover)'
  if (role === 'last_frame') return 'last frame (last_frame)'
  return fallback ?? role ?? 'output image'
}

const isVideoStill = (role: ResourceRole | undefined): boolean =>
  role === 'first_frame' || role === 'video_cover' || role === 'last_frame'

const candidate = (
  visual: {
    byteSize?: number | undefined
    label?: string | undefined
    mediaObjectId: string
    mimeType?: string | undefined
    role?: ResourceRole | undefined
  },
  label: string,
): NodeFormVisualCandidate => ({
  ...(visual.byteSize !== undefined ? { byteSize: visual.byteSize } : {}),
  label,
  mediaObjectId: visual.mediaObjectId,
  ...(visual.mimeType ? { mimeType: visual.mimeType } : {}),
})

const outputVisualLabel = (
  locale: MinaLocale,
  taskId: string,
  visual: NonNullable<NodeFormSnapshot['outputContext']>['visualContext'][number],
): string => {
  const kind = isVideoStill(visual.role)
    ? locale === 'zh-Hans' ? '当前节点实际输出视频' : 'current node actual output video'
    : locale === 'zh-Hans' ? '当前节点实际输出图片' : 'current node actual output image'
  return `${kind} · ${roleLabel(locale, visual.role, visual.label)} · task ${taskId} · media ${visual.mediaObjectId}`
}

const tailReasonText = (locale: MinaLocale, reason: string): string => locale === 'zh-Hans'
  ? ({ fade_dark: '渐黑', flash_bright: '闪白', flat: '空画面', blur: '模糊' } as Record<string, string>)[reason] ?? reason
  : ({ fade_dark: 'fade to black', flash_bright: 'flash to white', flat: 'blank picture', blur: 'blur' } as Record<string, string>)[reason] ?? reason

const inputVisualLabel = (
  locale: MinaLocale,
  item: NodeFormMediaItem,
  visual: NonNullable<NodeFormMediaItem['visualContext']>[number],
): string => {
  const source = item.source.type === 'node_output'
    ? locale === 'zh-Hans'
      ? `上游节点 ${item.source.nodeId}`
      : `upstream node ${item.source.nodeId}`
    : locale === 'zh-Hans' ? '当前节点输入媒体' : 'current node input media'
  const kind = isVideoStill(visual.role)
    ? locale === 'zh-Hans' ? '视频画面' : 'video still'
    : locale === 'zh-Hans' ? '图片' : 'image'
  // A continuation (docs/design/agent-plaza/36): the previous shot's last frame is this node's image 1, its opening.
  const previousTail = item.source.type === 'node_output' && item.source.resolve === 'current_media' && item.source.selector?.role === 'last_frame'
  const opening = !previousTail ? ''
    : item.slot === 'referenceImages' && item.order === 0
      ? locale === 'zh-Hans' ? ' · 图1：上一镜视频的最后一帧，本视频从这一画面开始（镜头接续）' : ' · image 1: the last frame of the previous shot\'s video; this video starts from that frame (shot continuity)'
      : item.slot === 'firstFrame'
        ? locale === 'zh-Hans' ? ' · 首帧：上一镜视频的最后一帧（镜头接续）' : ' · first frame: the last frame of the previous shot\'s video (shot continuity)'
        : ''
  // Where that frame sits in the previous shot (docs/design/agent-plaza/37 §9).
  const reasons = (visual.tail?.skipped ?? []).map(reason => tailReasonText(locale, reason)).join(locale === 'zh-Hans' ? '、' : ' and ')
  const taken = !previousTail || !visual.tail ? ''
    : visual.tail.endsFlat
      ? locale === 'zh-Hans' ? ` · 上一镜最后 1 秒全是${tailReasonText(locale, visual.tail.endsFlat)}，取的是末帧` : ` · the previous shot's final second is all ${tailReasonText(locale, visual.tail.endsFlat)}, so this is its literal last frame`
      : locale === 'zh-Hans' ? ` · 取自上一镜结尾前 ${visual.tail.offsetSeconds.toFixed(2)} 秒，之后的${reasons}不在本视频里` : ` · taken ${visual.tail.offsetSeconds.toFixed(2)}s before the previous shot's end; the ${reasons} after it is not in this video`
  return `${source} · ${kind} · ${roleLabel(locale, visual.role, visual.label)} · slot ${item.slot} · media ${visual.mediaObjectId}${opening}${taken}`
}

const directImageLabel = (locale: MinaLocale, item: NodeFormMediaItem, mediaObjectId: string): string =>
  locale === 'zh-Hans'
    ? `当前节点输入图片 · slot ${item.slot} · item ${item.slotItemId} · media ${mediaObjectId}`
    : `current node input image · slot ${item.slot} · item ${item.slotItemId} · media ${mediaObjectId}`

const assetImageLabel = (
  locale: MinaLocale,
  asset: VisualStoryAsset,
  image: VisualStoryAsset['images'][number],
): string => locale === 'zh-Hans'
  ? `故事资产主图 · ${asset.name}（${asset.refKey}）· image ${image.refKey} · media ${image.mediaObjectId}`
  : `story asset primary image · ${asset.name} (${asset.refKey}) · image ${image.refKey} · media ${image.mediaObjectId}`

export const directVideoLabel = (locale: MinaLocale, item: NodeFormMediaItem, mediaObjectId: string): string => {
  const source = item.source.type === 'node_output'
    ? locale === 'zh-Hans'
      ? `上游节点 ${item.source.nodeId} 输出视频`
      : `upstream node ${item.source.nodeId} output video`
    : locale === 'zh-Hans' ? '当前节点直接输入视频' : 'current node direct input video'
  return locale === 'zh-Hans'
    ? `${source}的临时代表帧 · slot ${item.slot} · item ${item.slotItemId} · media ${mediaObjectId}`
    : `temporary representative frame from ${source} · slot ${item.slot} · item ${item.slotItemId} · media ${mediaObjectId}`
}

export const currentOutputVideoLabel = (
  locale: MinaLocale,
  outputContext: NonNullable<NodeFormSnapshot['outputContext']>,
  mediaObjectId: string,
): string => locale === 'zh-Hans'
  ? `当前节点实际输出视频的时间采样帧 · task ${outputContext.taskId} · media ${mediaObjectId}`
  : `timestamp-sampled frame from the current node actual output video · task ${outputContext.taskId} · media ${mediaObjectId}`

/** 当前实际输出视频优先；其后才是上游或直接输入视频，媒体对象按优先级去重。 */
export const nodeFormVideoCandidates = (
  snapshot: NodeFormSnapshot,
  locale: MinaLocale,
): NodeFormVideoCandidate[] => {
  const selectedOutput = snapshot.outputContext?.selectedResource
  const currentOutput = snapshot.outputContext &&
    selectedOutput?.kind === 'video' && selectedOutput.mediaObjectId
    ? [{
        label: currentOutputVideoLabel(locale, snapshot.outputContext, selectedOutput.mediaObjectId),
        mediaObjectId: selectedOutput.mediaObjectId,
      }]
    : []
  const inputs = snapshot.mediaSlots.flatMap((item) => {
    const mediaObjectId = item.resolvedMediaObjectId ??
      (item.source.type === 'media_object' ? item.source.mediaObjectId : undefined)
    return mediaObjectId && item.mediaKind === 'video'
      ? [{
          ...(item.byteSize !== undefined ? { byteSize: item.byteSize } : {}),
          label: directVideoLabel(locale, item, mediaObjectId),
          mediaObjectId,
          ...(item.mimeType ? { mimeType: item.mimeType } : {}),
        }]
      : []
  })
  const seen = new Set<string>()
  return [...currentOutput, ...inputs].filter((video) => {
    if (seen.has(video.mediaObjectId)) return false
    seen.add(video.mediaObjectId)
    return true
  })
}

/** 顺序就是模型视觉优先级；去重时保留最靠前、语义最强的来源标签。 */
export const nodeFormVisualCandidates = (
  snapshot: NodeFormSnapshot,
  assets: readonly VisualStoryAsset[],
  locale: MinaLocale,
  limit = 6,
): NodeFormVisualCandidate[] => {
  const outputContext = snapshot.outputContext
  const output = outputContext
    ? outputContext.visualContext.map((visual) =>
        candidate(visual, outputVisualLabel(locale, outputContext.taskId, visual)))
    : []
  const inputVisuals = snapshot.mediaSlots.flatMap((item) =>
    (item.visualContext ?? []).map((visual) => candidate(visual, inputVisualLabel(locale, item, visual))))
  const directImages = snapshot.mediaSlots.flatMap((item) => {
    const mediaObjectId = item.resolvedMediaObjectId ??
      (item.source.type === 'media_object' ? item.source.mediaObjectId : undefined)
    return mediaObjectId && item.mediaKind === 'image'
      ? [candidate({ ...item, mediaObjectId }, directImageLabel(locale, item, mediaObjectId))]
      : []
  })
  const assetImages = assets.flatMap((asset) => asset.images
    .filter((image) => image.isPrimary)
    .map((image) => candidate(image, assetImageLabel(locale, asset, image))))
  const seen = new Set<string>()
  return [...output, ...inputVisuals, ...directImages, ...assetImages].filter((visual) => {
    if (seen.has(visual.mediaObjectId)) return false
    seen.add(visual.mediaObjectId)
    return true
  }).slice(0, limit)
}
