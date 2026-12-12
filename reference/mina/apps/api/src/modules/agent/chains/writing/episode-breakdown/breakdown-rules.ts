import type { EpisodeBreakdownEpisode } from '@mina/contracts/modules/series/episode'

import { episodeDurationTarget } from './duration-estimate'

/**
 * Deterministic normalization of a breakdown, whichever way it was
 * produced: episodes are ordered, renumbered contiguously from 1
 * (models leave gaps and duplicates), entries without usable script
 * text are dropped, and every episode ends up with a duration target —
 * the one the user asked for, or the one the page suggests.
 */
export const normalizeBreakdown = (
  episodes: EpisodeBreakdownEpisode[],
  options: { requestedSeconds?: number | undefined; startingEpisodeNumber?: number | undefined } = {},
): EpisodeBreakdownEpisode[] =>
  [...episodes]
    .filter((episode) => (episode.scriptText ?? '').trim().length > 0)
    .sort((a, b) => a.episodeNumber - b.episodeNumber)
    .map((episode, index) => {
      const scriptText = episode.scriptText ?? ''
      return {
        ...episode,
        durationTargetSeconds: episodeDurationTarget({
          requestedSeconds: options.requestedSeconds ?? episode.durationTargetSeconds,
          scriptText,
        }),
        episodeNumber: (options.startingEpisodeNumber ?? 1) + index,
        scriptText,
      }
    })
