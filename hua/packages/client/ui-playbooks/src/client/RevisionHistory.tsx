/** 移植 mina 的历史时间线、逐处撤销和重叠选择，正文与版本均由 DOC 提供。 */
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { DocumentVersionMeta } from '@hua/documents/types'
import { type Checkpoint, draftChanges, reverseDraft } from '@hua/playbooks/types'
import { DocumentPlateEditor, VersionDiffView, type TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { Button } from '@hua/ui-kit/client'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import type { ManuscriptState } from './useManuscript.ts'
import { editorLabels } from './editorLabels.ts'
import { useReadingOffset } from './useReadingOffset.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

/** 阅读位置随跳转记录保存，正文和差异模式分别恢复。 */
export interface RevisionSelection {
  readonly version: number
  readonly mode: 'full' | 'diff' | 'current'
}

interface Props {
  readonly actions: PlaybooksActions
  readonly manuscript: ManuscriptState
  readonly documentCopy: DocumentCopy
  readonly locked: boolean
  readonly t: TranslateFn
}

type Direction = 'undo' | 'redo'
type Decision = 'current' | 'proposed'

// DOC 的快捷键保存和自动保存都标为 person，已采用的版本单独列出。
function groupHistory(history: readonly DocumentVersionMeta[], records: ReadonlyMap<number, Checkpoint>) {
  const groups: DocumentVersionMeta[][] = []
  let consecutive: DocumentVersionMeta[] | undefined
  for (const item of history) {
    if (item.author !== 'person' || records.has(item.version)) {
      groups.push([item])
      consecutive = undefined
    } else if (consecutive) {
      consecutive.push(item)
    } else {
      consecutive = [item]
      groups.push(consecutive)
    }
  }
  return groups
}

function Changes({ before, after, scrollRef, version, manuscript, locked, t, documentCopy }: Omit<Props, 'actions'> & {
  before: string, after: string, version: number, scrollRef: React.Ref<HTMLDivElement>
}) {
  const [direction, setDirection] = useState<Direction>()
  const [choices, decide] = useState<Decision[]>([])
  const [keep, setKeep] = useState<number[]>([])
  const changes = useMemo(() => draftChanges(before, after), [before, after])
  const selected = useMemo(() => changes?.map((_, i) => i + 1).filter(n => !keep.includes(n)), [changes, keep])
  const current = manuscript.data?.current
  const plan = useMemo(() => current && direction ? reverseDraft({
    before, after, current: current.content, direction, choices, changes: selected,
  }) : undefined, [current, before, after, direction, choices, selected])
  const disabled = locked || manuscript.dirty
  const cancel = useHandler(() => { setDirection(undefined); decide([]) })
  const save = useHandler(() => {
    if (current && plan && !plan.unresolved) void manuscript.applyChange(plan.content, current.version)
  })
  const undo = useHandler(() => { setDirection('undo') })
  const redo = useHandler(() => { setDirection('redo') })
  if (!current) return null
  if (direction) return (
    <>
      <strong>{t(direction === 'undo' ? 'undoDraft' : 'redoDraft')} · v{version}</strong>
      {!plan ? <p role="alert">{t('revisionLimit')}</p> : (
        <>
          {plan.conflicts.map((conflict, i) => (
            <fieldset className={styles.choice} key={i}>
              <legend>{formatMessage(t('revisionOverlap'), { number: i + 1 })}</legend>
              {(['current', 'proposed'] as const).map(option => (
                <label key={option}>
                  <input checked={choices[i] === option} name={`resolution-${i}`} type="radio" onChange={() => {
                    const next = choices.slice()
                    next[i] = option
                    decide(next)
                  }} />
                  {t(option === 'current' ? 'keepCurrent' : 'useProposed')}
                  <div className={styles.excerpt}>{conflict[option] || t('revisionBlank')}</div>
                </label>
              ))}
            </fieldset>
          ))}
          <VersionDiffView afterContent={plan.content} baseVersion={current.version} beforeContent={current.content}
            t={documentCopy} targetVersion={current.version + 1} />
        </>
      )}
      <div className={styles.toolbar}>
        <Button disabled={locked} onClick={cancel}>{t('cancel')}</Button>
        <Button disabled={disabled || !plan || plan.unresolved || plan.content === current.content}
          onClick={save}
          variant="primary">{t('saveRevision')}</Button>
      </div>
    </>
  )
  return (
    <>
      <VersionDiffView scrollRef={scrollRef} afterContent={after} baseVersion={version - 1} beforeContent={before} t={documentCopy} targetVersion={version} />
      {!changes ? <p>{t('revisionLimit')}</p> : changes.length > 1 ? (
        <fieldset className={styles.choice}>
          <legend>{t('pickChanges')}</legend>
          {changes.map((change, i) => (
            <label className={styles.excerpt} key={i}>
              <input type="checkbox" checked={!keep.includes(i + 1)} onChange={event => {
                setKeep(event.target.checked ? keep.filter(n => n !== i + 1) : [...keep, i + 1])
              }} />
              {i + 1}. {change.beforeText || t('revisionBlank')} → {change.afterText || t('revisionBlank')}
            </label>
          ))}
        </fieldset>
      ) : null}
      {changes?.length ? (
        <div className={styles.toolbar}>
          <Button disabled={disabled || !selected?.length} onClick={undo}>{t('undoDraft')}</Button>
          <Button disabled={disabled || !selected?.length} onClick={redo}>{t('redoDraft')}</Button>
        </div>
      ) : null}
    </>
  )
}

/** @param props - 当前稿、只读版本查询和受版本保护的写入。
 * @returns 左侧全部保存记录及所选版本的正文和差异。
 */
export function RevisionHistory(props: Props & {
  readonly checkpoints: readonly Checkpoint[]
  readonly selection: RevisionSelection | undefined
  readonly onSelect: (value: RevisionSelection) => void
  readonly offsets: Map<string, number>
}) {
  const records = new Map(props.checkpoints.map(checkpoint => [checkpoint.version, checkpoint]))
  const { actions, manuscript, locked, t, documentCopy } = props
  const { selection, onSelect, offsets } = props
  const current = manuscript.data?.current
  const version = selection?.version ?? current?.version
  const mode = selection?.mode ?? 'diff'
  function setMode(next: RevisionSelection['mode']) {
    if (version) onSelect({ version, mode: next })
  }
  const timestamp = useMemo(() => new Intl.DateTimeFormat(t('localeTag'), { dateStyle: 'short', timeStyle: 'short' }), [t])
  const query = useQuery({
    queryKey: ['hua', 'playbooks', 'revision', current?.documentId, version],
    enabled: Boolean(current),
    queryFn: async () => {
      if (!current || !version) throw new Error('Missing draft')
      const read = (v: number) => v === current.version ? current : actions.readDraft(current.documentId, v)
      const [after, before] = await Promise.all([read(version), version > 1 ? read(version - 1) : undefined])
      return { after: after.content, before: before?.content }
    },
  })
  const labels = useMemo(() => editorLabels(documentCopy), [documentCopy])
  const comparing = mode === 'current' && version !== current?.version
  const full = mode === 'full' || (version === 1 && !comparing)
  const comparison = comparing ? 'current' : 'diff'
  const reading = query.data && JSON.stringify([current?.documentId, version, full ? 'full' : comparison])
  const scrollRef = useReadingOffset(offsets, reading)
  const contentRef = useReadingOffset(offsets, reading && 'content' + reading)
  const timelineRef = useReadingOffset(offsets, current?.documentId)
  const compare = useHandler(() => { setMode('current') })
  const showFull = useHandler(() => { setMode('full') })
  const showDiff = useHandler(() => { setMode('diff') })
  const retry = useHandler(() => { void query.refetch() })
  const restore = current && version === current.version ? current.version - 1 : version
  const restoreVersion = useHandler(() => { if (restore) void manuscript.restore(restore) })
  if (!current || !version) return <p className={styles.empty}>{t(manuscript.loading ? 'detailLoading' : 'versionsEmpty')}</p>
  const record = records.get(version)
  return (
    <div className={styles.history}>
      <nav aria-label={t('revisionHistory')} className={styles.timeline} ref={timelineRef}>
        {groupHistory(manuscript.data.history, records).map(group => {
          const first = group[0]
          const last = group.at(-1)
          if (!first || !last) return null
          const items = group.map(item => (
            <button aria-current={item.version === version} key={item.id} type="button" onClick={() => { onSelect({ version: item.version, mode }) }}>
              <span>v{item.version} · {t(item.author === 'agent' ? 'revisionAgent' : item.author === 'person' ? 'revisionPerson' : 'revisionSystem')}</span>
              <small>{timestamp.format(item.createdAt)}</small>
              {records.has(item.version) && <small>{formatMessage(t('adoptedDraft'), { version: item.version })}</small>}
            </button>
          ))
          if (group.length === 1) return items
          return <details key={first.id} open={group.some(item => item.version === selection?.version)}>
            <summary>{formatMessage(t('revisionGroup'), { from: last.version, to: first.version })}</summary>
            {items}
          </details>
        })}
      </nav>
      <div className={styles.versions} data-full={full} ref={scrollRef}>
        <div className={styles.toolbar}>
          <Button aria-pressed={full} onClick={showFull} variant="ghost">{t('revisionFull')}</Button>
          {version > 1 ? <Button aria-pressed={!full && !comparing} onClick={showDiff} variant="ghost">{t('revisionDiff')}</Button> : null}
          {version !== current.version ? <Button aria-pressed={comparing} onClick={compare} variant="ghost">{t('compareDraft')}</Button> : null}
          {restore ? <Button disabled={locked || manuscript.dirty || !query.data} onClick={restoreVersion}>
            {formatMessage(t('restoreDraft'), { version: restore })}
          </Button> : null}
        </div>
        {record && <div className={styles.muted}>
          {formatMessage(t(record.kind === 'adopt' ? 'writingRunRecord' : 'writingEditRecord'), { number: record.seq })}
        </div>}
        {manuscript.dirty ? <p className={styles.muted}>{t('saveBeforeChange')}</p> : null}
        {query.isError ? <p role="alert">{t('draftError')} <Button onClick={retry}>{t('retry')}</Button></p>
          : !query.data ? <p role="status">{t('detailLoading')}</p>
          : comparing ? <VersionDiffView scrollRef={contentRef} afterContent={current.content} baseVersion={version}
              beforeContent={query.data.after} t={documentCopy} targetVersion={current.version} />
          : full || query.data.before === undefined ? (
            <div className={styles.revisionText}>
              <DocumentPlateEditor ariaLabel={t('revisionFull')} content={query.data.after} labels={labels}
                format={current.document.kind === 'text' ? 'free' : 'protocol'} readOnly hideToolbar scrollRef={contentRef} />
            </div>
          ) : <Changes {...props} scrollRef={contentRef} after={query.data.after} before={query.data.before} key={`${version}-${current.version}`} version={version} />}
      </div>
    </div>
  )
}
