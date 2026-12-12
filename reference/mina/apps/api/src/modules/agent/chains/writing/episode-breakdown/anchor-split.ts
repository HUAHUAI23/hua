import type { EpisodeBreakdownEpisode } from '@mina/contracts/modules/series/episode'

/**
 * Turns model-proposed cut points into episode text by slicing the
 * source. The model returns the first line of each episode, never the
 * episodes themselves — a feature-length script cannot survive a round
 * trip through a model's output budget, and a slice is exact where a
 * re-emission drifts.
 *
 */
export const sliceEpisodesAtAnchors = (
  source: string,
  episodes: EpisodeBreakdownEpisode[],
): EpisodeBreakdownEpisode[] => {
  const offsets: number[] = []
  let normalized = ''
  for (let index = 0; index < source.length; index++) {
    const character = source[index]!
    if (!/\s/u.test(character)) { normalized += character; offsets.push(index) }
  }
  const located: Array<{ episode: EpisodeBreakdownEpisode; start: number }> = []
  let searchFrom = 0
  for (const episode of episodes) {
    const anchor = episode.startsWith?.replace(/\s/gu, '')
    if (!anchor) throw new Error(`EPISODE_BOUNDARY_MISSING:${episode.episodeNumber}`)
    const index = normalized.indexOf(anchor, searchFrom)
    if (index < 0) throw new Error(`EPISODE_BOUNDARY_NOT_FOUND:${episode.episodeNumber}`)
    if (normalized.indexOf(anchor, index + 1) >= 0) throw new Error(`EPISODE_BOUNDARY_AMBIGUOUS:${episode.episodeNumber}`)
    located.push({ episode, start: offsets[index]! })
    searchFrom = index + anchor.length
  }
  if (located.length === 0) {
    return []
  }
  return located.map((entry, index) => {
    // The first episode absorbs anything before its anchor so a title
    // page or logline is never dropped.
    const start = index === 0 ? 0 : entry.start
    const end = located[index + 1]?.start ?? source.length
    const { startsWith: _startsWith, ...rest } = entry.episode
    return {
      ...rest,
      episodeNumber: index + 1,
      scriptText: source.slice(start, end),
    }
  })
}
