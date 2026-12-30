import { collectGroupRunIds } from '@hua/canvas'
import { missingInputNames, RunEstimate, useRunPrice } from './run-price.tsx'
import { isBusyRuntimeState } from './node-runtime.ts'
import { GroupActions, RunSlot } from './node-toolbar.tsx'
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { GenTaskStatus } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import { localizeGenerationError } from './generation-composer.tsx'
import { GROUP_PADDING_TOP } from './group-layout.ts'
import type { CanvasNodeRuntimeState, CanvasNodeUiProps, HandleSpec, NodeUiDefinition } from './node-registry.ts'
import { nodeSizes } from './node-size.ts'
import css from './surface.module.css'

const GROUP_CHROME_GAP = 16
const GROUP_NOTICE_FALLBACK_HEIGHT = 44

/** Aggregate execution summary computed for a group and its executable members, including nested groups. */
export interface GroupRunSummary {
  readonly status: 'idle' | 'submitting' | 'cancelling' | GenTaskStatus
  readonly runId?: string
  readonly runnableTotal: number
  readonly succeeded: number
  readonly running: number
  readonly queued: number
  readonly failed: number
  readonly cancelled: number
  readonly unknown: number
  readonly error?: string
}

/**
 * Aggregate a group's own runtime state and its executable members' runtime states
 * into a single group-level status summary.
 * @param groupRuntime - Runtime state directly associated with the group ID.
 * @param memberRuntimes - Runtime states of runnable (`image_generation` / `video_generation`) members at any depth.
 * @returns Group-level status, active `runId` (when running), and per-status counts.
 */
export function summarizeGroupRun(
  groupRuntime: CanvasNodeRuntimeState | undefined,
  memberRuntimes: readonly (CanvasNodeRuntimeState | undefined)[],
): GroupRunSummary {
  const fallbackTotal = memberRuntimes.length
  if (!groupRuntime) {
    return {
      status: 'idle',
      runnableTotal: fallbackTotal,
      succeeded: 0,
      running: 0,
      queued: 0,
      failed: 0,
      cancelled: 0,
      unknown: 0,
    }
  }

  const progress = groupRuntime.groupProgress
  const runnableTotal = progress ? progress.total : fallbackTotal
  let succeeded = progress ? progress.succeeded : 0
  let running = progress ? progress.running : 0
  let queued = progress ? progress.queued : 0
  let failed = progress ? progress.failed : 0
  let cancelled = progress ? progress.cancelled : 0
  let unknown = progress ? progress.unknown : 0
  let firstError = groupRuntime.error
  const activeRunId = groupRuntime.runId

  if (!progress && activeRunId) {
    for (const state of memberRuntimes) {
      if (!state || state.runId !== activeRunId) continue
      if (!firstError && state.error) {
        firstError = state.error
      }
      if (state.status === 'succeeded') succeeded += 1
      else if (state.status === 'running' || state.status === 'downloading') running += 1
      else if (state.status === 'queued') queued += 1
      else if (state.status === 'failed') failed += 1
      else if (state.status === 'cancelled' || state.status === 'skipped') cancelled += 1
      else if (state.status === 'unknown') unknown += 1
    }
  }

  // Every member has since run on its own or in another group, so the settled result no longer applies.
  const superseded = groupRuntime.status !== 'unknown' && !isBusyRuntimeState(groupRuntime)
    && memberRuntimes.some(state => state?.runId) && !memberRuntimes.some(state => state?.runId === activeRunId)
  if (activeRunId && superseded) return summarizeGroupRun(undefined, memberRuntimes)

  let status: GroupRunSummary['status'] = 'idle'
  if (groupRuntime.cancelling) {
    status = 'cancelling'
  } else if (groupRuntime.submitting) {
    status = 'submitting'
  } else if (groupRuntime.status) {
    status = groupRuntime.status === 'skipped' ? 'cancelled' : groupRuntime.status
  }

  return {
    status,
    ...(activeRunId ? { runId: activeRunId } : {}),
    runnableTotal,
    succeeded,
    running,
    queued,
    failed,
    cancelled,
    unknown,
    ...(firstError ? { error: firstError } : {}),
  }
}

