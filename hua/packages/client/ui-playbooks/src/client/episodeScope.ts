/**
 * 分集阶段的集范围与连写进度投影，移植自 mina `features/screenwriting/domain/episode-scope.ts`。
 */
import { autoWriteAmount, type AutoWriteQuote, type AutoWriteView, type Position, type ScriptView, type StageId } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'

/** 分集阶段整体的推进状态。 */
export type EpisodeScopeStatus =
  | 'idle'
  | 'in_progress'
  | 'running'
  | 'awaiting_checkpoint'
  | 'blocked'
  | 'stage_done'
  | 'needs_rebase'

/** 单集在分集条与网格中的状态。 */
export type EpisodeProgressState = 'adopted' | 'review' | 'writing' | 'confirm' | 'pending'

/** 分集网格中单集的投影项。 */
export interface EpisodeScopeEntry {
  readonly number: number
  readonly state: EpisodeProgressState
  /** 已采用但上游依据更新、需重新同步的分集。 */
  readonly stale: boolean
}

/** 分集阶段整体进度、当前游标与默认连写批大小。 */
export interface EpisodeScope {
  /** 已采用（含自动采用）的集数。 */
  readonly completedEpisodes: number
  /** 当前游标集范围。阶段尚未开启或全部完成时省略。 */
  readonly current?: { readonly from: number; readonly to: number }
  /** 方法建议的单次默认连写集数。 */
  readonly defaultRun: number
  readonly episodes: readonly EpisodeScopeEntry[]
  readonly totalEpisodes: number
}

/** 结合作品视图推导出的分集选择器完整模型。 */
export interface StageEpisodeScope {
  readonly scope: EpisodeScope
  readonly step: number
  readonly totalSteps: number
  /** `episodic.follows` 指向的上游阶段中尚未定稿的分集。 */
  readonly waiting?: {
    readonly stageId: StageId
    readonly title: string
    readonly episodes: ReadonlySet<number>
    readonly firstPosition?: Position
  }
}

/**
 * 将阶段游标与各集采纳状态投影为分集范围视图。
 * @param input - 批大小、游标、阶段状态及各集采纳/待审/过期集合。
 * @returns 非分集阶段或尚无分集时返回 `undefined`。
 */
export function buildEpisodeScope(input: {
  readonly batchSize?: number | undefined
  readonly cursorFrom?: number | undefined
  readonly cursorTo?: number | undefined
  readonly status?: EpisodeScopeStatus | undefined
  readonly totalEpisodes?: number | undefined
  readonly adopted?: ReadonlySet<number> | undefined
  readonly review?: ReadonlySet<number> | undefined
  readonly stale?: ReadonlySet<number> | undefined
}): EpisodeScope | undefined {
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
    const isAdopted = !needsRebase && (
      stageDone
      || (input.adopted ? input.adopted.has(number) : Boolean(current && number < current.from))
    )
    const state: EpisodeProgressState = inCursor
      ? (awaiting ? 'confirm' : 'writing')
      : isAdopted
        ? (input.review?.has(number) ? 'review' : 'adopted')
        : 'pending'
    return { number, state, stale: !inCursor && isAdopted && Boolean(input.stale?.has(number)) }
  })
  return {
    completedEpisodes: episodes.filter(item => item.state === 'adopted' || item.state === 'review').length,
    ...(current ? { current } : {}),
    defaultRun: Math.max(1, Math.floor(input.batchSize)),
    episodes,
    totalEpisodes,
  }
}

/**
 * 读取指定集号在投影中的状态。
 * @param scope - 分集投影。
 * @param episode - 从 1 开始的集号。
 * @returns 该集的状态，越界时为 `'pending'`。
 */
export function episodeProgressState(scope: EpisodeScope, episode: number): EpisodeProgressState {
  return scope.episodes[episode - 1]?.state ?? 'pending'
}

/**
 * 计算进度条两段百分比：已完成分集与当前游标分集。
 * @param scope - 分集投影。
 * @returns 已完成与当前游标的整数百分比。
 */
export function episodeScopeMeter(scope: EpisodeScope): { readonly completed: number; readonly current: number } {
  const total = Math.max(1, scope.totalEpisodes)
  const current = scope.current ? scope.current.to - scope.current.from + 1 : 0
  return {
    completed: Math.round((scope.completedEpisodes / total) * 100),
    current: Math.round((current / total) * 100),
  }
}

/**
 * 计算从当前游标集起连写 `count` 集所覆盖的终点集号与预计步骤生成次数。
 * @param input - 请求连写集数、游标起点、当前步骤序号、总集数和每集总步数。
 * @returns 截断至总集数的终点集号与总生成步数。
 */
export function autoWriteReach(input: {
  readonly count: number
  readonly cursorFrom: number
  readonly step: number
  readonly totalEpisodes: number
  readonly totalSteps: number
}): { readonly toEpisode: number; readonly generations: number } {
  const toEpisode = Math.min(input.totalEpisodes, input.cursorFrom + Math.max(1, input.count) - 1)
  const episodes = toEpisode - input.cursorFrom + 1
  return {
    toEpisode,
    generations: Math.max(0, input.totalSteps - input.step + 1) + (episodes - 1) * input.totalSteps,
  }
}

