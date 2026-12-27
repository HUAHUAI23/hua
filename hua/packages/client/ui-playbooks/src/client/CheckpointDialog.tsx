/** 按当前步骤浏览已确认稿件。只有明确确认后才提交对应的影响预览。 */
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Checkpoint, ReopenManuscript, ReopenPreview, ReopenTarget, ScriptView } from '@hua/playbooks/types'
import { Button, Dialog } from '@hua/ui-kit/client'
import { extractPlaybookErrorCode, mapPlaybookErrorKey } from './domain.ts'
import { formatMessage, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import type { ManuscriptState } from './useManuscript.ts'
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

/**
 * @param props - 当前步骤、历史检查点和写作导航。
 * @returns 只读历史、影响预览和确认按钮。
 */
export function CheckpointDialog({ actions, view, latest, title, manuscript, locked, onClose, onReopened, reload, t }: {
  actions: PlaybooksActions
  view: ScriptView
  latest: Checkpoint
  title: string
  manuscript: ManuscriptState
  locked: boolean
  onClose: () => void
  onReopened: (next: ScriptView) => void
  reload: () => void
  t: TranslateFn
}) {
  const timestamp = useMemo(() => new Intl.DateTimeFormat(t('localeTag'), { dateStyle: 'short', timeStyle: 'short' }), [t])
  const dates = new Map(manuscript.data?.history.map(item => [item.version, item.createdAt]))
  const dirty = manuscript.dirty
  const [selected, select] = useState(latest)
  const [plan, setPlan] = useState<Plan>()
  const [pending, setPending] = useState<'redo' | 'continue' | 'confirm'>()
  const busy = pending !== undefined
  const [failure, setFailure] = useState<PlaybooksLocaleKey>()
  const query = useQuery({
    queryKey: ['hua', 'playbooks', 'checkpoint', view.id, selected.id],
    queryFn: () => actions.readDraft(selected.documentId, selected.version),
  })
  const warning = view.activeRun ? 'reopenBusy' : dirty ? 'reopenDirty'
    : plan && plan.target.expectedRevision !== view.revision ? 'reopenChanged' : failure
  const disabled = busy || locked || dirty || !query.data || query.isError
  const browse = (item: Checkpoint) => {
    select(item)
    setPlan(undefined)
    setFailure(undefined)
  }
  const preview = async (mode: ReopenTarget['mode']) => {
    const target = { scriptId: view.id, position: view.focus, expectedRevision: view.revision, checkpointId: selected.id, mode }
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
    if (!plan || warning || disabled) return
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
  const back = useHandler(() => { browse(selected) })
  const refresh = useHandler(() => { if (plan) void preview(plan.target.mode) })
  const submit = useHandler(() => { void confirm() })
  const redo = useHandler(() => { void preview('redo') })
  const resume = useHandler(() => { void preview('continue') })
  const retry = useHandler(() => { void query.refetch() })
  return (
    <Dialog busy={busy} onClose={onClose} size="lg" t={t} testId="writing-checkpoints"
      title={t('stepHistory')} description={title}
      footer={plan ? <>
        <Button className={styles.backToResult} disabled={busy} onClick={back} variant="ghost">{t('backToResult')}</Button>
        <Button busy={pending === plan.target.mode} disabled={disabled} onClick={refresh}>{t('refreshImpact')}</Button>
        <Button busy={pending === 'confirm'} disabled={disabled || !!warning} onClick={submit} variant="primary">
          {t(plan.target.mode === 'redo' ? 'confirmRedo' : 'confirmContinue')}
        </Button>
      </> : <>
        <Button busy={pending === 'redo'} disabled={disabled} onClick={redo}>{t('redoStep')}</Button>
        <Button busy={pending === 'continue'} disabled={disabled} onClick={resume} variant="primary">{t('continueHere')}</Button>
      </>}>
      <div className={styles.checkpoints}>
        <nav aria-label={t('stepHistory')} className={styles.timeline}>
          {view.checkpoints.toReversed().map(item => {
            const date = dates.get(item.version)
            const kind = item.kind === 'amend' ? 'revisionPerson' : item.kind === 'adopt' ? 'revisionAgent'
              : item.mode === 'redo' ? 'redoStep' : 'continueHere'
            return (
              <button aria-current={item.id === selected.id} disabled={busy} key={item.id}
                onClick={() => { browse(item) }} type="button">
                <span>v{item.version} · {t(kind)}</span>
                {date !== undefined ? <small>{timestamp.format(date)}</small> : null}
                {item.id === latest.id ? <small>{t('currentResult')}</small> : null}
              </button>
            )
          })}
        </nav>
        <section aria-live="polite" className={styles.checkpointBody}>
          {plan ? <Impact plan={plan} t={t} /> : query.isError ? (
            <p role="alert">{t(mapPlaybookErrorKey(query.error))} <Button onClick={retry}>{t('retry')}</Button></p>
          ) : query.data ? <>
            <h3>{query.data.document.title} · v{selected.version}</h3>
            <p className={styles.resultText}>{query.data.content}</p>
          </> : <p role="status">{t('detailLoading')}</p>}
        </section>
      </div>
      {warning ? <p className={styles.noticeError} role="alert">{t(warning)}</p> : null}
    </Dialog>
  )
}
