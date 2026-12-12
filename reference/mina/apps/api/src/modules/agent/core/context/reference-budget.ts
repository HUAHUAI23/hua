import type { MinaLocale } from '@mina/i18n'

export interface ReferenceBudget {
  maxAudios: number
  maxImages: number
  maxVideos: number
}

/**
 * Tells the model how many references this run can actually bind.
 *
 * Without it the model writes as many `@refs` as the prose wants and the
 * compiler truncates the excess by the order they appear, which drops
 * whichever ref happened to be written last rather than whichever
 * matters least. Stated up front, the budget becomes a creative
 * constraint the model can spend deliberately — keeping the identity
 * anchors for a six-character shot and letting an incidental prop go.
 *
 * The numbers are runtime facts about the configured model, so they are
 * injected as context beside the manifest. How to spend the budget when
 * a shot wants more than it has is creative judgment, and lives in the
 * chain's pluggable modules.
 */
export const referenceBudgetText = (budget: ReferenceBudget, locale: MinaLocale = 'en'): string =>
  locale === 'zh-Hans'
    ? [
        '## 参考素材预算',
        `本镜最多能绑定 ${budget.maxImages} 个图像引用、${budget.maxAudios} 个音频引用、${budget.maxVideos} 个视频引用。`,
        '超出的引用会被丢弃，且丢弃顺序按它们在正文里出现的先后，不看重要性。需要的引用超过预算时，自己决定留哪些，不要交给截断。',
      ].join('\n')
    : [
        '## Reference budget',
        `This shot can bind at most ${budget.maxImages} image references, ${budget.maxAudios} audio references, and ${budget.maxVideos} video references.`,
        'References beyond the budget are dropped in the order they appear in the prose, not by importance. When a shot wants more than it has, decide what to keep yourself rather than leaving it to truncation.',
      ].join('\n')
