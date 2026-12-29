/** 由作品视图推导步骤条和当前唯一的主操作，不含文案与请求。 */
import type { FollowingStep, Position, RunView, ScriptView, StepState } from '@hua/playbooks/types'

/** 步骤条状态：采纳进度加上正在进行的写作。 */
export type StepStatus = StepState | 'writing' | 'review' | 'unknown'

/** 步骤条的一项，序号从 1 开始。 */
export interface StepItem {
  readonly no: number
  readonly title: string
  readonly position: Position
  readonly status: StepStatus
  readonly current: boolean
}

/** 底部工具条的主操作，任何时候只有一个。 */
export type PrimaryAction =
  /** again 表示该步骤已有稿件或候选稿，重写会替换它。 */
  | { readonly kind: 'write', readonly again: boolean }
  | { readonly kind: 'gate', readonly count: number }
  | { readonly kind: 'writing' }
  | { readonly kind: 'check' }
  | { readonly kind: 'candidate' }
  /** following 为同一阶段的下一步。缺前置稿时确认后先去补，阶段末为 `null`。 */
  | { readonly kind: 'confirm', readonly following: FollowingStep | null }
  | { readonly kind: 'amend' }
  | { readonly kind: 'sync' }
  | { readonly kind: 'locate' | 'prerequisite' | 'next-step' | 'next-stage', readonly position: Position }
  | { readonly kind: 'handoff' }
  | { readonly kind: 'none' }

/** 主操作所需、作品视图之外的状态。 */
export interface PrimaryContext {
  /** 本次运行的完整候选稿已经取到。 */
  readonly candidate: boolean
  /** 未确认的手改稿所用依据已过期。 */
  readonly draftStale: boolean
}

/**
 * @param left - 位置。
 * @param right - 位置。
 * @returns 阶段、步骤和集号是否都相同。
 */
export function samePosition(left: Position | undefined, right: Position | undefined): boolean {
  return left?.stageId === right?.stageId && left?.stepId === right?.stepId && left?.episode === right?.episode
}

function runStatus(run: RunView): StepStatus {
  if (run.state === 'awaiting_checkpoint') return 'review'
  return run.state === 'unknown' ? 'unknown' : 'writing'
}

/**
 * @param view - 作品视图。
 * @param focus - 选中的位置，切换期间可能先于视图更新。
 * @returns 该位置所在阶段、所选分集的步骤。
 */
export function stepItems(view: ScriptView, focus: Position = view.focus): readonly StepItem[] {
  const stage = view.method.stages.find(item => item.id === focus.stageId)
  const progress = view.stages.find(item => item.stageId === focus.stageId)
  return (progress?.steps ?? []).map(({ position, state }, index) => ({
    no: index + 1,
    title: stage?.steps.find(step => step.id === position.stepId)?.title ?? position.stepId,
    position,
    status: view.activeRun && samePosition(view.activeRun.position, position) ? runStatus(view.activeRun) : state,
    current: samePosition(position, focus),
  }))
}

/**
 * @param view - 焦点位置的作品视图。
 * @param context - 候选稿与手改稿的读取结果。
 * @returns 作者此刻应做的一件事。
 */
export function primaryAction(view: ScriptView, context: PrimaryContext): PrimaryAction {
  const { focus, activeRun: run, actions, following } = view
  if (run) {
    if (!samePosition(run.position, focus)) return { kind: 'locate', position: run.position }
    if (run.state === 'unknown') return { kind: 'check' }
    if (run.state !== 'awaiting_checkpoint') return { kind: 'writing' }
    if (!actions.includes('adopt')) return { kind: 'write', again: true }
    return context.candidate ? { kind: 'confirm', following } : { kind: 'candidate' }
  }
  if (view.autoWrite?.state === 'running') return { kind: 'writing' }
  if (actions.includes('amend')) return { kind: context.draftStale ? 'sync' : 'amend' }
  if (view.suggestedEpisodeCount !== undefined) return { kind: 'gate', count: view.suggestedEpisodeCount }
  const state = stepItems(view).find(item => item.current)?.status
  if (state === 'done') {
    if (following?.missing) return { kind: 'prerequisite', position: following.missing }
    if (following) return { kind: 'next-step', position: following.position }
    const next = view.stages[view.stages.findIndex(stage => stage.stageId === focus.stageId) + 1]
    if (next) return { kind: 'next-stage', position: next.resume }
    return { kind: actions.includes('handoff') ? 'handoff' : 'none' }
  }
  if (actions.includes('estimate')) return { kind: 'write', again: view.checkpoints.length > 0 }
  const [missing] = view.waiting
  return missing ? { kind: 'prerequisite', position: missing } : { kind: 'none' }
}
