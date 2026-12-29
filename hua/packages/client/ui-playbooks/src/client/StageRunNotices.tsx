/** 底部工具条上方的提示：分集自动连写进度与停顿原因、写作或保存没有成功的原因和处理方式。移植自 mina `StageRunNotices`。 */
import { useState } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { IconLoadingOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import { uuidv7 } from '@hua/ids'
import type { AutoWriteView, Position, RequestId, ScriptView } from '@hua/playbooks/types'
import { Button } from '@hua/ui-kit/client'
import { extractUnpricedModel, mapPlaybookErrorKey } from './domain.ts'
import { deriveStageEpisodeScope, formatAutoWriteCost } from './episodeScope.ts'
import { formatMessage, STOPPED, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
import { samePosition } from './progress.ts'
import { useAutoWriteQuote, type PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import type { ManuscriptState } from './useManuscript.ts'
import type { Writing } from './useWriting.ts'
import styles from './workspace.module.css'

function autoWriteReasonKey(autoWrite: AutoWriteView, view: ScriptView): PlaybooksLocaleKey {
  const { pauseReason } = autoWrite
  switch (pauseReason) {
    case 'checkpoint':
      return view.activeRun?.state === 'awaiting_checkpoint' ? 'autoWriteReasonCheckpoint' : 'autoWriteReasonEdited'
    case 'missing_input':
      return 'autoWriteReasonMissingInput'
    case 'budget_exceeded':
      return autoWrite.errorCode === 'HUA_PLY_BUDGET_UNAVAILABLE'
        ? 'autoWriteReasonBudgetUnavailable'
        : 'autoWriteReasonBudget'
    case 'failed':
      return 'autoWriteReasonFailed'
    case 'interrupted':
      return 'autoWriteReasonInterrupted'
    case 'outcome_unknown':
      return 'autoWriteReasonUnknown'
    case undefined:
      return 'autoWriteReasonReady'
    default:
      return assertNever(pauseReason)
  }
}

function AutoWriteNotice({
  actions,
  autoWrite,
  connected,
  onNavigate,
  onOpenPrice,
  onReload,
  onStarted,
  t,
  view,
}: {
  readonly actions: Pick<PlaybooksActions, 'estimateAutoWrite' | 'startAutoWrite' | 'stopAutoWrite'>
  readonly autoWrite: AutoWriteView
  readonly connected: boolean
  readonly onNavigate: (position: Position) => void
  readonly onOpenPrice: (model: string) => void
  readonly onReload: () => void
  readonly onStarted?: (() => void) | undefined
  readonly t: TranslateFn
  readonly view: ScriptView
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ readonly key: PlaybooksLocaleKey; readonly unpriced?: string }>()

  const blocked = Boolean(view.activeRun) || (samePosition(autoWrite.position, view.focus) && view.actions.includes('amend'))
  const { quote, error: quoteError, refetch } = useAutoWriteQuote(actions, {
    scriptId: view.id, expectedRevision: view.revision, stageId: autoWrite.stageId, toEpisode: autoWrite.toEpisode,
  }, connected && autoWrite.state === 'paused' && !blocked, autoWrite)

  const stop = useHandler(async () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      await actions.stopAutoWrite(view.id, autoWrite.id)
      onReload()
    } catch (cause) {
      const unpriced = extractUnpricedModel(cause)
      setError({ key: unpriced === undefined ? mapPlaybookErrorKey(cause) : 'writingPriceMissing', ...(unpriced && { unpriced }) })
    } finally {
      setBusy(false)
    }
  })

  const resume = useHandler(async () => {
    if (busy || !connected || !quote) return
    setBusy(true)
    setError(undefined)
    try {
      await actions.startAutoWrite(quote.request, quote.id, brandString<RequestId>(uuidv7()))
      onStarted?.()
      onReload()
    } catch (cause) {
      void refetch()
      const unpriced = extractUnpricedModel(cause)
      setError({ key: unpriced === undefined ? mapPlaybookErrorKey(cause) : 'writingPriceMissing', ...(unpriced && { unpriced }) })
    } finally {
      setBusy(false)
    }
  })

  const targetPosition = view.activeRun?.position ?? autoWrite.position
  const derived = deriveStageEpisodeScope(view, autoWrite.stageId)
  const upstreamTarget = autoWrite.pauseReason === 'missing_input'
    ? (samePosition(autoWrite.position, view.focus) ? view.waiting[0] : undefined) ?? derived?.waiting?.firstPosition
    : undefined

  const stopClick = useHandler(() => { void stop() })
  const resumeClick = useHandler(() => { void resume() })
  const goRunningTarget = useHandler(() => { onNavigate(targetPosition) })
  const goUpstreamTarget = useHandler(() => { if (upstreamTarget) onNavigate(upstreamTarget) })
  const goPausedTarget = useHandler(() => { onNavigate(autoWrite.position) })
  const openAutoPrice = useHandler(() => { onOpenPrice(error?.unpriced ?? '') })

  if (autoWrite.state === 'running') {
    const activeEpisode = view.activeRun?.position.stageId === autoWrite.stageId && view.activeRun.position.episode !== null
      ? view.activeRun.position.episode
      : autoWrite.position.episode ?? autoWrite.fromEpisode
    const stepProgress = Math.min(autoWrite.completedSteps + 1, Math.max(1, autoWrite.totalSteps))
    return (
      <div className={styles.notice} data-testid="auto-write-notice" role="status">
        <IconLoadingOutlineRegular aria-hidden="true" className={styles.spin} size={14} />
        <span className={styles.autoWriteNoticeText}>
          {formatMessage(t('autoWriteRunning'), {
            from: autoWrite.fromEpisode,
            to: autoWrite.toEpisode,
            episode: activeEpisode,
            completed: stepProgress,
            total: Math.max(1, autoWrite.totalSteps),
          })}
        </span>
        {!samePosition(targetPosition, view.focus) ? (
          <Button onClick={goRunningTarget} variant="ghost">
            {formatMessage(t('autoWriteGoEpisode'), { episode: activeEpisode })}
          </Button>
        ) : null}
        <Button data-testid="auto-write-notice-stop" disabled={busy} onClick={stopClick} variant="ghost">
          {t('autoWriteStop')}
        </Button>
        {error ? <span className={styles.noticeError} role="alert">{t(error.key)}</span> : null}
      </div>
    )
  }

  const episode = autoWrite.position.episode ?? autoWrite.fromEpisode
  const reasonText = t(autoWriteReasonKey(autoWrite, view))
  const isRetry = autoWrite.pauseReason === 'failed' || autoWrite.pauseReason === 'interrupted'

  return (
    <div className={styles.notice} data-testid="auto-write-notice" role="status">
      <span
        aria-hidden="true"
        className={styles.autoWritePausedDot}
        data-tone={autoWrite.pauseReason === 'failed' ? 'error' : 'warn'}
      />
      <span className={styles.autoWriteNoticeText} title={autoWrite.chainErrorCode ?? autoWrite.errorCode}>
        {formatMessage(t('autoWritePaused'), { episode, reason: reasonText })}
      </span>
      {upstreamTarget ? (
        <Button onClick={goUpstreamTarget} variant="ghost">
          {t('autoWriteGoUpstream')}
        </Button>
      ) : !samePosition(autoWrite.position, view.focus) ? (
        <Button onClick={goPausedTarget} variant="ghost">
          {formatMessage(t('autoWriteGoEpisode'), { episode })}
        </Button>
      ) : null}
      <Button data-testid="auto-write-end" disabled={busy} onClick={stopClick} variant="ghost">
        {t('autoWriteEnd')}
      </Button>
      {quote ? (
        <span data-testid="auto-write-remaining">
          {formatMessage(t('autoWriteRange'), { from: quote.fromEpisode, to: quote.toEpisode })} · {formatMessage(t('autoWriteSummary'), {
            episodes: quote.episodeCount, steps: quote.stepCount, cost: formatAutoWriteCost(quote, t),
          })}
        </span>
      ) : null}
      {quoteError && !blocked ? <span role="alert">{t(mapPlaybookErrorKey(quoteError))}</span> : null}
      <Button
        busy={busy}
        data-testid="auto-write-resume"
        disabled={busy || !quote}
        onClick={resumeClick}
      >
        {t(isRetry ? 'retry' : 'autoWriteContinue')}
      </Button>
      {error ? (
        <>
          <span className={styles.noticeError} role="alert">
            {error.unpriced === undefined
              ? t(error.key)
              : formatMessage(t(error.key), { model: error.unpriced.slice(error.unpriced.indexOf('/') + 1) })}
          </span>
          {error.unpriced === undefined ? null : (
            <Button onClick={openAutoPrice} variant="ghost">
              {t('writingPriceSettings')}
            </Button>
          )}
        </>
      ) : null}
    </div>
  )
}

/**
 * @param props - 焦点步骤的写作与稿件状态。locked 时不能处理稿件冲突，explained 表示进度卡或连写提示已说明停下的原因。
 * @returns 需要作者知道或处理的情况，没有时不占位置。
 */
export function StageRunNotices({
  actions,
  connected = true,
  explained,
  locked,
  manuscript,
  onAutoWriteStarted,
  onNavigate,
  onOpenPrice,
  onReload,
  t,
  view,
  writing,
}: {
  readonly actions?: Pick<PlaybooksActions, 'estimateAutoWrite' | 'startAutoWrite' | 'stopAutoWrite'> | undefined
  readonly connected?: boolean | undefined
  readonly explained: boolean
  readonly locked: boolean
  readonly manuscript: ManuscriptState
  readonly onAutoWriteStarted?: (() => void) | undefined
  readonly onNavigate?: ((position: Position) => void) | undefined
  readonly onOpenPrice: (model: string) => void
  readonly onReload?: (() => void) | undefined
  readonly t: TranslateFn
  readonly view?: ScriptView | undefined
  readonly writing: Writing
}) {
  const { failure, stopped } = writing
  const unpriced = failure?.unpriced
  const openPrice = useHandler(() => { onOpenPrice(unpriced ?? '') })
  const keepMine = useHandler(() => { void manuscript.save(true) })
  const autoWrite = view?.autoWrite
  const autoExplainsStopped = autoWrite?.state === 'paused'
    && (autoWrite.pauseReason === 'failed' || autoWrite.pauseReason === 'interrupted')

  return (
    <>
      {view && autoWrite && actions && onNavigate && onReload ? (
        <AutoWriteNotice
          actions={actions}
          autoWrite={autoWrite}
          connected={connected}
          onNavigate={onNavigate}
          onOpenPrice={onOpenPrice}
          onReload={onReload}
          onStarted={onAutoWriteStarted}
          t={t}
          view={view}
        />
      ) : null}
      {stopped && !explained && !autoExplainsStopped ? (
        <p className={styles.notice} role="status" title={stopped.code}>{t(STOPPED[stopped.state])}</p>
      ) : null}
      {writing.disconnected ? (
        <div className={styles.notice} role="alert">
          <span>{t('writingDisconnected')}</span>
          <Button onClick={writing.reconnect} variant="ghost">{t('retry')}</Button>
        </div>
      ) : null}
      {failure ? (
        <div className={styles.notice} role="alert">
          <span className={styles.noticeError}>{unpriced === undefined ? t(failure.key)
            : formatMessage(t(failure.key), { model: unpriced.slice(unpriced.indexOf('/') + 1) })}</span>
          {unpriced === undefined ? null : <Button onClick={openPrice}>{t('writingPriceSettings')}</Button>}
        </div>
      ) : null}
      {manuscript.failure ? (
        <div className={styles.notice} role="alert">
          <span className={styles.noticeError}>{t(manuscript.failure)}</span>
          <Button onClick={manuscript.retry} variant="ghost">{t('retry')}</Button>
        </div>
      ) : null}
      {manuscript.conflict ? (
        <div className={styles.notice} role="alert">
          <span>{t('draftConflict')}</span>
          <Button disabled={locked} onClick={manuscript.discard}>{t('draftUseLatest')}</Button>
          <Button disabled={locked} onClick={keepMine}>{t('draftKeepMine')}</Button>
        </div>
      ) : null}
    </>
  )
}
