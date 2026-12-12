/**
 * 分集阶段的「我在哪、下一步去哪」投影（docs/design/script-episode-serial §5）。
 *
 * 分集阶段逐集推进：游标通常只停在一集上（存量的多集批次按集顺序走完）。
 * 这里把游标与每集的采用情况翻译成可直接渲染的分集条：哪些集已采用、哪些
 * 自动采用待审、哪一集正在写或等确认、哪些需要同步。
 */
import type { ScriptStageRunStatus } from '@mina/contracts/modules/screenwriting'

export type EpisodeProgressState = 'adopted' | 'review' | 'writing' | 'confirm' | 'pending'

export interface EpisodeScopeEntry {
  number: number
  state: EpisodeProgressState
  /** An adopted episode whose basis changed upstream. */
  stale: boolean
}

export interface EpisodeScope {
  /** Episodes adopted, auto-adopted included. */
  completedEpisodes: number
  /** The cursor: usually one episode; a legacy batch spans several. */
  current?: { from: number; to: number }
  /** How many episodes auto-write offers by default: the method's batch size. */
  defaultRun: number
  episodes: EpisodeScopeEntry[]
  totalEpisodes: number
}

export const buildEpisodeScope = (input: {
  /** Present exactly when the stage advances by episode; it is the default auto-write count. */
  batchSize?: number | undefined
  cursorFrom?: number | undefined
  cursorTo?: number | undefined
  status?: ScriptStageRunStatus | undefined
  totalEpisodes?: number | undefined
  /** Episode numbers whose deliverable is adopted, awaits review, or is stale. */
  adopted?: ReadonlySet<number> | undefined
  review?: ReadonlySet<number> | undefined
  stale?: ReadonlySet<number> | undefined
}): EpisodeScope | undefined => {
  if (!input.batchSize) return undefined
  const totalEpisodes = input.totalEpisodes ?? 0
  if (totalEpisodes < 1) return undefined
  const stageDone = input.status === 'stage_done'
  const needsRebase = input.status === 'needs_rebase'
  const from = stageDone || needsRebase || input.status === 'idle' ? undefined : input.cursorFrom
  const current = from ? { from, to: Math.max(from, input.cursorTo ?? from) } : undefined
  const awaiting = input.status === 'awaiting_checkpoint' || input.status === 'blocked'
  const episodes = Array.from({ length: totalEpisodes }, (_, index): EpisodeScopeEntry => {
    const number = index + 1
    const inCursor = Boolean(current && number >= current.from && number <= current.to)
    const adopted = !needsRebase && (stageDone || Boolean(input.adopted?.has(number)) || Boolean(current && number < current.from))
    const state: EpisodeProgressState = inCursor ? (awaiting ? 'confirm' : 'writing')
      : adopted ? (input.review?.has(number) ? 'review' : 'adopted') : 'pending'
    return { number, state, stale: !inCursor && adopted && Boolean(input.stale?.has(number)) }
  })
  return {
    completedEpisodes: episodes.filter(item => item.state === 'adopted' || item.state === 'review').length,
    ...(current ? { current } : {}),
    defaultRun: Math.max(1, Math.floor(input.batchSize)),
    episodes,
    totalEpisodes,
  }
}

export const episodeProgressState = (scope: EpisodeScope, episode: number): EpisodeProgressState =>
  scope.episodes[episode - 1]?.state ?? 'pending'

/** 进度条的两段：已采用的集，以及游标上的这一集。 */
export const episodeScopeMeter = (scope: EpisodeScope): { completed: number; current: number } => {
  const total = Math.max(1, scope.totalEpisodes)
  const current = scope.current ? scope.current.to - scope.current.from + 1 : 0
  return {
    completed: Math.round((scope.completedEpisodes / total) * 100),
    current: Math.round((current / total) * 100),
  }
}

/**
 * Auto-write's reach for a requested count: it writes from the cursor episode,
 * which also counts, and never past the last episode. `generations` counts one
 * model call per remaining step of the cursor episode and every step after it.
 */
export const autoWriteReach = (input: { count: number; cursorFrom: number; step: number; totalEpisodes: number; totalSteps: number }) => {
  const toEpisode = Math.min(input.totalEpisodes, input.cursorFrom + Math.max(1, input.count) - 1)
  const episodes = toEpisode - input.cursorFrom + 1
  return { toEpisode, generations: Math.max(0, input.totalSteps - input.step + 1) + (episodes - 1) * input.totalSteps }
}
