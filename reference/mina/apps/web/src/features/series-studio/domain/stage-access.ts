/**
 * Stage access follows saved scripts, real episode workspaces and the project style.
 * Model defaults gate nothing and are needed by nothing upstream, so that stage is
 * always open: a producer can settle them before importing a single page.
 */
export type StudioStage = 'script' | 'models' | 'style' | 'episodes'
export interface StudioStageReadiness {
  hasFirstBatch: boolean
  episodeCount: number
  styleBound: boolean
}
export const isStudioStageOpen = (stage: StudioStage, readiness: StudioStageReadiness): boolean => {
  if (stage === 'script' || stage === 'models') return true
  if (stage === 'style') return readiness.hasFirstBatch && readiness.episodeCount > 0
  return readiness.hasFirstBatch && readiness.episodeCount > 0 && readiness.styleBound
}
export const fallbackStudioStage = (readiness: StudioStageReadiness): StudioStage =>
  isStudioStageOpen('episodes', readiness) ? 'episodes' : isStudioStageOpen('style', readiness) ? 'style' : 'script'
/** Completion leaves its results visible; navigation is an explicit next action. */
export const stageAfterBreakdown = (_readiness: StudioStageReadiness): StudioStage => 'script'