function useMemberRuntimes(
  memberIds: readonly NodeId[],
  getRuntime?: (id: NodeId) => CanvasNodeRuntimeState | undefined,
  subscribeRuntime?: (id: NodeId, listener: () => void) => () => void,
): readonly (CanvasNodeRuntimeState | undefined)[] {
  const [version, setVersion] = useState(0)
  const key = memberIds.join(',')
  useEffect(() => {
    if (!subscribeRuntime || memberIds.length === 0) return
    const unsubs = memberIds.map(id => subscribeRuntime(id, () => { setVersion(value => value + 1) }))
    return () => {
      for (const unsub of unsubs) unsub()
    }
  }, [key, memberIds, subscribeRuntime])

  return useMemo(() => {
    void version
    return getRuntime ? memberIds.map(id => getRuntime(id)) : []
  }, [getRuntime, memberIds, version])
}

function renderStatusLabel(
  summary: GroupRunSummary,
  t: CanvasNodeUiProps['t'],
): string | null {
  switch (summary.status) {
    case 'idle':
      return null
    case 'submitting':
      return t('submitting')
    case 'cancelling':
      return t('cancelling')
    case 'running':
    case 'downloading':
      return summary.runnableTotal > 0
        ? `${t('groupRunning')} · ${summary.succeeded}/${summary.runnableTotal}`
        : t('groupRunning')
    case 'queued':
      return summary.runnableTotal > 0
        ? `${t('queued')} · ${summary.succeeded}/${summary.runnableTotal}`
        : t('queued')
    case 'failed':
      return summary.runnableTotal > 0 && summary.failed > 0
        ? `${t('groupFailed')} · ${summary.failed}/${summary.runnableTotal}`
        : t('groupFailed')
    default:
      return null
  }
}

