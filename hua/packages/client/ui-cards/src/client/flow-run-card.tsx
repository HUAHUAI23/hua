import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { FlowRunStatus, NodeRunStatus } from '@hua/flows'
import { Submission } from '@hua/ui-kit/client'
import type { CanvasId, NodeId } from '@hua/ids'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { CardFlowNodeSnapshot, CardFlowRunSnapshot, CardFlowRunTarget } from '../types.ts'
import {
  countFlowRunNodes,
  initialFlowRunProjection,
  type FlowRunProjectionStore,
  type ProjectedFlowRun,
} from './flow-projection.ts'
import { formatGenerationCost } from './cost.ts'
import type { CanvasCardsLocaleKey } from './locales.ts'
import type { FlowRunPresentation } from './router.ts'
import css from './cards.module.css'

/** Flow-run card actions injected by the client plugin. */
export interface FlowRunCardActions {
  locate(canvasId: CanvasId, nodeId: NodeId): Promise<boolean>
  getFlowRun(target: CardFlowRunTarget): Promise<CardFlowRunSnapshot | null>
  cancelFlowRun?(target: CardFlowRunTarget): Promise<CardFlowRunSnapshot>
  watchFlowRun(
    target: CardFlowRunTarget,
    onSnapshot: (snapshot: CardFlowRunSnapshot) => void,
    onError: () => void,
  ): () => void
  onReset(refresh: () => void): () => void
  flows: FlowRunProjectionStore
}

interface FlowRunCardProps {
  readonly meta: FlowRunPresentation
  readonly callId: string
  readonly t: PropsLocale<'huaCards'>['t']
  readonly actions: FlowRunCardActions
}

const FLOW_STATUS_KEYS: Readonly<Record<FlowRunStatus, CanvasCardsLocaleKey>> = {
  running: 'flowStatusRunning',
  succeeded: 'flowStatusSucceeded',
  failed: 'flowStatusFailed',
  cancelled: 'flowStatusCancelled',
  unknown: 'flowStatusUnknown',
}

const NODE_STATUS_KEYS: Readonly<Record<NodeRunStatus, CanvasCardsLocaleKey>> = {
  queued: 'flowNodeQueued',
  running: 'flowNodeRunning',
  succeeded: 'flowNodeSucceeded',
  failed: 'flowNodeFailed',
  skipped: 'flowNodeSkipped',
  cancelled: 'flowNodeCancelled',
  unknown: 'flowNodeUnknown',
}

const FLOW_ERROR_KEYS: Readonly<Partial<Record<NonNullable<CardFlowNodeSnapshot['errorCode']>, CanvasCardsLocaleKey>>> = {
  HUA_GEN_INSUFFICIENT_BALANCE: 'errorBalance',
  HUA_GEN_INVALID_KEY: 'errorKey',
  HUA_GW_AUTH_REQUIRED: 'errorLogin',
  HUA_FLOW_UPSTREAM_FAILED: 'flowErrorUpstreamFailed',
  HUA_FLOW_TASK_FAILED: 'flowErrorTaskFailed',
  HUA_FLOW_TAIL_FRAME_FAILED: 'flowErrorTailFrameFailed',
  HUA_FLOW_INPUT_CHANGED: 'flowErrorInputChanged',
  HUA_FLOW_INPUT_UNSUPPORTED: 'flowErrorInputUnsupported',
  HUA_FLOW_INPUT_LIMIT: 'flowErrorInputLimit',
  HUA_FLOW_NO_OUTPUT: 'flowErrorNoOutput',
  HUA_FLOW_CYCLE: 'flowErrorCycle',
  HUA_FLOW_CYCLE_DETECTED: 'flowErrorCycle',
}

const MAX_WATCH_RECOVERY_ATTEMPTS = 1

/**
 * Render a persistent canvas flow progress card for hua.flow.run.v1 with per-node counts,
 * canvas node navigation, cold recovery, and cancellation support.
 * @param props - validated presentation metadata, call ID, locale helper, and Host actions.
 * @returns Card element, or null when another active card already owns the same runId.
 */
