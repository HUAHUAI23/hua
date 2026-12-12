import type { MinaLocale } from '@mina/i18n'

import type { MarkerSplitSegment } from './episode-markers'

/** Characters the per-episode excerpts may occupy together in one prompt. */
export const ANALYSIS_DIGEST_BUDGET_CHARS = 12_000
/** Below this an excerpt says too little to title or summarize an episode. */
const MIN_EXCERPT_CHARS = 160
/** Head carries the setup, tail carries where the episode lands. */
const HEAD_SHARE = 0.6

const excerpt = (text: string, allowance: number): string => {
  const body = text.trim()
  if (body.length <= allowance) {
    return body
  }
  const head = Math.max(Math.round(allowance * HEAD_SHARE), 1)
  const tail = Math.max(allowance - head, 0)
  return tail > 0
    ? `${body.slice(0, head).trimEnd()}\n……\n${body.slice(-tail).trimStart()}`
    : body.slice(0, head).trimEnd()
}

/**
 * What the model needs in order to title and summarize episodes whose
 * cut points are already known.
 *
 * When the script carries its own episode markers the cuts are exact
 * and free, and the only thing left to ask for is a title and a
 * synopsis each. Sending the whole batch for that made the request grow
 * with the script, so a long batch could not be broken down at all —
 * for an answer that is one line per episode.
 *
 * Each episode contributes its head and its tail rather than a single
 * opening slice: a synopsis needs where the episode starts and where it
 * lands, and the middle is the part it can afford to lose. The budget
 * is shared out across however many episodes there are, so the result
 * is bounded by the budget alone — not by the length of the batch or
 * the number of episodes in it.
 */
export const episodeAnalysisDigest = (
  episodes: readonly MarkerSplitSegment[],
  locale: MinaLocale,
  budget = ANALYSIS_DIGEST_BUDGET_CHARS,
): string => {
  const zh = locale === 'zh-Hans'
  const allowance = Math.max(Math.floor(budget / Math.max(episodes.length, 1)), MIN_EXCERPT_CHARS)
  return [
    zh
      ? '## 当前剧本批次（逐集摘录）\n集边界已由剧本自带的集号确定，无需推断。下面每一集给出开头与结尾片段，用于写标题和梗概；中间省略处以「……」标出。'
      : '## Current script batch (per-episode excerpts)\nEpisode boundaries come from the script\'s own markers and need no inference. Each episode below gives its opening and closing fragment for titling and synopsis; an omitted middle is marked with "……".',
    ...episodes.map((episode) => [
      `### ${zh ? '第' : 'Episode '}${episode.episodeNumber}${zh ? '集' : ''} ${episode.title}`,
      excerpt(episode.scriptText, allowance),
    ].join('\n')),
  ].join('\n\n')
}
