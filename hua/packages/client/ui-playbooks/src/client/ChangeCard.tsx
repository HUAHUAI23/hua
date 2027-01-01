/** 沿用 mina RevisionMessageCard 的整卡入口，统计和对照共用文档的逐行差异。 */
import { useCallback, useMemo, useState } from 'react'
import { buildVersionDiff, VersionDiffView, type TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { Dialog } from '@hua/ui-kit/client'
import { formatMessage, type TranslateFn } from './locales.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

/** @param props - 当次写作前后的正文和当前决定，打开对照不修改稿件。
 * @returns 对话里的稿件变更入口和只读对照。
 */
export function ChangeCard({ title, before, after, status, t, documentCopy, selection }: {
  readonly title: string
  readonly before: string
  readonly after: string
  readonly status: 'applied' | 'discarded' | undefined
  readonly t: TranslateFn
  readonly documentCopy: DocumentCopy
  readonly selection?: boolean
}) {
  const [visible, show] = useState(false)
  const open = useHandler(() => { show(true) })
  const close = useHandler(() => { show(false) })
  const counts = useMemo(() => {
    const { stats, segments } = buildVersionDiff(before, after)
    return { ...stats, changes: segments.filter(segment => segment.type === 'change').length }
  }, [before, after])
  const summary = formatMessage(t('changeSummary'), { count: counts.changes })
  const label = t(status === 'applied' ? 'changeApplied' : status === 'discarded' ? 'changeDiscarded' : 'viewChanges')
  const copy = useCallback<DocumentCopy>((key, args) => {
    if (key === 'diffHeading') return summary
    if (key === 'diffBeforeHeading') return t('changeBefore')
    if (key === 'diffAfterHeading') return t('changeAfter')
    return documentCopy(key, args)
  }, [t, documentCopy, summary])
  return <>
    <button className={styles.changeCard} onClick={open} type="button" aria-haspopup="dialog"
      data-testid={selection ? 'selection-change' : 'writing-change'}>
      <span className={styles.changeTitle} title={title}>{title}</span>
      <span>{label}</span>
      <span className={styles.cardRow}>
        {selection && <span>{t('suggestionLabel')}</span>}
        <span className={styles.added}>+{counts.added}</span>
        <span className={styles.removed}>−{counts.removed}</span>
        {summary}
      </span>
    </button>
    {visible && <Dialog onClose={close} title={title} description={label} t={t} size="lg" testId="writing-comparison">
      <VersionDiffView beforeContent={before} afterContent={after} baseVersion={0} targetVersion={1} t={copy} />
    </Dialog>}
  </>
}
