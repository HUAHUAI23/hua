/** Re-export shared continuation and downstream traversal helpers for client modules. */

export {
  collectDownstreamRunnablePlan,
  continuationRunOrder,
  continuationSourceOf,
  continuationsOf,
  hasDownstreamRunnableNodes,
  isRunnableCanvasNodeType,
  missingContinuationStart,
  resolveContinuationPreview,
  type ContinuationPreviewInfo,
  type DownstreamRunnablePlan,
} from '../continuation.ts'

import type { CanvasNode } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { CanvasTranslate } from './node-registry.ts'

/** Both locales can leave their default creation label in a saved canvas. */
export function videoSourceName(id: NodeId, nodes: readonly CanvasNode[], t: CanvasTranslate): string {
  const videos = nodes.filter(node => node.data.nodeType === 'video_generation')
  const index = videos.findIndex(node => node.id === id)
  const title = videos[index]?.data.title.trim()
  if (title && title !== 'Generate video' && title !== '生成视频') return title
  return index < 0 ? t('previousVideo') : t('numberedVideo', { number: index + 1 })
}
