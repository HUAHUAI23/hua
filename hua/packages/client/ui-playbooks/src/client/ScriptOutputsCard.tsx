/** 收起稿件后，按当前阅读步骤与分集批次列出可打开的产出。移植自 mina ScriptOutputsCard。 */
import { useQuery } from '@tanstack/react-query'
import { IconDeliverDocRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Position, ScriptView } from '@hua/playbooks/types'
import { episodeLabel, type TranslateFn } from './locales.ts'
import { isWriting } from './liveWriting.ts'
import { samePosition, type StepItem } from './progress.ts'
import type { PlaybooksActions } from './queries.ts'
import styles from './workspace.module.css'

/**
 * @param props - 当前稿件、作品目录读取入口和打开指定位置的操作。
 * @returns 本批已有稿件及正在写的内容。没有产出时隐藏。
 */
export function ScriptOutputsCard({ actions, view, step, t, hasManuscript, version, onOpen }: {
  readonly actions: PlaybooksActions
  readonly view: ScriptView
  readonly step: StepItem
  readonly t: TranslateFn
  readonly hasManuscript: boolean
  readonly version: number | undefined
  readonly onOpen: (position: Position) => void
}) {
  const { stageId, stepId, episode } = view.focus
  const size = view.method.stages.find(stage => stage.id === stageId)?.episodic?.batchSize ?? 1
  const start = episode === null ? 0 : Math.floor((episode - 1) / size) * size
  const batch = episode === null ? [] : view.episodes.slice(start, start + size)
  const history = useQuery({
    queryKey: ['hua', 'playbooks', 'history', view.id, view.revision],
    queryFn: () => actions.readHistory(view.id),
    enabled: batch.length > 1,
  })
  const versions = new Map<number | null, number>()
  if (history.data?.revision === view.revision) {
    for (const { position, records } of history.data.groups) {
      if (position.stageId === stageId && position.stepId === stepId && records[0]) {
        versions.set(position.episode, records[0].version)
      }
    }
  }
  const rows = (episode === null ? [null] : batch).map(spec => {
    const position = { stageId, stepId, episode: spec?.episode ?? null }
    const current = samePosition(position, view.focus)
    const run = samePosition(position, view.activeRun?.position) ? view.activeRun : null
    const saved = current ? version : versions.get(position.episode)
    const meta = run?.state === 'awaiting_checkpoint' ? t('writingCandidate')
      : isWriting(run) ? t('episodeStateWriting')
      : current && view.unfinished && !saved ? t('incomplete')
      : saved !== undefined ? `v${saved}` : undefined
    if (!meta || (current && !hasManuscript)) return null
    const title = spec ? `${episodeLabel(t, spec)} · ${step.title}` : step.title
    return (
      <button aria-current={current || undefined} key={position.episode ?? 'series'} type="button"
        title={title} onClick={() => { onOpen(position) }}>
        <IconDeliverDocRegular aria-hidden="true" size={14} />
        <span>{title}</span>
        <small>{meta}</small>
      </button>
    )
  })
  if (!rows.some(Boolean) && !history.isError) return null
  return (
    <aside aria-label={t('stageOutputs')} className={styles.outputs}>
      <h3>{t('stageOutputs')}</h3>
      <div>
        {rows}
        {history.isError && <button type="button" onClick={() => { void history.refetch() }}>{t('detailError')} · {t('retry')}</button>}
      </div>
    </aside>
  )
}
