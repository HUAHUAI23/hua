/**
 * 顶栏分集范围选择器与底部自动连写控制栏，移植自 mina `features/screenwriting/components/EpisodeScopePicker.tsx`。
 */
import { useCallback, useMemo, useRef, useState, type ChangeEvent, type MouseEvent } from 'react'
import { brandString } from '@deepseek-ai/dsh-brand'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { uuidv7 } from '@hua/ids'
import type { AutoWriteRequest, AutoWriteView, RequestId, ScriptView, StageId } from '@hua/playbooks/types'
import { Button, PopoverPortal } from '@hua/ui-kit/client'
import { useQuery } from '@tanstack/react-query'
import { extractUnpricedModel, mapPlaybookErrorKey } from './domain.ts'
import {
  autoWriteReach,
  deriveStageEpisodeScope,
  episodeScopeMeter,
  formatAutoWriteCost,
  type EpisodeScope,
  type EpisodeScopeEntry,
  type StageEpisodeScope,
} from './episodeScope.ts'
import { isWriting } from './liveWriting.ts'
import { episodeLabel, formatMessage, type PlaybooksLocaleKey, type TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

/** Props for {@link EpisodeScopePicker}. */
export interface EpisodeScopePickerProps {
  readonly view: ScriptView
  readonly stageId: StageId
  readonly viewedEpisode: number | null
  readonly connected: boolean
  readonly disabled?: boolean | undefined
  readonly actions: Pick<PlaybooksActions, 'estimateAutoWrite' | 'startAutoWrite' | 'stopAutoWrite' | 'openModelPrice'>
  readonly onSelectEpisode: (episode: number) => void
  readonly onAutoWriteStarted?: (() => void) | undefined
  readonly onReload: () => void
  readonly t: TranslateFn
}

const STATE_LABELS: Readonly<Record<EpisodeScopeEntry['state'], PlaybooksLocaleKey>> = {
  adopted: 'episodeStateAdopted',
  review: 'episodeStateReview',
  writing: 'episodeStateWriting',
  confirm: 'episodeStateConfirm',
  pending: 'episodeStatePending',
}

function episodeStateText(t: TranslateFn, entry: Pick<EpisodeScopeEntry, 'state' | 'stale'>): string {
  return t(entry.stale ? 'episodeStateStale' : STATE_LABELS[entry.state])
}

function ScopeMeter({ className, scope }: { readonly className?: string | undefined; readonly scope: EpisodeScope }) {
  const meter = episodeScopeMeter(scope)
  return (
    <span aria-hidden="true" className={[styles.scopeMeter, className].filter(Boolean).join(' ')}>
      <span className={styles.scopeMeterCompleted} style={{ width: `${String(meter.completed)}%` }} />
      <span className={styles.scopeMeterCurrent} style={{ width: `${String(meter.current)}%` }} />
    </span>
  )
}

function AutoWriteRow({
  actions,
  autoWrite,
  connected,
  derived,
  open,
  stageId,
  t,
  view,
  onClose,
  onReload,
  onStarted,
}: {
  readonly actions: EpisodeScopePickerProps['actions']
  readonly autoWrite: AutoWriteView | undefined
  readonly connected: boolean
  readonly derived: StageEpisodeScope
  readonly open: boolean
  readonly stageId: StageId
  readonly t: TranslateFn
  readonly view: ScriptView
  readonly onClose: () => void
  readonly onReload: () => void
  readonly onStarted?: (() => void) | undefined
}) {
  const { scope } = derived
  const cursorFrom = scope.current?.from ?? autoWrite?.position.episode ?? autoWrite?.fromEpisode ?? 1
  const maxCount = Math.max(1, scope.totalEpisodes - cursorFrom + 1)
  const initialCount = autoWrite?.state === 'paused' && autoWrite.toEpisode >= cursorFrom
    ? Math.min(maxCount, autoWrite.toEpisode - cursorFrom + 1)
    : Math.min(scope.defaultRun, maxCount)
  const [count, setCount] = useState(initialCount)
  const [pending, setPending] = useState(false)
  const [actionError, setActionError] = useState<{ readonly key: PlaybooksLocaleKey; readonly unpriced?: string }>()

  const effectiveCount = Math.max(1, Math.min(count, maxCount))
  const reach = autoWriteReach({
    count: effectiveCount,
    cursorFrom,
    step: derived.step,
    totalEpisodes: scope.totalEpisodes,
    totalSteps: derived.totalSteps,
  })

  const request: AutoWriteRequest = useMemo(() => ({
    scriptId: view.id,
    expectedRevision: view.revision,
    stageId,
    toEpisode: reach.toEpisode,
  }), [view.id, view.revision, stageId, reach.toEpisode])

  const busyElsewhere = Boolean(view.activeRun) || (view.autoWrite !== undefined && view.autoWrite.state === 'running')
  const canEstimate = open && autoWrite?.state !== 'running' && !busyElsewhere

  const quoteQuery = useQuery({
    queryKey: ['hua-playbooks', 'autoWriteQuote', request.scriptId, request.expectedRevision, request.stageId, request.toEpisode],
    queryFn: () => actions.estimateAutoWrite(request),
    enabled: canEstimate,
    retry: false,
    staleTime: 0,
  })

  const handleFailure = (cause: unknown) => {
    const unpriced = extractUnpricedModel(cause)
    setActionError({
      key: unpriced === undefined ? mapPlaybookErrorKey(cause) : 'writingPriceMissing',
      ...(unpriced !== undefined ? { unpriced } : {}),
    })
  }

  const handleStop = async () => {
    if (pending) return
    setPending(true)
    setActionError(undefined)
    try {
      await actions.stopAutoWrite(view.id)
      onReload()
    } catch (cause) {
      handleFailure(cause)
    } finally {
      setPending(false)
    }
  }

  const handleStart = async () => {
    if (pending || !connected || busyElsewhere) return
    setPending(true)
    setActionError(undefined)
    try {
      const quote = quoteQuery.data ?? await actions.estimateAutoWrite(request)
      await actions.startAutoWrite(quote.request, quote.id, brandString<RequestId>(uuidv7()))
      onStarted?.()
      onClose()
      onReload()
    } catch (cause) {
      handleFailure(cause)
    } finally {
      setPending(false)
    }
  }

  const onInputChange = useHandler((event: ChangeEvent<HTMLInputElement>) => {
    const parsed = Number.parseInt(event.target.value, 10)
    if (Number.isFinite(parsed)) {
      setCount(Math.max(1, Math.min(maxCount, parsed)))
      setActionError(undefined)
    }
  })

  const quoteError = quoteQuery.error
  const quoteUnpriced = quoteError ? extractUnpricedModel(quoteError) : undefined
  const activeError = actionError ?? (quoteError ? {
    key: quoteUnpriced === undefined ? mapPlaybookErrorKey(quoteError) : 'writingPriceMissing' as const,
    ...(quoteUnpriced !== undefined ? { unpriced: quoteUnpriced } : {}),
  } : undefined)

  const onStopClick = useHandler(() => { void handleStop() })
  const onStartClick = useHandler(() => { void handleStart() })
  const onDecreaseClick = useHandler(() => {
    setCount(Math.max(1, effectiveCount - 1))
    setActionError(undefined)
  })
  const onIncreaseClick = useHandler(() => {
    setCount(Math.min(maxCount, effectiveCount + 1))
    setActionError(undefined)
  })
  const onOpenPriceClick = useHandler(() => {
    actions.openModelPrice(activeError?.unpriced ?? '')
  })

  if (autoWrite?.state === 'running') {
    const activeEpisode = view.activeRun?.position.stageId === stageId && view.activeRun.position.episode !== null
      ? view.activeRun.position.episode
      : autoWrite.position.episode ?? autoWrite.fromEpisode
    const stepProgress = Math.min(autoWrite.completedSteps + 1, Math.max(1, autoWrite.totalSteps))
    return (
      <div className={styles.autoWriteBar} data-testid="auto-write-row">
        <div className={styles.autoWriteControls}>
          <span aria-hidden="true" className={styles.autoWritePulse} />
          <span className={styles.autoWriteRunningText}>
            {formatMessage(t('autoWriteRunning'), {
              from: autoWrite.fromEpisode,
              to: autoWrite.toEpisode,
              episode: activeEpisode,
              completed: stepProgress,
              total: Math.max(1, autoWrite.totalSteps),
            })}
          </span>
          <Button data-testid="auto-write-stop" disabled={pending} onClick={onStopClick} variant="ghost">
            {t('autoWriteStop')}
          </Button>
        </div>
        {actionError ? (
          <p className={styles.autoWriteError} role="alert">{t(actionError.key)}</p>
        ) : null}
      </div>
    )
  }

  const rangeText = cursorFrom === reach.toEpisode
    ? formatMessage(t('autoWriteSingle'), { to: reach.toEpisode })
    : formatMessage(t('autoWriteRange'), { from: cursorFrom, to: reach.toEpisode })
  const isRetry = autoWrite?.state === 'paused'
    && (autoWrite.pauseReason === 'failed' || autoWrite.pauseReason === 'interrupted')
  const startLabel = autoWrite?.state === 'paused'
    ? t(isRetry ? 'retry' : 'autoWriteContinue')
    : t('autoWriteStart')
  const canStart = connected && !pending && !busyElsewhere && !quoteQuery.isError

  return (
    <div className={styles.autoWriteBar} data-testid="auto-write-row">
      <div className={styles.autoWriteControls}>
        <span className={styles.autoWriteLabel}>{t('autoWriteLabel')}</span>
        <div className={styles.autoWriteStepper}>
          <button
            aria-label={t('autoWriteDecrease')}
            className={styles.autoWriteStepButton}
            data-testid="auto-write-decrease"
            disabled={pending || effectiveCount <= 1}
            onClick={onDecreaseClick}
            type="button"
          >
            −
          </button>
          <input
            aria-label={t('autoWriteLabel')}
            className={styles.autoWriteCountInput}
            data-testid="auto-write-count"
            disabled={pending}
            max={maxCount}
            min={1}
            onChange={onInputChange}
            type="number"
            value={effectiveCount}
          />
          <button
            aria-label={t('autoWriteIncrease')}
            className={styles.autoWriteStepButton}
            data-testid="auto-write-increase"
            disabled={pending || effectiveCount >= maxCount}
            onClick={onIncreaseClick}
            type="button"
          >
            +
          </button>
          <span className={styles.autoWriteUnit}>{t('autoWriteUnit')}</span>
        </div>
        <span className={styles.autoWriteRange} data-testid="auto-write-range">{rangeText}</span>
        <Button
          busy={pending}
          data-testid="auto-write-start"
          disabled={!canStart}
          onClick={onStartClick}
          variant="primary"
        >
          {startLabel}
        </Button>
      </div>
      <div className={styles.autoWriteMeta} data-testid="auto-write-estimate">
        {quoteQuery.data ? (
          <span>
            {formatMessage(t('autoWriteSummary'), {
              episodes: quoteQuery.data.episodeCount,
              steps: quoteQuery.data.stepCount,
              cost: formatAutoWriteCost(quoteQuery.data, t),
            })}
          </span>
        ) : quoteQuery.isLoading ? (
          <span>{t('autoWriteEstimating')}</span>
        ) : null}
      </div>
      {activeError ? (
        <div className={styles.autoWriteErrorRow} role="alert">
          <span className={styles.autoWriteError}>
            {activeError.unpriced === undefined
              ? t(activeError.key)
              : formatMessage(t(activeError.key), {
                  model: activeError.unpriced.slice(activeError.unpriced.indexOf('/') + 1),
                })}
          </span>
          {activeError.unpriced === undefined ? null : (
            <Button
              onClick={onOpenPriceClick}
              variant="ghost"
            >
              {t('writingPriceSettings')}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 顶栏分集范围选择器：常驻显示进度条与当前分集，展开显示 8 列分集网格、各集状态点与自动连写栏。
 * @param props - 作品视图、当前阶段、所选集号、Host 操作及回调。
 * @returns 分集选择器按钮与浮层；非分集阶段返回 `null`。
 */
export function EpisodeScopePicker({
  view,
  stageId,
  viewedEpisode,
  connected,
  disabled = false,
  actions,
  onSelectEpisode,
  onAutoWriteStarted,
  onReload,
  t,
}: EpisodeScopePickerProps) {
  const [open, setOpen] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const derived = useMemo(() => deriveStageEpisodeScope(view, stageId), [view, stageId])
  const close = useCallback(() => { setOpen(false) }, [])
  const toggle = useCallback(() => { setOpen(current => !current) }, [])

  const selectCell = useHandler((event: MouseEvent<HTMLButtonElement>) => {
    const episode = Number(event.currentTarget.value)
    setOpen(false)
    if (episode !== viewedEpisode) onSelectEpisode(episode)
  })

  if (!derived) return null
  const { scope, waiting } = derived
  const currentSpec = viewedEpisode === null
    ? undefined
    : view.episodes.find(item => item.episode === viewedEpisode)
  const triggerLabel = currentSpec ? episodeLabel(t, currentSpec) : t('detailSeriesEpisode')
  const autoWriteOnStage = view.autoWrite?.stageId === stageId ? view.autoWrite : undefined
  const activeRun = view.activeRun

  const readyThrough = waiting ? (() => {
    const from = scope.current?.from ?? 1
    const first = [...waiting.episodes].filter(episode => episode >= from).sort((a, b) => a - b)[0]
    return first === undefined ? undefined : first - 1
  })() : undefined
  const waitingLabel = waiting ? formatMessage(t('upstreamWaitingStage'), { title: waiting.title }) : ''

  return (
    <>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${t('detailEpisodeLabel')} ${triggerLabel}`}
        className={styles.episodeTrigger}
        data-testid="writing-episode"
        data-value={viewedEpisode === null ? '' : String(viewedEpisode)}
        disabled={disabled}
        onClick={toggle}
        ref={anchorRef}
        type="button"
      >
        <ScopeMeter className={styles.scopeMeterTrigger} scope={scope} />
        <span className={styles.episodeTriggerLabel}>{triggerLabel}</span>
        {autoWriteOnStage?.state === 'running' ? <span aria-hidden="true" className={styles.autoWritePulse} /> : null}
        <IconChevronDownOutlineRegular aria-hidden="true" className={styles.episodeChevron} size={14} />
      </button>

      <PopoverPortal
        anchorRef={anchorRef}
        ariaLabel={t('detailEpisodeLabel')}
        onClose={close}
        open={open && !disabled}
      >
        <div className={styles.scopePopover} data-testid="episode-scope-popover">
          <div className={styles.scopeHeader}>
            <ScopeMeter className={styles.scopeMeterFull} scope={scope} />
            <span className={styles.scopeSummary}>
              {formatMessage(t('episodeScopeDone'), {
                completed: scope.completedEpisodes,
                total: scope.totalEpisodes,
              })}
            </span>
          </div>
          {waiting && readyThrough !== undefined ? (
            <p className={styles.scopeWaitingHint} title={waitingLabel}>
              {readyThrough > 0
                ? formatMessage(t('upstreamReadyThrough'), { title: waiting.title, episode: readyThrough })
                : waitingLabel}
            </p>
          ) : null}
          <div aria-label={t('detailEpisodeLabel')} className={styles.episodeGrid} role="menu">
            {scope.episodes.map(entry => {
              const spec = view.episodes[entry.number - 1]
              const baseLabel = spec
                ? episodeLabel(t, spec)
                : formatMessage(t('episodeNumberLabel'), { episode: entry.number })
              const writingElsewhere = isWriting(activeRun)
                && activeRun.position.episode === entry.number
                && entry.number !== viewedEpisode
              const ariaLabel = writingElsewhere
                ? formatMessage(t('episodeWriting'), { episode: baseLabel })
                : baseLabel
              const waits = entry.state === 'pending' && Boolean(waiting?.episodes.has(entry.number))
              const stateText = waits ? waitingLabel : episodeStateText(t, entry)
              const current = entry.number === viewedEpisode
              const dotState = entry.stale ? 'stale' : waits ? 'waiting' : entry.state
              return (
                <button
                  aria-current={current ? 'true' : undefined}
                  aria-label={ariaLabel}
                  className={styles.episodeCell}
                  data-episode={entry.number}
                  data-state={dotState}
                  key={entry.number}
                  onClick={selectCell}
                  role="menuitem"
                  title={formatMessage(t('episodeCellTooltip'), { episode: baseLabel, state: stateText })}
                  type="button"
                  value={entry.number}
                >
                  <span>{entry.number}</span>
                  <span aria-hidden="true" className={styles.episodeDot} data-dot={dotState} />
                </button>
              )
            })}
          </div>
          {scope.current || autoWriteOnStage ? (
            <AutoWriteRow
              actions={actions}
              autoWrite={autoWriteOnStage}
              connected={connected}
              derived={derived}
              key={`${stageId}:${String(scope.current?.from ?? 0)}:${autoWriteOnStage?.id ?? 'idle'}:${autoWriteOnStage?.state ?? 'none'}`}
              onClose={close}
              onReload={onReload}
              onStarted={onAutoWriteStarted}
              open={open}
              stageId={stageId}
              t={t}
              view={view}
            />
          ) : null}
        </div>
      </PopoverPortal>
    </>
  )
}
