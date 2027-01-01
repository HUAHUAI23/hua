/** 按作品浏览已确认稿件。只有明确确认后才提交对应的影响预览。 */
import { type ChangeEvent, Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { skipToken, useQuery } from '@tanstack/react-query'
import type { DocumentId } from '@hua/documents/types'
import type { CheckpointId, ReopenManuscript, ReopenPreview, ReopenTarget, ScriptView } from '@hua/playbooks/types'
import { Button, Dialog, TextInput } from '@hua/ui-kit/client'
import { extractPlaybookErrorCode, mapPlaybookErrorKey } from './domain.ts'
import { formatMessage, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import { MarkdownText, useClipboardCopy } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { uuidv7Timestamp } from '@hua/ids'
import { useMarkdownLabels } from './LiveManuscript.tsx'
import { filterHistory, historyRows } from './history.ts'
import { samePosition } from './progress.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

type Plan = { target: ReopenTarget, preview: ReopenPreview }

function problem(error: unknown): PlaybooksLocaleKey {
  switch (extractPlaybookErrorCode(error)) {
    case 'HUA_PLY_BUSY': return 'reopenBusy'
    case 'HUA_PLY_STALE_INPUT':
    case 'HUA_PLY_REVISION_CONFLICT': return 'reopenChanged'
    default: return mapPlaybookErrorKey(error)
  }
}

function Impact({ plan: { target, preview }, t }: { plan: Plan, t: TranslateFn }) {
  function label(item: ReopenManuscript) {
    const episode = item.position.episode
    const prefix = episode ? formatMessage(t('episodeNumberLabel'), { episode }) + ' · ' : ''
    return prefix + item.stepTitle
  }
  return (
    <>
      <h3>{t(target.mode === 'redo' ? 'redoStep' : 'continueHere')} · {label(preview.target)}</h3>
      <p>{formatMessage(t('reopenCopy'), {
        title: preview.target.title, version: preview.sourceVersion, current: preview.target.version, next: preview.target.version + 1,
      })}</p>
      <p className={styles.notice}>{t(target.mode === 'redo' ? 'redoNotice' : 'continueNotice')}</p>
      {preview.staleInputs ? <p>{t('reopenStale')}</p> : null}
      <h3>{t(preview.affected.length ? 'affectedSteps' : 'noAffectedSteps')}</h3>
      <ul className={styles.materials}>
        {preview.affected.map(item => (
          <li key={item.documentId}>
            <div>{label(item)}<p className={styles.muted}>{item.title} · v{item.version}</p></div>
            <span className={styles.muted}>{t('stepRedo')}</span>
          </li>
        ))}
      </ul>
    </>
  )
}

function Reader({ title, content, t }: { title: string, content: string, t: TranslateFn }) {
  const labels = useMarkdownLabels(t)
  const { copied, onCopy } = useClipboardCopy(content)
  const [failed, setFailed] = useState(false)
  const download = useHandler(() => {
    setFailed(false)
    try {
      const url = URL.createObjectURL(new Blob([content], { type: 'text/plain;charset=utf-8' }))
      try {
        const link = document.createElement('a')
        link.download = title.replaceAll(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 80) + '.txt'
        link.href = url
        link.click()
      } finally {
        URL.revokeObjectURL(url)
      }
    } catch (_error) {
      setFailed(true)
    }
  })
  return <>
    <header className={styles.historyHeader}>
      <h3>{title}</h3>
      <Button onClick={onCopy} variant="ghost">{t(copied ? 'copiedText' : 'copyText')}</Button>
      <Button onClick={download} variant="ghost">{t('historyDownload')}</Button>
    </header>
    {failed && <p role="alert">{t('historyDownloadFailed')}</p>}
    <div className={styles.liveText} data-manuscript-markdown="">
      <MarkdownText labels={labels} text={content} />
    </div>
  </>
}

const PAGE_SIZE = 40

/**
 * @param props - 当前作品、未保存状态和写作导航。
 * @returns 只读历史、影响预览和确认按钮。
 */
export function CheckpointDialog({ actions, view, dirty, hasDraft, locked, onClose, onReopened, reload, t }: {
  actions: PlaybooksActions
  view: ScriptView
  dirty: boolean
  hasDraft: (id: DocumentId) => boolean
  locked: boolean
  onClose: () => void
  onReopened: (next: ScriptView) => void
  reload: () => void
  t: TranslateFn
}) {
  const timestamp = useMemo(() => new Intl.DateTimeFormat(t('localeTag'), { dateStyle: 'short', timeStyle: 'short' }), [t])
  const history = useQuery({
    queryKey: ['hua', 'playbooks', 'history', view.id, view.revision],
    queryFn: () => actions.readHistory(view.id),
  })
  const [search, setSearch] = useState('')
  const [chosen, select] = useState<CheckpointId>()
  const rows = useMemo(() => history.data?.revision === view.revision ? historyRows(history.data, view, t) : [], [history.data, view, t])
  const matches = useMemo(() => filterHistory(rows, search), [rows, search])
  const preferred = chosen ?? view.checkpoints.at(-1)?.id
  const index = Math.max(0, matches.findIndex(item => item.id === preferred))
  const selected = matches[index]
  const start = Math.floor(index / PAGE_SIZE) * PAGE_SIZE
  const page = matches.slice(start, start + PAGE_SIZE)
  const current = useRef<HTMLButtonElement>(null)
  useEffect(() => { current.current?.scrollIntoView({ block: 'nearest' }) }, [selected?.id])
  const [previewed, setPlan] = useState<Plan>()
  const plan = previewed?.target.checkpointId === selected?.id ? previewed : undefined
  const [pending, setPending] = useState<'redo' | 'continue' | 'confirm'>()
  const busy = pending !== undefined
  const [failure, setFailure] = useState<PlaybooksLocaleKey>()
  const query = useQuery({
    queryKey: ['hua', 'playbooks', 'checkpoint', view.id, selected?.id],
    queryFn: selected ? () => actions.readDraft(selected.documentId, selected.version) : skipToken,
    gcTime: 0,
  })
  function draftWarning() {
    if (dirty) return 'reopenDirty'
    if (selected && hasDraft(selected.documentId)) return 'reopenTargetDirty'
    return undefined
  }
  const unsaved = draftWarning()
  const warning = view.activeRun ? 'reopenBusy' : unsaved
    ?? (plan && plan.target.expectedRevision !== view.revision ? 'reopenChanged' : failure)
  const disabled = busy || locked || !!view.activeRun || !!unsaved || !query.data || query.isError || history.isError
  // 本机草稿可以在预览后写入，提交前直接复查，不依赖上次渲染的按钮状态。
  const canProceed = () => {
    const issue = draftWarning()
    if (issue) setFailure(issue)
    return !disabled && !issue
  }
  const browse = (id?: CheckpointId) => {
    select(id)
    setPlan(undefined)
    setFailure(undefined)
  }
  const preview = async (mode: ReopenTarget['mode']) => {
    if (!selected || !canProceed()) return
    const target = { scriptId: view.id, position: selected.position, expectedRevision: view.revision, checkpointId: selected.id, mode }
    setPending(mode)
    setFailure(undefined)
    try {
      setPlan({ target, preview: await actions.previewReopen(target) })
    } catch (error) {
      setFailure(problem(error))
      reload()
    } finally {
      setPending(undefined)
    }
  }
  const confirm = async () => {
    if (!plan || warning || !canProceed()) return
    setPending('confirm')
    try {
      onReopened(await actions.reopen(plan.target, plan.preview.fingerprint))
    } catch (error) {
      setFailure(problem(error))
      reload()
    } finally {
      setPending(undefined)
    }
  }
  const back = useHandler(() => { browse(selected?.id) })
  const refresh = useHandler(() => { if (plan) void preview(plan.target.mode) })
  const submit = useHandler(() => { void confirm() })
  const redo = useHandler(() => { void preview('redo') })
  const resume = useHandler(() => { void preview('continue') })
  const retry = useHandler(() => { void query.refetch() })
  const filter = useHandler((event: ChangeEvent<HTMLInputElement>) => {
    setSearch(event.target.value)
    browse()
  })
  const previous = useHandler(() => { browse(matches[start - PAGE_SIZE]?.id) })
  const next = useHandler(() => { browse(matches[start + PAGE_SIZE]?.id) })
  const retryHistory = useHandler(() => { reload(); void history.refetch() })
  const changed = history.data && history.data.revision !== view.revision
  return (
    <Dialog busy={busy} onClose={onClose} size="lg" t={t} testId="writing-checkpoints"
      title={t('stepHistory')} description={view.title}
      footer={selected && !history.isError && (plan ? <>
        <Button className={styles.backToResult} disabled={busy} onClick={back} variant="ghost">{t('backToResult')}</Button>
        <Button busy={pending === plan.target.mode} disabled={disabled} onClick={refresh}>{t('refreshImpact')}</Button>
        <Button busy={pending === 'confirm'} disabled={disabled || !!warning} onClick={submit} variant="primary">
          {t(plan.target.mode === 'redo' ? 'confirmRedo' : 'confirmContinue')}
        </Button>
      </> : <>
        <Button busy={pending === 'redo'} disabled={disabled} onClick={redo}>{t('redoStep')}</Button>
        <Button busy={pending === 'continue'} disabled={disabled} onClick={resume} variant="primary">{t('continueHere')}</Button>
      </>)}>
      {history.isError || changed ? (
        <p role="alert">{t(changed ? 'reopenChanged' : mapPlaybookErrorKey(history.error))} <Button onClick={retryHistory}>{t('retry')}</Button></p>
      ) : history.isPending ? <p role="status">{t('detailLoading')}</p>
        : !rows.length ? <p>{t('historyEmpty')}</p> : (
        <div className={styles.checkpoints}>
          <nav aria-label={t('stepHistory')} className={styles.historyNav}>
            <TextInput aria-label={t('historySearch')} placeholder={t('historySearch')} value={search} type="search"
              disabled={busy} onChange={filter} />
            <div className={styles.timeline}>
              {page.map((item, i) => {
                const prior = page[i - 1]
                const active = item.id === selected?.id
                return (
                  <Fragment key={item.id}>
                    {(!prior || prior.position.stageId !== item.position.stageId || prior.position.episode !== item.position.episode)
                      && <h3>{item.heading}</h3>}
                    {item.multiple && !samePosition(prior?.position, item.position) && <h4>{item.step}</h4>}
                    <button aria-current={active} disabled={busy} ref={active ? current : undefined}
                      onClick={() => { browse(item.id) }} type="button">
                      <span>{item.multiple ? item.caption : item.step}</span>
                      <small>
                        {!item.multiple && item.caption + ' · '}{timestamp.format(uuidv7Timestamp(item.id))}
                        {item.multiple && item.current && ' · ' + t('currentResult')}
                      </small>
                    </button>
                  </Fragment>
                )
              })}
            </div>
            {matches.length > PAGE_SIZE && <div className={styles.historyPages}>
              <Button disabled={busy || start === 0} onClick={previous} variant="ghost">{t('historyPrevious')}</Button>
              <span>{start / PAGE_SIZE + 1} / {Math.ceil(matches.length / PAGE_SIZE)}</span>
              <Button disabled={busy || start + PAGE_SIZE >= matches.length} onClick={next} variant="ghost">{t('historyNext')}</Button>
            </div>}
          </nav>
          <section aria-live="polite" className={styles.checkpointBody} key={plan ? 'impact' : selected?.id}>
            {!selected ? <p>{t('noMatches')}</p> : plan ? <Impact plan={plan} t={t} /> : query.isError ? (
              <p role="alert">{t(mapPlaybookErrorKey(query.error))} <Button onClick={retry}>{t('retry')}</Button></p>
            ) : query.data ? <>
              <p className={styles.muted}>{selected.heading} · {selected.step}</p>
              <Reader title={query.data.document.title + ' · v' + String(selected.version)} content={query.data.content} t={t} />
            </> : <p role="status">{t('detailLoading')}</p>}
          </section>
        </div>
      )}
      {selected && warning ? <p className={styles.noticeError} role="alert">{t(warning)}</p> : null}
    </Dialog>
  )
}
