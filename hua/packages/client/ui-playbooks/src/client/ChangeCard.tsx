/** 沿用 mina RevisionMessageCard 的整卡入口，统计和对照共用文档的逐行差异。 */
import { useMemo, useRef, useState } from 'react'
import { buildVersionDiff, contextWindowItems, type SplitDiffRow, type VersionDiffModel, type TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { passageChanges, type DraftChange } from '@hua/playbooks/types'
import { Button, Dialog } from '@hua/ui-kit/client'
import { formatMessage, type TranslateFn } from './locales.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

/** @param props - 当次写作前后的正文和当前决定，打开对照不修改稿件。
 * @returns 对话里的稿件变更入口和只读对照。
 */
export function ChangeCard({ title, before, after, status, t, documentCopy, selection, version, target = version + 1 }: {
  readonly title: string
  readonly before: string
  readonly after: string
  readonly status: 'applied' | 'discarded' | undefined
  readonly t: TranslateFn
  readonly documentCopy: DocumentCopy
  readonly selection?: boolean
  readonly version: number
  readonly target?: number
}) {
  const [visible, show] = useState(false)
  const open = useHandler(() => { show(true) })
  const close = useHandler(() => { show(false) })
  const diff = useMemo(() => buildVersionDiff(before, after), [before, after])
  const count = diff.segments.filter(segment => segment.type === 'change').length
  const summary = formatMessage(t('changeSummary'), { count })
  const label = t(status === 'applied' ? 'changeApplied' : status === 'discarded' ? 'changeDiscarded' : 'viewChanges')
  return <>
    <button className={styles.changeCard} onClick={open} type="button" aria-haspopup="dialog"
      data-testid={selection ? 'selection-change' : 'writing-change'}>
      <span className={styles.changeTitle} title={title}>{title}</span>
      <span>{status === 'applied' && !selection && <>v{target} · </>}{label}</span>
      <span className={styles.cardRow}>
        {selection && <span>{t('suggestionLabel')}</span>}
        <span className={styles.added}>+{diff.stats.added}</span>
        <span className={styles.removed}>−{diff.stats.removed}</span>
        {summary}
      </span>
    </button>
    {visible && <Dialog onClose={close} title={title} description={`v${String(version)} → v${String(target)}`} t={t} size="lg" testId="writing-comparison">
      <Comparison diff={diff} count={count} t={t} documentCopy={documentCopy} />
    </Dialog>}
  </>
}

function highlight(text: string, edits: readonly DraftChange[], before: boolean) {
  let offset = 0
  const parts = edits.map(edit => {
    const start = before ? edit.beforeStart : edit.afterStart
    const changed = before ? edit.beforeText : edit.afterText
    const same = text.slice(offset, start)
    offset = start + changed.length
    return <span key={start}>{same}{changed && <mark>{changed}</mark>}</span>
  })
  return <>{parts}{text.slice(offset)}</>
}

function Line({ row }: { row: SplitDiffRow }) {
  const { before, after, kind } = row
  const edits = kind === 'changed' && before && after ? passageChanges(before.text, after.text, 'highlight') : []
  return <div className={styles.compareRow} data-diff-kind={kind}>
    {before && <div className={styles.compareBefore}>
      <span>{before.number}</span><span>{highlight(before.text, edits, true)}</span>
    </div>}
    {after && <div className={styles.compareAfter}>
      <span>{after.number}</span><span>{highlight(after.text, edits, false)}</span>
    </div>}
  </div>
}

/** @param props - 同一份稿件或一处修改的逐行差异及文案。
 * @returns 可跳转、可展开上下文的版本对照。
 */
export function Comparison({ diff, count, t, documentCopy }: {
  diff: VersionDiffModel, count: number, t: TranslateFn, documentCopy: DocumentCopy
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [current, setCurrent] = useState(0)
  const body = useRef<HTMLDivElement>(null)
  function jump(index: number) {
    setCurrent(index)
    body.current?.querySelectorAll('[data-change]')[index]?.scrollIntoView({ block: 'center' })
  }
  const previous = useHandler(() => { jump(current - 1) })
  const next = useHandler(() => { jump(current + 1) })
  const expand = useHandler((event: React.MouseEvent<HTMLButtonElement>) => {
    const id = event.currentTarget.value
    setExpanded(ids => new Set(ids).add(id))
  })
  if (!count) return <p>{documentCopy('diffNoChanges')}</p>
  return <section className={styles.comparison}>
    <div className={styles.compareBar}>
      <span className={styles.added}>+{diff.stats.added}</span>
      <span className={styles.removed}>−{diff.stats.removed}</span>
      {formatMessage(t('changeSummary'), { count })}
      {count > 1 && <div className={styles.compareNavigation}>
        <Button variant="ghost" onClick={previous} disabled={current === 0}>{t('previousChange')}</Button>
        <span aria-live="polite">{current + 1} / {count}</span>
        <Button variant="ghost" onClick={next} disabled={current + 1 === count}>{t('nextChange')}</Button>
      </div>}
    </div>
    <div className={styles.compareHead}><span>{t('changeBefore')}</span><span>{t('changeAfter')}</span></div>
    <div className={styles.compareBody} ref={body}>
      {diff.segments.map(segment => {
        const rows = segment.splitRows
        const line = (row: SplitDiffRow) => <Line key={row.before?.number ?? 'after-' + String(row.after?.number)} row={row} />
        if (segment.type === 'change') return <div key={segment.id} data-change={segment.id}>
          {rows.map(line)}
        </div>
        if (expanded.has(segment.id)) return <div key={segment.id}>{rows.map(line)}</div>
        return <div key={segment.id}>
          {contextWindowItems({ position: segment.position, totalLines: rows.length }).map(item =>
            item.type === 'lines' ? rows.slice(item.start, item.end).map(line)
              : <button key={segment.id} type="button" className={styles.compareExpand} value={segment.id} onClick={expand}>
                {documentCopy('diffExpandLines', { count: item.count })}
              </button>)}
        </div>
      })}
    </div>
  </section>
}
