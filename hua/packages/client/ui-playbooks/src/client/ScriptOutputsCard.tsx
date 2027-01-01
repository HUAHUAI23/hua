/** 收起稿件后，按当前阅读步骤与分集批次列出可打开的产出。移植自 mina ScriptOutputsCard。 */
import { useQueries } from '@tanstack/react-query'
import { IconDeliverDocRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Position, ScriptView } from '@hua/playbooks/types'
import { episodeLabel, formatMessage, type TranslateFn } from './locales.ts'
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
  const entries = (episode === null ? [null] : batch).map(spec => {
    const position = { stageId, stepId, episode: spec?.episode ?? null }
    const current = samePosition(position, view.focus)
    const run = samePosition(position, view.activeRun?.position) ? view.activeRun : null
    const runLabel = run?.state === 'awaiting_checkpoint' ? t('writingCandidate')
      : isWriting(run) ? t('episodeStateWriting') : undefined
    return { spec, position, current, runLabel }
  })
  const drafts = useQueries({
    queries: entries.map(({ spec, position, current, runLabel }) => {
      const key = spec && view.episodeKeys[spec.episode - 1]
      return {
        queryKey: ['hua', 'playbooks', 'output', view.id, view.revision, position, key],
        enabled: !current && runLabel === undefined,
        // 直接修改文档不会更新作品修订号，与正文面板一样定期重读。
        refetchInterval: 10_000,
        queryFn: async () => {
          const other = await actions.readScript(view.id, position)
          const saved = other.checkpoints.at(-1)
          return {
            adopted: saved?.version,
            version: saved && (await actions.readDraft(saved.documentId)).version,
            unfinished: !!other.unfinished,
          }
        },
      }
    }),
  })
  const errors = drafts.filter(draft => draft.isEnabled && draft.isError)
  const rows = entries.map(({ spec, position, current, runLabel }, index) => {
    const draft = current ? { adopted: view.checkpoints.at(-1)?.version, version, unfinished: !!view.unfinished }
      : drafts[index]?.data
    const meta = runLabel ?? (draft?.version === undefined ? (draft?.unfinished ? t('incomplete') : undefined)
      : draft.version === draft.adopted ? `v${draft.version}`
      : formatMessage(t('pendingDraft'), { version: draft.version }))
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
  if (!rows.some(Boolean) && !errors.length) return null
  return (
    <aside aria-label={t('stageOutputs')} className={styles.outputs}>
      <h3>{t('stageOutputs')}</h3>
      <div>
        {rows}
        {errors.length > 0 && <button type="button" onClick={() => { for (const error of errors) void error.refetch() }}>{t('detailError')} · {t('retry')}</button>}
      </div>
    </aside>
  )
}