/**
 * 从作品视图推导指定分集阶段的集范围、游标和上游跟随缺口。
 * @param view - 当前作品视图。
 * @param stageId - 目标阶段标识。
 * @returns 分集范围模型；全剧阶段或尚未确认集数时返回 `undefined`。
 */
export function deriveStageEpisodeScope(view: ScriptView, stageId: StageId): StageEpisodeScope | undefined {
  const stage = view.method.stages.find(item => item.id === stageId)
  const progress = view.stages.find(item => item.stageId === stageId)
  if (!stage?.episodic || !progress || view.episodes.length === 0) return undefined

  const adopted = new Set<number>()
  const stale = new Set<number>()
  const episodeStates = progress.episodes ?? []
  for (let index = 0; index < view.episodes.length; index += 1) {
    const ep = index + 1
    const epState = episodeStates[index]
    if (epState === 'done') adopted.add(ep)
    else if (epState === 'redo') {
      adopted.add(ep)
      stale.add(ep)
    }
  }

  let waiting: StageEpisodeScope['waiting']
  if (stage.episodic.follows) {
    const upstreamStage = view.method.stages.find(item => item.id === stage.episodic?.follows)
    const upstreamProgress = view.stages.find(item => item.stageId === stage.episodic?.follows)
    if (upstreamStage && upstreamProgress) {
      const missing = new Set<number>()
      let firstMissingEp: number | undefined
      for (let index = 0; index < view.episodes.length; index += 1) {
        if (upstreamProgress.episodes?.[index] !== 'done') {
          const ep = index + 1
          missing.add(ep)
          if (firstMissingEp === undefined) firstMissingEp = ep
        }
      }
      if (missing.size > 0) {
        const resumeStepId = upstreamStage.episodic?.resumeStep ?? upstreamStage.steps[0]?.id
        waiting = {
          stageId: upstreamStage.id,
          title: upstreamStage.title,
          episodes: missing,
          ...(firstMissingEp !== undefined && resumeStepId
            ? { firstPosition: { stageId: upstreamStage.id, stepId: resumeStepId, episode: firstMissingEp } }
            : {}),
        }
      }
    }
  }

  const totalSteps = Math.max(1, stage.steps.length)
  const stepIndexOf = (stepId: string | undefined) => {
    const found = stage.steps.findIndex(item => item.id === stepId)
    return found >= 0 ? found + 1 : 1
  }

  let status: EpisodeScopeStatus
  let cursorFrom: number | undefined
  let step = 1

  if (view.activeRun && view.activeRun.position.stageId === stageId && view.activeRun.position.episode !== null) {
    cursorFrom = view.activeRun.position.episode
    status = view.activeRun.state === 'awaiting_checkpoint' || view.activeRun.state === 'unknown'
      ? 'awaiting_checkpoint'
      : 'running'
    step = stepIndexOf(view.activeRun.position.stepId)
  } else if (view.autoWrite && view.autoWrite.stageId === stageId && view.autoWrite.position.episode !== null) {
    cursorFrom = view.autoWrite.position.episode
    status = view.autoWrite.state === 'running' ? 'running' : 'blocked'
    step = stepIndexOf(view.autoWrite.position.stepId)
  } else if (progress.locked) {
    status = 'idle'
  } else if (episodeStates.length === view.episodes.length && episodeStates.every(item => item === 'done')) {
    status = 'stage_done'
    step = totalSteps
  } else {
    cursorFrom = progress.resume.episode ?? 1
    status = 'awaiting_checkpoint'
    step = stepIndexOf(progress.resume.stepId)
  }

  const scope = buildEpisodeScope({
    batchSize: stage.episodic.batchSize,
    cursorFrom,
    status,
    totalEpisodes: view.episodes.length,
    adopted,
    stale,
  })
  if (!scope) return undefined
  return {
    scope,
    step,
    totalSteps,
    ...(waiting ? { waiting } : {}),
  }
}

/**
 * 将连写报价格式化为界面可读的预计费用文案，缺价时返回「未设单价」而非字面量 `UNPRICED` 或「免费」。
 * @param quote - Host 返回的分集连写报价。
 * @param t - 工作台字典函数。
 * @returns 本地化后的预计费用短语。
 */
export function formatAutoWriteCost(quote: AutoWriteQuote, t: TranslateFn): string {
  const items = quote.ceilings?.length ? quote.ceilings : [quote.ceiling]
  const parts = items.map(item => {
    if (item.currency === 'UNPRICED') return t('autoWriteUnpriced')
    const { cost, small } = autoWriteAmount(item)
    return formatMessage(t(small ? 'autoWriteSmallCost' : 'autoWriteCost'), { cost })
  })
  if (quote.ceilings?.length && items.reduce((sum, item) => sum + (item.metrics.steps ?? 0), 0) < quote.stepCount) {
    parts.push(t('autoWriteUnpriced'))
  }
  return parts.join(' + ')
}

/**
 * @param auto - 当前连写范围与已完成步数。
 * @param episode - 当前集号。
 * @param t - 界面译文。
 * @returns 连写的集范围、当前位置与步数进度。
 */
export function autoWriteProgress(auto: AutoWriteView, episode: number, t: TranslateFn): string {
  const total = Math.max(1, auto.totalSteps)
  return formatMessage(t('autoWriteRunning'), {
    from: auto.fromEpisode, to: auto.toEpisode, episode, completed: Math.min(auto.completedSteps + 1, total), total,
  })
}
