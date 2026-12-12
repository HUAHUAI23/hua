import * as uiMessages from '@mina/i18n/messages'
/**
 * 人物卡的状态语言。
 *
 * 后端有三种事实：作者保存过的设定、AI 从稿件整理的候选、以及来源已经变化
 * 因此不再作为创作参考的旧卡。界面此前把三者渲染成同样的灰色小字，作者无法
 * 一眼看出哪几张需要自己处理。这里把状态收敛成四个名字，并按「要不要你动手」
 * 分组。
 */
import type { CheckLocale } from './check-presentation'

export type CastAttention = 'stale' | 'needs_check' | 'author' | 'draft'
export type CastGroup = 'attention' | 'author' | 'draft'

export interface CastEntryLike {
  id: string
  name: string
  sourceChanged?: boolean | undefined
  status: string
  uncertainty?: string | null | undefined
}

export const castAttention = (entry: CastEntryLike): CastAttention =>
  entry.sourceChanged ? 'stale'
    : entry.status === 'accepted' ? 'author'
      : entry.uncertainty ? 'needs_check'
        : 'draft'

export const castGroupOf = (attention: CastAttention): CastGroup =>
  attention === 'stale' || attention === 'needs_check' ? 'attention' : attention === 'author' ? 'author' : 'draft'

export const castAttentionLabel = (attention: CastAttention, locale: CheckLocale): string => {
  if (attention === 'stale') return uiMessages.ui_out_of_date({}, { locale })
  if (attention === 'needs_check') return uiMessages.ui_check_identity({}, { locale })
  if (attention === 'author') return uiMessages.ui_yours({}, { locale })
  return uiMessages.ui_from_drafts({}, { locale })
}

export const castGroupLabel = (group: CastGroup, locale: CheckLocale): string => {
  if (group === 'attention') return uiMessages.ui_needs_your_attention({}, { locale })
  if (group === 'author') return uiMessages.ui_your_definitions({}, { locale })
  return uiMessages.ui_collected_from_drafts({}, { locale })
}

const groupOrder: readonly CastGroup[] = ['attention', 'author', 'draft']

/**
 * 需要处理的排在最前，其余保持原顺序。选中项按 id 跟随，位置变化不会丢失选择。
 */
export const groupCastEntries = <T extends CastEntryLike>(entries: readonly T[]): Array<{ group: CastGroup; items: T[] }> =>
  groupOrder
    .map((group) => ({ group, items: entries.filter((entry) => castGroupOf(castAttention(entry)) === group) }))
    .filter((section) => section.items.length > 0)

/** 顶部只报一个数字：还有几张卡需要作者确认。 */
export const castAttentionCount = (entries: readonly CastEntryLike[]): number =>
  entries.filter((entry) => castGroupOf(castAttention(entry)) === 'attention').length
