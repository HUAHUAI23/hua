import type { EpisodeStage, EpisodeStageState } from '../domain/episode-stage'
import { EPISODE_STAGES } from '../domain/episode-stage'
import { useMessages } from '../../../app/i18n-provider'

// A track, not four loose dots: the stages are a sequence, and a
// segmented bar says how far along an episode is at a glance in a way
// four identical circles never do.
const segmentClassName: Record<EpisodeStageState, string> = {
  active: 'h-1.5 flex-1 rounded-full bg-primary',
  done: 'h-1.5 flex-1 rounded-full bg-success',
  todo: 'h-1.5 flex-1 rounded-full bg-surface-container-highest',
}

interface StageDotsProps {
  states: Record<EpisodeStage, EpisodeStageState>
}

/** The four-stage read on an episode row: script, assets, shots, cut. */
export function StageDots({ states }: StageDotsProps) {
  const m = useMessages()
  const stageLabel: Record<EpisodeStage, string> = {
    assets: m.series_studio_episode_tab_assets(),
    cut: m.series_studio_episode_tab_video(),
    script: m.series_studio_episode_tab_script(),
    storyboard: m.series_studio_episode_tab_storyboard(),
  }
  const stateLabel: Record<EpisodeStageState, string> = {
    active: m.series_studio_stage_state_active(),
    done: m.series_studio_stage_state_done(),
    todo: m.series_studio_stage_state_todo(),
  }
  return (
    <div className="flex w-full min-w-16 items-center gap-1">
      {EPISODE_STAGES.map((stage) => (
        <span
          aria-label={`${stageLabel[stage]}: ${stateLabel[states[stage]]}`}
          className={segmentClassName[states[stage]]}
          key={stage}
          title={`${stageLabel[stage]}: ${stateLabel[states[stage]]}`}
        />
      ))}
    </div>
  )
}
