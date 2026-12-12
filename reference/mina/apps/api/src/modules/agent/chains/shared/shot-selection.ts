import type { ChatRunConfirmationPart } from '@mina/contracts/modules/chat'
import type { DocumentTarget } from '@mina/contracts/modules/series/story-document'
import type { StoryboardShot } from '@mina/contracts/modules/series/storyboard-protocol'

export function shotSelectionPart(shots: readonly StoryboardShot[], options: {
  documentTarget?: DocumentTarget
  text: string
  locale: string
  chainKey?: ChatRunConfirmationPart['chainKey']
  images?: ChatRunConfirmationPart['confirmImages']
}): ChatRunConfirmationPart {
  const zh = options.locale === 'zh-Hans'
  return {
    type: 'run_confirmation', chainKey: options.chainKey ?? 'production.storyboard_to_video',
    title: zh ? '选择要优化的镜头' : 'Choose shots to revise', selectTargets: true,
    affected: shots.flatMap(shot => shot.shotId ? [{ identityKey: shot.shotId,
      label: `${String(shot.index).padStart(2, '0')}${shot.title ? ` · ${shot.title}` : ''}`,
      summary: shot.body.replace(/\s+/g, ' ').slice(0, 240),
      reason: zh ? '同步更新分镜正文与视频提示词' : 'Update storyboard and video prompt together', handEdited: false, hasOutput: false }] : []),
    ...(options.documentTarget ? { documentTarget: options.documentTarget } : {}),
    ...(options.images?.length ? { confirmImages: options.images } : {}),
    confirmText: options.text.trim() || (zh ? '参考图片优化选中的镜头。' : 'Revise the selected shots using the reference images.'),
    estimatedModelCalls: 0, staleAfterRun: 0, imagelessAssets: [], runIntent: { mode: 'revise' },
  }
}
