/** 分集的画布阶段。资产与分镜视频各对应一个托管分区，打开时固定进入，由阶段栏负责切换与返回。 */
import { useState } from 'react'
import type { CanvasSection } from '@hua/contracts'
import type { DocumentScope } from '@hua/documents/types'
import type { CanvasId } from '@hua/ids'
import type { Position, ScriptId } from '@hua/playbooks/types'
import { formatMessage, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

/** 分集阶段对应的分区种类，按工作顺序排列。 */
export const EPISODE_STAGES = ['episode_assets', 'episode_shots'] as const satisfies readonly CanvasSection['kind'][]

/** 打开分集阶段所需的位置。返回工作台时按同一位置恢复。 */
export interface EpisodeStageTarget {
  readonly canvasId: CanvasId
  readonly scope: DocumentScope
  readonly scriptId: ScriptId
  readonly episodeKey: number
  readonly scriptTitle: string
  readonly position: Position & { readonly episode: number }
  readonly kind: CanvasSection['kind']
}

const labels = {
  episode_assets: 'stageAssets',
  episode_shots: 'stageShots',
} as const satisfies Record<CanvasSection['kind'], PlaybooksLocaleKey>

/**
 * 画布可容纳多集，分区标题带集号。
 * @param target - 分集阶段。
 * @param t - 工作台字典。
 * @returns 仅在新建分区时使用的标题。
 */
export function stageSectionTitle({ kind, position }: EpisodeStageTarget, t: TranslateFn): string {
  return formatMessage(t('stageSectionTitle'), { episode: position.episode, stage: t(labels[kind]) })
}

/**
 * @param props - 目标分集、当前阶段和打开操作。
 * @returns 两个阶段按钮。打开失败时在旁边提示，可直接重试。
 */
export function EpisodeStageButtons({ target, active, open, t }: {
  readonly target: Omit<EpisodeStageTarget, 'kind'>
  readonly active?: CanvasSection['kind'] | undefined
  readonly open: (target: EpisodeStageTarget) => Promise<void>
  readonly t: TranslateFn
}) {
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const select = async (kind: CanvasSection['kind']) => {
    setPending(true)
    setFailed(false)
    try {
      await open({ ...target, kind })
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }
  return (
    <>
      <div aria-label={t('stageGroup')} className={styles.segmented} role="group">
        {EPISODE_STAGES.map(kind => (
          <button
            key={kind}
            aria-pressed={active === undefined ? undefined : active === kind}
            className={active === kind ? `${styles.segmentButton} ${styles.segmentButtonActive}` : styles.segmentButton}
            data-episode-stage={kind}
            disabled={pending}
            onClick={() => { if (active !== kind) void select(kind) }}
            type="button"
          >
            {t(labels[kind])}
          </button>
        ))}
      </div>
      {failed && <span className={styles.stageError} role="alert">{t('stageOpenFailed')}</span>}
    </>
  )
}

/**
 * 固定分区内不显示面包屑，由此栏提供退出入口。
 * @param props - 打开当前分区的阶段，以及切换和返回操作。
 * @returns 画布左上角的阶段栏。
 */
export function EpisodeStageBar({ stage, open, back, t }: {
  readonly stage: EpisodeStageTarget
  readonly open: (target: EpisodeStageTarget) => Promise<void>
  readonly back: (stage: EpisodeStageTarget) => void
  readonly t: TranslateFn
}) {
  const { kind, ...target } = stage
  return (
    <nav aria-label={t('stageGroup')} className={`nodrag nowheel nopan ${styles.stageBar}`} data-testid="episode-stage-bar">
      <button className={styles.stageBack} onClick={() => { back(stage) }} type="button">
        <span aria-hidden="true">←</span> {t('stageBack')}
      </button>
      <strong className={styles.stageTitle} title={stage.scriptTitle}>
        {stage.scriptTitle} · {formatMessage(t('episodeNumberLabel'), { episode: stage.position.episode })}
      </strong>
      <EpisodeStageButtons active={kind} open={open} t={t} target={target} />
    </nav>
  )
}
