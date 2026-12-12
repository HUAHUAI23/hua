import type { EpisodeWithFacts } from '@mina/contracts/modules/series/episode'
import type { CanvasSection } from '@mina/contracts/modules/canvas'

/**
 * The four pipeline stages of one episode. Stage state is never
 * stored: it is derived from existence facts (documents, asset
 * membership) plus canvas run facts, so nothing can go stale.
 */
export type EpisodeStage = 'script' | 'assets' | 'storyboard' | 'cut'

export const EPISODE_STAGES: readonly EpisodeStage[] = ['script', 'assets', 'storyboard', 'cut']

export const episodeSectionKind = (stage: EpisodeStage): CanvasSection['kind'] | undefined => {
  if (stage === 'assets') return 'episode_assets'
  if (stage === 'cut') return 'episode_shots'
  return undefined
}

export interface EpisodeStageFacts extends Pick<EpisodeWithFacts, 'assetCount' | 'hasScript' | 'hasStoryboard'> {
  /** Shots bound on the episode canvas, when the canvas is mounted. */
  boundShotCount?: number
  /** Bound shots whose latest task succeeded. */
  completedShotCount?: number
}

export type EpisodeStageState = 'done' | 'active' | 'todo'

/**
 * Stage progression is strictly ordered: the first unfinished stage is
 * the active one, everything before it is done, everything after is
 * todo. That is what the timeline's four dots read.
 */
export const episodeStageStates = (
  facts: EpisodeStageFacts,
): Record<EpisodeStage, EpisodeStageState> => {
  const done: Record<EpisodeStage, boolean> = {
    assets: facts.assetCount > 0,
    cut: Boolean(
      facts.boundShotCount &&
      facts.completedShotCount !== undefined &&
      facts.completedShotCount >= facts.boundShotCount,
    ),
    script: facts.hasScript,
    storyboard: facts.hasStoryboard,
  }
  const firstUnfinished = EPISODE_STAGES.find((stage) => !done[stage])
  return Object.fromEntries(EPISODE_STAGES.map((stage) => [
    stage,
    done[stage] ? 'done' : stage === firstUnfinished ? 'active' : 'todo',
  ])) as Record<EpisodeStage, EpisodeStageState>
}

/** 分集列表展示的待办阶段；页面默认入口始终为剧本。 */
export const initialEpisodeStage = (facts: EpisodeStageFacts): EpisodeStage =>
  EPISODE_STAGES.find((stage) => episodeStageStates(facts)[stage] !== 'done') ?? 'cut'

/** Ratio of finished stages, for the timeline card's progress read. */
export const episodeProgress = (facts: EpisodeStageFacts): number => {
  const states = episodeStageStates(facts)
  return EPISODE_STAGES.filter((stage) => states[stage] === 'done').length / EPISODE_STAGES.length
}