const GroupContainerCard = memo(function GroupContainerCard({
  id,
  node,
  nodes,
  edges,
  billing,
  quoteNode,
  selected,
  t,
  runtime,
  runStateSync,
  flows,
  groupCollapsed = false,
  groupMembers = [],
  onToggleGroupCollapse,
  onUngroup,
  onGroupLayoutChange,
  getMemberRuntime,
  subscribeMemberRuntime,
}: CanvasNodeUiProps) {
  const containerRef = useRef<HTMLElement>(null)
  const chromeRef = useRef<HTMLDivElement>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [confirmedUnknownSignature, setConfirmedUnknownSignature] = useState<string | undefined>(undefined)
  const hasToolbar = useContext(RunSlot)?.id === id
  const graphNodes = useMemo(
    () => (nodes && nodes.some(item => item.id === id) ? nodes : [node, ...groupMembers]),
    [groupMembers, id, node, nodes],
  )
  const runnableIds = useMemo(
    () => collectGroupRunIds(graphNodes, id),
    [graphNodes, id],
  )
  const missingNames = useMemo(
    () => missingInputNames(graphNodes, edges ?? [], runnableIds, t),
    [edges, graphNodes, runnableIds, t],
  )
  const missing = missingNames && t('groupMissingInputs', { names: missingNames })
  const pricedMembers = useMemo(() => {
    if (!flows?.runGroup || missing) return []
    const members = new Set(runnableIds)
    return graphNodes.filter(item => members.has(item.id))
  }, [flows, graphNodes, missing, runnableIds])
  const price = useRunPrice({ billing, quoteNode }, pricedMembers, t, edges)
  const memberRuntimes = useMemberRuntimes(runnableIds, getMemberRuntime, subscribeMemberRuntime)
  const summary = useMemo(
    () => summarizeGroupRun(runtime, memberRuntimes),
    [memberRuntimes, runtime],
  )

  const unconfirmedUnknownTargets = useMemo(() => {
    const targets: Array<{ readonly nodeId: NodeId; readonly runId?: string }> = []
    if (runtime?.status === 'unknown' && !runtime.unknownConfirmed) {
      targets.push({ nodeId: id, ...(runtime.runId !== undefined ? { runId: runtime.runId } : {}) })
    }
    for (let i = 0; i < runnableIds.length; i += 1) {
      const memberId = runnableIds[i]
      const state = memberRuntimes[i]
      if (memberId && state?.status === 'unknown' && !state.unknownConfirmed) {
        targets.push({ nodeId: memberId, ...(state.runId !== undefined ? { runId: state.runId } : {}) })
      }
    }
    return targets
  }, [id, memberRuntimes, runnableIds, runtime])

  const unknownSignature = useMemo(
    () => unconfirmedUnknownTargets.map(target => `${target.nodeId}:${target.runId ?? 'unknown'}`).join('|'),
    [unconfirmedUnknownTargets],
  )

  const isBusy = summary.status === 'submitting'
    || summary.status === 'cancelling'
    || summary.status === 'running'
    || summary.status === 'queued'
    || summary.status === 'downloading'
  const needsUnknownConfirmation = Boolean(
    !isBusy
    && unknownSignature
    && confirmedUnknownSignature !== unknownSignature,
  )
  const statusLabel = renderStatusLabel(summary, t)
  const canRunGroup = Boolean(
    flows?.runGroup
    && runnableIds.length > 0
    && (runStateSync === undefined || runStateSync === 'ready')
    && !isBusyRuntimeState(runtime)
    && !isBusy
    // A parent group can own a run that includes these members.
    && !memberRuntimes.some(isBusyRuntimeState)
    && !needsUnknownConfirmation
    && !missing,
  )
  const canCancelGroup = Boolean(
    flows
    && isBusy
    && summary.runId
    && summary.status !== 'cancelling',
  )

  const handleConfirmUnknown = useCallback(() => {
    if (!unknownSignature) return
    setActionError(null)
    setConfirmedUnknownSignature(unknownSignature)
    for (const target of unconfirmedUnknownTargets) {
      flows?.confirmUnknown?.(target)
    }
  }, [flows, unconfirmedUnknownTargets, unknownSignature])

  const handleRunGroup = useCallback(async () => {
    if (!flows?.runGroup || !canRunGroup || !price.ready()) return
    setActionError(null)
    try {
      await flows.runGroup({ groupId: id })
    } catch (error) {
      const hasKnownCode = (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string')
        || (error instanceof Error && /\bHUA_(?:GEN|FLOW|CANVAS)_[A-Z0-9_]+\b/.test(error.message))
      setActionError(
        hasKnownCode
          ? localizeGenerationError(error, t, false)
          : (error instanceof Error ? error.message : t('groupRunError')),
      )
    }
  }, [canRunGroup, flows, id, price, t])

  const handleCancelGroup = useCallback(async () => {
    if (!flows || !summary.runId || !canCancelGroup) return
    setActionError(null)
    try {
      await flows.cancel(summary.runId)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('groupCancelError'))
    }
  }, [canCancelGroup, flows, summary.runId, t])

  const errorMessage = actionError ?? summary.error ?? null
  const warningMessage = needsUnknownConfirmation ? t('unknownRetryWarning') : null

  useLayoutEffect(() => {
    if (!onGroupLayoutChange) return
    const report = () => {
      if (groupCollapsed) {
        const measured = containerRef.current?.offsetHeight ?? 0
        onGroupLayoutChange(id, measured > 0 ? { collapsedHeight: Math.ceil(measured) } : {})
        return
      }
      const measured = chromeRef.current?.offsetHeight ?? 0
      const noticeCount = (warningMessage ? 1 : 0) + (errorMessage ? 1 : 0)
      const fallback = noticeCount > 0
        ? GROUP_PADDING_TOP + noticeCount * GROUP_NOTICE_FALLBACK_HEIGHT
        : GROUP_PADDING_TOP
      const topInset = measured > 0
        ? Math.max(GROUP_PADDING_TOP, Math.ceil(measured) + GROUP_CHROME_GAP)
        : fallback
      onGroupLayoutChange(id, topInset > GROUP_PADDING_TOP ? { topInset } : {})
    }
    report()
    const target = groupCollapsed ? containerRef.current : chromeRef.current
    if (!target || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(report)
    observer.observe(target)
    return () => {
      observer.disconnect()
    }
  }, [groupCollapsed, errorMessage, id, onGroupLayoutChange, warningMessage])

  useEffect(() => () => {
    onGroupLayoutChange?.(id, {})
  }, [id, onGroupLayoutChange])

  return (
    <section
      ref={containerRef}
      className={`${css.groupContainer} ${groupCollapsed ? css.groupCollapsed : ''}`}
      data-group-id={id}
      data-group-collapsed={groupCollapsed ? 'true' : 'false'}
      data-group-status={summary.status}
      data-selected={selected ? 'true' : 'false'}
    >
      {selected && <GroupActions price={price} id={id} missing={missing} runnable={runnableIds.length > 0} canRun={canRunGroup} t={t}
        busy={isBusy || memberRuntimes.some(isBusyRuntimeState)} run={handleRunGroup} ungroup={onUngroup} />}
      <div ref={chromeRef} className={css.groupChrome} data-group-chrome="true">
        <header className={css.groupHeader} data-group-header="true">
        <button
          type="button"
          className={`${css.groupIconButton} nodrag nopan`}
          data-action="toggle-collapse"
          aria-expanded={!groupCollapsed}
          aria-label={groupCollapsed ? t('expandGroup') : t('collapseGroup')}
          title={groupCollapsed ? t('expandGroup') : t('collapseGroup')}
          onClick={() => { onToggleGroupCollapse?.(id) }}
        >
          <span aria-hidden="true">{groupCollapsed ? '▸' : '▾'}</span>
        </button>
        <div className={css.groupTitleBlock}>
          <strong className={css.groupTitle} title={node.data.title}>{node.data.title}</strong>
          <span className={css.groupMemberCount} data-group-member-count={groupMembers.length}>
            {`${groupMembers.length} ${t('groupMembers')}`}
          </span>
        </div>
        <div className={`${css.groupActions} nodrag nopan`}>
          {statusLabel && (
            <span
              className={`${css.groupStatusBadge} ${
                summary.status === 'failed' ? css.groupStatusFailed
                  : isBusy ? css.groupStatusRunning
                  : css.groupStatusMuted
              }`}
              data-group-run-status={summary.status}
              title={errorMessage ?? statusLabel}
            >
              {statusLabel}
            </span>
          )}
          {(isBusy || runnableIds.length > 0) && (
            isBusy ? (
              <button
                type="button"
                className={`${css.groupActionButton} ${css.groupCancelButton}`}
                data-action="cancel-group-run"
                disabled={!canCancelGroup}
                onClick={() => { void handleCancelGroup() }}
              >
                {summary.status === 'cancelling' ? t('cancelling') : t('cancelGroupRun')}
              </button>
            ) : (
              <>
                {needsUnknownConfirmation && (
                  <button
                    type="button"
                    className={`${css.groupActionButton} ${css.groupConfirmButton}`}
                    data-action="confirm-group-unknown"
                    onClick={handleConfirmUnknown}
                  >
                    {t('confirmUnknownRetry')}
                  </button>
                )}
                {!hasToolbar && <RunEstimate price={price} missing={missing} t={t} />}
                {!hasToolbar && <button
                  type="button"
                  className={`${css.groupActionButton} ${css.groupRunButton}`}
                  data-action="run-group"
                  disabled={!canRunGroup || !price.ready()}
                  title={needsUnknownConfirmation ? t('unknownRetryWarning') : missing ?? t('runGroup')}
                  onClick={() => { void handleRunGroup() }}
                >
                  {t('runGroup')}
                </button>}
              </>
            )
          )}
          {onUngroup && !hasToolbar && (
            <button
              type="button"
              className={css.groupActionButton}
              data-action="ungroup"
              aria-label={t('ungroup')}
              title={t('ungroup')}
              onClick={() => { onUngroup(id) }}
            >
              {t('ungroup')}
            </button>
          )}
        </div>
        </header>
        {!groupCollapsed && (warningMessage || errorMessage) && (
          <div className={`${css.groupNoticeStack} nodrag nopan`} data-group-notice-stack="true">
            {warningMessage && (
              <div className={`${css.groupNoticeBanner} ${css.groupWarningBanner}`} role="alert" data-group-unknown-warning="true">
                {warningMessage}
              </div>
            )}
            {errorMessage && (
              <div className={`${css.groupNoticeBanner} ${css.groupErrorBanner}`} role="alert" data-group-error="true">
                {errorMessage}
              </div>
            )}
          </div>
        )}
      </div>
      {groupCollapsed ? (
        <div className={`${css.groupCollapsedSummary} nodrag nopan`} data-group-collapsed-summary="true">
          <span>
            {`${groupMembers.length} ${t('groupMembers')} · ${runnableIds.length} ${t('groupRunnableMembers')}`}
          </span>
          {warningMessage && (
            <div className={`${css.groupNoticeBanner} ${css.groupWarningBanner}`} role="alert" data-group-unknown-warning="true">
              {warningMessage}
            </div>
          )}
          {errorMessage && (
            <div className={`${css.groupNoticeBanner} ${css.groupErrorBanner}`} role="alert" data-group-error="true">
              {errorMessage}
            </div>
          )}
        </div>
      ) : (
        <div className={css.groupBody} />
      )}
    </section>
  )
})

/** Built-in memoized container card for group canvas nodes. */
export const GroupNodeCard = memo(function GroupNodeCard(props: CanvasNodeUiProps) {
  if (props.node.data.nodeType !== 'node_group') return null
  return <GroupContainerCard {...props} />
})

const NO_GROUP_HANDLES: HandleSpec[] = []

/** Built-in NodeUiDefinition for group container nodes. */
export const groupNodeDefinition: NodeUiDefinition = {
  type: 'node_group',
  render: GroupNodeCard,
  defaultSize: nodeSizes.node_group,
  handles: () => NO_GROUP_HANDLES,
}