export function FlowRunCard({ meta, callId, t, actions }: FlowRunCardProps) {
  const instanceId = useId()
  const ownerId = `${callId}:${instanceId}`
  const subscribeOwner = useCallback(
    (listener: () => void) => actions.flows.subscribeOwner(meta.runId, listener),
    [actions, meta.runId],
  )
  const getIsOwner = useCallback(
    () => actions.flows.isOwner(meta.runId, ownerId),
    [actions, meta.runId, ownerId],
  )
  const isOwner = useSyncExternalStore(subscribeOwner, getIsOwner, getIsOwner)
  const [run, setRun] = useState<ProjectedFlowRun>(() => actions.flows.get(meta.runId) ?? initialFlowRunProjection(meta))
  const [failedOnly, setFailedOnly] = useState(false)
  const [syncError, setSyncError] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const [locatingNode, setLocatingNode] = useState<NodeId | null>(null)
  const [locateUnavailable, setLocateUnavailable] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState(false)
  const generation = useRef(0)

  useLayoutEffect(() => {
    actions.flows.claim(meta.runId, ownerId)
    return () => { actions.flows.release(meta.runId, ownerId) }
  }, [actions, meta.runId, ownerId])

  const metaRef = useRef(meta)
  metaRef.current = meta

  useEffect(() => {
    if (!isOwner) return
    const currentMeta = metaRef.current
    const target: CardFlowRunTarget = {
      canvasId: currentMeta.canvasId,
      runId: currentMeta.runId,
    }
    setRun(actions.flows.seed(currentMeta))
    const unsubscribeStore = actions.flows.subscribe(currentMeta.runId, next => {
      setRun(next)
      setSyncError(false)
    })

    let disposed = false
    let unwatch: (() => void) | undefined
    let watchFailures = 0

    const stopWatch = () => {
      unwatch?.()
      unwatch = undefined
    }

    const latestStatus = (): FlowRunStatus => (
      actions.flows.get(currentMeta.runId)?.status ?? currentMeta.status
    )

    const fetchLatest = async (options: { resubscribe: boolean }): Promise<void> => {
      const current = ++generation.current
      try {
        const snapshot = await actions.getFlowRun(target)
        if (disposed || generation.current !== current) return
        const merged = snapshot ? actions.flows.apply(snapshot) : undefined
        if (merged) setRun(merged)
        const status = merged?.status ?? snapshot?.status ?? latestStatus()
        if (options.resubscribe && status === 'running') {
          if (watchFailures <= MAX_WATCH_RECOVERY_ATTEMPTS) {
            setSyncError(false)
            startWatch()
          } else {
            setSyncError(true)
          }
        } else {
          setSyncError(false)
        }
      } catch {
        if (!disposed && generation.current === current) setSyncError(true)
      }
    }

    const startWatch = () => {
      stopWatch()
      const sub = { active: true }
      const cleanup = actions.watchFlowRun(
        target,
        snapshot => {
          if (!sub.active || disposed) return
          const previous = actions.flows.get(currentMeta.runId)
          const merged = actions.flows.apply(snapshot)
          if (merged && merged !== previous) {
            watchFailures = 0
            setSyncError(false)
            setRun(merged)
          }
        },
        () => {
          if (!sub.active || disposed) return
          sub.active = false
          stopWatch()
          watchFailures += 1
          if (watchFailures > MAX_WATCH_RECOVERY_ATTEMPTS) {
            if (latestStatus() === 'running') setSyncError(true)
            return
          }
          void fetchLatest({ resubscribe: true })
        },
      )
      if (sub.active && !disposed) {
        unwatch = () => {
          sub.active = false
          cleanup()
        }
      } else {
        cleanup()
      }
    }

    const offReset = actions.onReset(() => {
      if (disposed) return
      watchFailures = 0
      stopWatch()
      void fetchLatest({ resubscribe: true })
    })

    const initGeneration = generation.current
    startWatch()
    if (generation.current === initGeneration) {
      void fetchLatest({ resubscribe: false })
    }

    return () => {
      disposed = true
      generation.current++
      unsubscribeStore()
      stopWatch()
      offReset()
    }
  }, [actions, isOwner, meta.canvasId, meta.runId, refreshTick])

  if (!isOwner) return null

  const locate = async (nodeId: NodeId) => {
    setLocatingNode(nodeId)
    setLocateUnavailable(false)
    try {
      setLocateUnavailable(!await actions.locate(run.canvasId, nodeId))
    } catch {
      setLocateUnavailable(true)
    } finally {
      setLocatingNode(null)
    }
  }

  const handleCancel = async () => {
    if (cancelling || !actions.cancelFlowRun) return
    setCancelling(true)
    setCancelError(false)
    try {
      const updated = await actions.cancelFlowRun({
        canvasId: run.canvasId,
        runId: run.runId,
      })
      const merged = actions.flows.apply(updated)
      if (merged) setRun(merged)
    } catch {
      setCancelError(true)
    } finally {
      setCancelling(false)
    }
  }

  const refresh = () => {
    setRefreshTick(value => value + 1)
  }

  const counts = countFlowRunNodes(run)
  const countsText = t('flowCounts')
    .replace('{succeeded}', String(counts.succeeded))
    .replace('{failed}', String(counts.failed))
    .replace('{skipped}', String(counts.skipped))
  const totalText = t('flowTotalNodes').replace('{count}', String(counts.total))
  const estimateText = formatGenerationCost(run.estimate, run.actualAmount, t)
  const summaryDetail = `${totalText} · ${estimateText}`
  const targetLocateId = run.groupId ?? (run.nodes.length === 0 ? run.nodeId : undefined)

  return <section className={css.card} data-run-id={run.runId} data-run-status={run.status}>
    <header>
      <strong>{t('flowRun')} · {t(FLOW_STATUS_KEYS[run.status])}</strong>
      <small title={callId}>{t('agent')}</small>
    </header>
    <div>
      <span>{countsText}<small>{summaryDetail}</small></span>
      {targetLocateId && (
        <button type="button" disabled={locatingNode !== null} onClick={() => { void locate(targetLocateId) }}>
          {t(locatingNode === targetLocateId ? 'locating' : (run.groupId ? 'locateGroup' : 'locate'))}
        </button>
      )}
    </div>
    {counts.failed > 0 && <label>
      <input type="checkbox" checked={failedOnly} onChange={event => { setFailedOnly(event.target.checked) }} />
      {t('failedOnly')}
    </label>}
    {run.nodes.length > 0 && (
      <div className={css.flowNodeList}>
        {run.nodes.filter(node => !failedOnly || !counts.failed || node.status === 'failed').map(node => {
          const errorKey = node.errorCode ? (FLOW_ERROR_KEYS[node.errorCode] ?? 'flowErrorGeneric') : undefined
          const statusLabel = node.stale
            ? `${t(NODE_STATUS_KEYS[node.status])} · ${t('flowNodeStale')}`
            : t(NODE_STATUS_KEYS[node.status])
          return (
            <section key={node.nodeId} data-node-id={node.nodeId} data-node-status={node.status}>
              <div className={css.flowNodeRow}>
                <div className={css.entityInfo}>
                  <span className={css.entityTitle}>{node.title?.trim() || t('untitled')}</span>
                  <small>{errorKey ? `${statusLabel} · ${t(errorKey)}` : statusLabel}</small>
                </div>
                <button type="button" disabled={locatingNode !== null} onClick={() => { void locate(node.nodeId) }}>
                  {t(locatingNode === node.nodeId ? 'locating' : 'locate')}
                </button>
              </div>
              {node.submission && <Submission value={node.submission} modelName={node.submission.model} t={t} collapsed />}
            </section>
          )
        })}
      </div>
    )}
    {cancelError && <p role="alert">{t('cancelFlowFailed')}</p>}
    {syncError && <div className={css.syncRow}>
      <small role="status">{t('flowSyncFailed')}</small>
      <button type="button" onClick={refresh}>{t('refreshFlow')}</button>
    </div>}
    {locateUnavailable && <p role="status">{t('unavailable')}</p>}
    {run.status === 'running' && actions.cancelFlowRun && <footer>
      <button type="button" disabled={cancelling} onClick={() => { void handleCancel() }}>
        {t(cancelling ? 'cancellingFlow' : 'cancelFlow')}
      </button>
    </footer>}
  </section>
}
