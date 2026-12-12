import type { ShotRow } from './storyboard-join'

/**
 * 分镜表阶段走到了哪一步。这一阶段的产出是一份确认过的分镜表，确认的
 * 动作就是「按分镜表排出视频镜头」，排完就该去第四步生成了——所以这里
 * 只按「有没有排出镜头」分档，而不是按视频有没有生成。
 */
export type StoryboardStageStep =
  | { kind: 'unplanned'; shots: number }
  | { kind: 'partial'; missing: number; shots: number }
  | { kind: 'planned'; shots: number }

export const storyboardStageStep = (rows: readonly ShotRow[]): StoryboardStageStep => {
  const shots = rows.length
  const planned = rows.filter((row) => row.boundNodeId).length
  if (planned === 0) {
    return { kind: 'unplanned', shots }
  }
  return planned < shots
    ? { kind: 'partial', missing: shots - planned, shots }
    : { kind: 'planned', shots }
}

/**
 * 主行动要不要跑一次编排。镜头都排好了就只是过去第四步，不必为了换个
 * 阶段重跑一遍编排——重跑既花钱，也会盖掉手改过的镜头。
 */
export const storyboardStageNeedsPlanning = (step: StoryboardStageStep): boolean =>
  step.kind !== 'planned'
