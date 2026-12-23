import { collectSectionMemberIds } from '@hua/canvas'
import { isBusyRuntimeState } from './node-runtime.ts'
import { GroupActions, MoveGlyph, RunSlot } from './node-toolbar.tsx'
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CanvasNode, GenTaskStatus } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import { canConvertCanvasGroupMode, formatRunSectionLabel, isSectionNode } from '../sections.ts'
import { localizeGenerationError } from './generation-composer.tsx'
import { GROUP_PADDING_TOP } from './group-layout.ts'
import type { CanvasNodeRuntimeState, CanvasNodeUiProps, HandleSpec, NodeUiDefinition } from './node-registry.ts'
import { nodeSizes } from './node-size.ts'
import { selectionRunTargets } from './selection-run.tsx'
import css from './surface.module.css'

const GROUP_CHROME_GAP = 16
const GROUP_NOTICE_FALLBACK_HEIGHT = 44

/** Aggregate execution summary computed for a `flow_group` and its executable members. */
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

/** Return true when a canvas node participates in flow execution inside a `flow_group`. */
export function isRunnableGroupMember(node: CanvasNode): boolean {
  return node.data.nodeType === 'image_generation' || node.data.nodeType === 'video_generation'
}

/**
 * Aggregate a flow group's own runtime state and its executable members' runtime states
 * into a single group-level status summary.
 * @param groupRuntime - Runtime state directly associated with the `flow_group` ID.
 * @param memberRuntimes - Runtime states of runnable (`image_generation` / `video_generation`) members.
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
    case 'succeeded':
      return summary.runnableTotal > 0
        ? `${t('groupSucceeded')} · ${summary.succeeded}/${summary.runnableTotal}`
        : t('groupSucceeded')
    case 'failed':
      return summary.runnableTotal > 0 && summary.failed > 0
        ? `${t('groupFailed')} · ${summary.failed}/${summary.runnableTotal}`
        : t('groupFailed')
    case 'cancelled':
      return t('cancelled')
    case 'unknown':
      return t('unknown')
    default:
      return null
  }
}

const GroupContainerCard = memo(function GroupContainerCard({
  id,
  node,
  nodes,
  edges,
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
  focusedSectionNodeId,
  onEnterSectionFocus,
  getMemberRuntime,
  subscribeMemberRuntime,
}: CanvasNodeUiProps) {
  const containerRef = useRef<HTMLElement>(null)
  const chromeRef = useRef<HTMLDivElement>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [sectionSubmitting, setSectionSubmitting] = useState(false)
  const [confirmedUnknownSignature, setConfirmedUnknownSignature] = useState<string | undefined>(undefined)
  const hasToolbar = useContext(RunSlot)?.id === id
  const isFlowGroup = node.data.nodeType === 'flow_group'
  const isSection = isSectionNode(node)
  const sectionConfig = isSection ? node.data.config.section : undefined
  const isFocusedSection = isSection && focusedSectionNodeId === id
  const graphNodes = useMemo(
    () => (nodes && nodes.some(item => item.id === id) ? nodes : [node, ...groupMembers]),
    [groupMembers, id, node, nodes],
  )
  const sectionTargets = useMemo(
    () => (isSection ? selectionRunTargets(graphNodes, new Set([id]), edges ?? []) : []),
    [edges, graphNodes, id, isSection],
  )
  const sectionWatchedIds = useMemo(() => {
    if (!isSection) return []
    const memberSet = new Set(collectSectionMemberIds(graphNodes, id))
    return graphNodes
      .filter(item => item.id !== id && memberSet.has(item.id) && (isRunnableGroupMember(item) || item.data.nodeType === 'flow_group'))
      .map(item => item.id)
  }, [graphNodes, id, isSection])
  const runnableIds = useMemo(
    () => (isSection ? sectionWatchedIds : groupMembers.filter(isRunnableGroupMember).map(member => member.id)),
    [groupMembers, isSection, sectionWatchedIds],
  )
  const memberRuntimes = useMemberRuntimes(runnableIds, getMemberRuntime, subscribeMemberRuntime)
  const summary = useMemo(
    () => (isFlowGroup ? summarizeGroupRun(runtime, memberRuntimes) : {
      status: 'idle' as const,
      runnableTotal: 0,
      succeeded: 0,
      running: 0,
      queued: 0,
      failed: 0,
      cancelled: 0,
      unknown: 0,
    }),
    [isFlowGroup, memberRuntimes, runtime],
  )

  const unconfirmedUnknownTargets = useMemo(() => {
    if (!isFlowGroup) return []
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
  }, [id, isFlowGroup, memberRuntimes, runnableIds, runtime])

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
    isFlowGroup
    && !isBusy
    && unknownSignature
    && confirmedUnknownSignature !== unknownSignature,
  )
  const statusLabel = isFlowGroup ? renderStatusLabel(summary, t) : null
  const canRunGroup = Boolean(
    isFlowGroup
    && flows?.runGroup
    && runnableIds.length > 0
    && (runStateSync === undefined || runStateSync === 'ready')
    && !isBusy
    && !needsUnknownConfirmation,
  )
  const canCancelGroup = Boolean(
    isFlowGroup
    && flows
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
    if (!flows?.runGroup || !canRunGroup) return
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
  }, [canRunGroup, flows, id, t])

  const handleCancelGroup = useCallback(async () => {
    if (!flows || !summary.runId || !canCancelGroup) return
    setActionError(null)
    try {
      await flows.cancel(summary.runId)
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('groupCancelError'))
    }
  }, [canCancelGroup, flows, summary.runId, t])

  const sectionBusy = isSection && (sectionSubmitting || memberRuntimes.some(isBusyRuntimeState))
  const sectionHasUnconfirmedUnknown = isSection && memberRuntimes.some(
    state => state?.status === 'unknown' && !state.unknownConfirmed,
  )
  const canRunSection = Boolean(
    isSection
    && flows
    && sectionTargets.length > 0
    && (flows.runGroup || !sectionTargets.some(target => 'groupId' in target))
    && (runStateSync === undefined || runStateSync === 'ready')
    && !sectionBusy
    && !sectionHasUnconfirmedUnknown,
  )
  const handleRunSection = useCallback(async () => {
    if (!flows || !canRunSection) return
    setActionError(null)
    setSectionSubmitting(true)
    try {
      for (const target of sectionTargets) {
        if ('groupId' in target) await flows.runGroup?.(target)
        else await flows.run(target)
      }
    } catch (error) {
      const hasKnownCode = (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string')
        || (error instanceof Error && /\bHUA_(?:GEN|FLOW|CANVAS)_[A-Z0-9_]+\b/.test(error.message))
      setActionError(
        hasKnownCode
          ? localizeGenerationError(error, t, false)
          : (error instanceof Error ? error.message : t('groupRunError')),
      )
    } finally {
      setSectionSubmitting(false)
    }
  }, [canRunSection, flows, sectionTargets, t])
  const handleEnterSection = useCallback(() => {
    onEnterSectionFocus?.(id)
  }, [id, onEnterSectionFocus])

  const modeDisabledReason = useMemo(() => {
    if (isSection) return undefined
    const targetKind = isFlowGroup ? 'node_group' : 'flow_group'
    const conversionAllowed = canConvertCanvasGroupMode(graphNodes, id, targetKind)
    if (conversionAllowed) return undefined
    return isFlowGroup ? t('nestedMode') : t('hasGroupsMode')
  }, [graphNodes, id, isFlowGroup, isSection, t])

  const errorMessage = actionError ?? summary.error ?? null
  const warningMessage = needsUnknownConfirmation ? t('unknownRetryWarning') : null
  const effectiveCollapsed = !isSection && groupCollapsed

  useLayoutEffect(() => {
    if (!onGroupLayoutChange) return
    const report = () => {
      if (effectiveCollapsed) {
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
    const target = effectiveCollapsed ? containerRef.current : chromeRef.current
    if (!target || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(report)
    observer.observe(target)
    return () => {
      observer.disconnect()
    }
  }, [effectiveCollapsed, errorMessage, id, onGroupLayoutChange, warningMessage])

  useEffect(() => () => {
    onGroupLayoutChange?.(id, {})
  }, [id, onGroupLayoutChange])

  if (isSection) {
    const runSectionLabel = formatRunSectionLabel(t('runSection'), sectionTargets.length)
    return (
      <section
        ref={containerRef}
        className={`${css.groupContainer} ${css.sectionGroupContainer}`}
        data-group-kind={node.data.nodeType}
        data-section-kind={sectionConfig?.kind}
        data-group-id={id}
        data-group-collapsed="false"
        data-group-status={sectionBusy ? 'running' : 'idle'}
        data-selected={selected ? 'true' : 'false'}
      >
        {selected && (
          <GroupActions
            id={id}
            flow={false}
            canRun={false}
            busy={sectionBusy}
            run={handleRunSection}
            ungroup={undefined}
            t={t}
            section={{
              runLabel: runSectionLabel,
              canRun: canRunSection,
              isFocused: isFocusedSection,
              onRun: handleRunSection,
              ...(onEnterSectionFocus ? { onEnter: handleEnterSection } : {}),
            }}
          />
        )}
        <div ref={chromeRef} className={css.groupChrome} data-group-chrome="true">
          <header className={`${css.groupHeader} ${css.sectionGroupHeader}`} data-group-header="true">
            <MoveGlyph size={14} strokeWidth={1.9} className={css.sectionGripIcon} />
            <strong className={css.groupTitle} title={node.data.title}>{node.data.title}</strong>
          </header>
          {errorMessage && (
            <div className={`${css.groupNoticeStack} nodrag nopan`} data-group-notice-stack="true">
              <div className={`${css.groupNoticeBanner} ${css.groupErrorBanner}`} role="alert" data-group-error="true">
                {errorMessage}
              </div>
            </div>
          )}
        </div>
        <div className={css.groupBody} />
      </section>
    )
  }

  return (
    <section
      ref={containerRef}
      className={`${css.groupContainer} ${isFlowGroup ? css.flowGroupContainer : ''} ${groupCollapsed ? css.groupCollapsed : ''}`}
      data-group-kind={node.data.nodeType}
      data-group-id={id}
      data-group-collapsed={groupCollapsed ? 'true' : 'false'}
      data-group-status={summary.status}
      data-selected={selected ? 'true' : 'false'}
    >
      {selected && <GroupActions id={id} flow={isFlowGroup} canRun={canRunGroup} t={t}
        busy={isBusy || memberRuntimes.some(isBusyRuntimeState)} run={handleRunGroup} ungroup={onUngroup}
        modeDisabledReason={modeDisabledReason} />}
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
          <span className={css.groupKindBadge}>
            {isFlowGroup ? t('flowGroupLabel') : t('nodeGroupLabel')}
          </span>
          <span className={css.groupMemberCount} data-group-member-count={groupMembers.length}>
            {`${groupMembers.length} ${t('groupMembers')}`}
          </span>
        </div>
        <div className={`${css.groupActions} nodrag nopan`}>
          {statusLabel && (
            <span
              className={`${css.groupStatusBadge} ${
                summary.status === 'failed' ? css.groupStatusFailed
                  : summary.status === 'succeeded' ? css.groupStatusSucceeded
                  : isBusy ? css.groupStatusRunning
                  : css.groupStatusMuted
              }`}
              data-group-run-status={summary.status}
              title={errorMessage ?? statusLabel}
            >
              {statusLabel}
            </span>
          )}
          {isFlowGroup && (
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
                {!hasToolbar && <button
                  type="button"
                  className={`${css.groupActionButton} ${css.groupRunButton}`}
                  data-action="run-group"
                  disabled={!canRunGroup}
                  title={
                    needsUnknownConfirmation
                      ? t('unknownRetryWarning')
                      : (runnableIds.length === 0 ? t('groupNoRunnableMembers') : t('runGroup'))
                  }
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
            {isFlowGroup
              ? `${groupMembers.length} ${t('groupMembers')} · ${runnableIds.length} ${t('groupRunnableMembers')}`
              : `${groupMembers.length} ${t('groupMembers')}`}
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

/** Built-in memoized container card for executable `flow_group` canvas nodes. */
export const FlowGroupNodeCard = memo(function FlowGroupNodeCard(props: CanvasNodeUiProps) {
  if (props.node.data.nodeType !== 'flow_group') return null
  return <GroupContainerCard {...props} />
})

/** Built-in memoized container card for visual `node_group` canvas nodes. */
export const NodeGroupNodeCard = memo(function NodeGroupNodeCard(props: CanvasNodeUiProps) {
  if (props.node.data.nodeType !== 'node_group') return null
  return <GroupContainerCard {...props} />
})

const NO_GROUP_HANDLES: HandleSpec[] = []

/** Built-in NodeUiDefinition for executable `flow_group` container nodes. */
export const flowGroupNodeDefinition: NodeUiDefinition = {
  type: 'flow_group',
  render: FlowGroupNodeCard,
  defaultSize: nodeSizes.flow_group,
  handles: () => NO_GROUP_HANDLES,
}

/** Built-in NodeUiDefinition for visual `node_group` container nodes. */
export const nodeGroupNodeDefinition: NodeUiDefinition = {
  type: 'node_group',
  render: NodeGroupNodeCard,
  defaultSize: nodeSizes.node_group,
  handles: () => NO_GROUP_HANDLES,
}
