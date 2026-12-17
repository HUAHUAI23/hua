import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import type { CanvasNode, GenTaskStatus } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import { isBusyRuntimeState } from './node-runtime.ts'
import type { CanvasNodeRuntimeState, CanvasNodeUiProps, HandleSpec, NodeUiDefinition } from './node-registry.ts'
import css from './surface.module.css'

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
  const runnableTotal = memberRuntimes.length
  let succeeded = 0
  let running = 0
  let queued = 0
  let failed = 0
  let cancelled = 0
  let unknown = 0
  let firstError = groupRuntime?.error
  let activeRunId = groupRuntime?.runId

  for (const state of memberRuntimes) {
    if (!state) continue
    if (!activeRunId && isBusyRuntimeState(state) && state.runId) {
      activeRunId = state.runId
    }
    if (!firstError && state.error) {
      firstError = state.error
    }
    if (state.status === 'succeeded') succeeded += 1
    else if (state.status === 'running' || state.status === 'downloading') running += 1
    else if (state.status === 'queued') queued += 1
    else if (state.status === 'failed') failed += 1
    else if (state.status === 'cancelled') cancelled += 1
    else if (state.status === 'unknown') unknown += 1
  }

  let status: GroupRunSummary['status'] = 'idle'
  if (groupRuntime?.cancelling) {
    status = 'cancelling'
  } else if (groupRuntime?.submitting) {
    status = 'submitting'
  } else if (groupRuntime?.status) {
    status = groupRuntime.status
  } else if (running > 0) {
    status = 'running'
  } else if (queued > 0) {
    status = 'queued'
  } else if (unknown > 0) {
    status = 'unknown'
  } else if (failed > 0) {
    status = 'failed'
  } else if (cancelled > 0) {
    status = 'cancelled'
  } else if (runnableTotal > 0 && succeeded === runnableTotal) {
    status = 'succeeded'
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
  selected,
  t,
  runtime,
  runStateSync,
  flows,
  groupCollapsed = false,
  groupMembers = [],
  onToggleGroupCollapse,
  onUngroup,
  getMemberRuntime,
  subscribeMemberRuntime,
}: CanvasNodeUiProps) {
  const [actionError, setActionError] = useState<string | null>(null)
  const isFlowGroup = node.data.nodeType === 'flow_group'
  const runnableIds = useMemo(
    () => (isFlowGroup ? groupMembers.filter(isRunnableGroupMember).map(member => member.id) : []),
    [groupMembers, isFlowGroup],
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

  const isBusy = summary.status === 'submitting'
    || summary.status === 'cancelling'
    || summary.status === 'running'
    || summary.status === 'queued'
    || summary.status === 'downloading'
  const statusLabel = isFlowGroup ? renderStatusLabel(summary, t) : null
  const canRunGroup = Boolean(
    isFlowGroup
    && flows?.runGroup
    && runnableIds.length > 0
    && (runStateSync === undefined || runStateSync === 'ready')
    && !isBusy,
  )
  const canCancelGroup = Boolean(
    isFlowGroup
    && flows
    && isBusy
    && summary.runId
    && summary.status !== 'cancelling',
  )

  const handleRunGroup = useCallback(async () => {
    if (!flows?.runGroup || !canRunGroup) return
    setActionError(null)
    try {
      await flows.runGroup({ groupId: id })
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('groupRunError'))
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

  const errorMessage = actionError ?? summary.error ?? null

  return (
    <section
      className={`${css.groupContainer} ${isFlowGroup ? css.flowGroupContainer : css.nodeGroupContainer} ${groupCollapsed ? css.groupCollapsed : ''}`}
      data-group-kind={node.data.nodeType}
      data-group-id={id}
      data-group-collapsed={groupCollapsed ? 'true' : 'false'}
      data-group-status={summary.status}
      data-selected={selected ? 'true' : 'false'}
    >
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
          <strong className={css.groupTitle}>{node.data.title}</strong>
          <span className={`${css.groupKindBadge} ${isFlowGroup ? css.flowGroupBadge : css.nodeGroupBadge}`}>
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
              <button
                type="button"
                className={`${css.groupActionButton} ${css.groupRunButton}`}
                data-action="run-group"
                disabled={!canRunGroup}
                title={runnableIds.length === 0 ? t('groupNoRunnableMembers') : t('runGroup')}
                onClick={() => { void handleRunGroup() }}
              >
                {t('runGroup')}
              </button>
            )
          )}
          {onUngroup && (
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
      {groupCollapsed ? (
        <div className={css.groupCollapsedSummary} data-group-collapsed-summary="true">
          <span>
            {isFlowGroup
              ? `${groupMembers.length} ${t('groupMembers')} · ${runnableIds.length} ${t('groupRunnableMembers')}`
              : `${groupMembers.length} ${t('groupMembers')}`}
          </span>
          {errorMessage && (
            <span className={css.groupErrorText} role="alert">{errorMessage}</span>
          )}
        </div>
      ) : (
        <div className={css.groupBody}>
          {errorMessage && (
            <div className={css.groupErrorBanner} role="alert" data-group-error="true">
              {errorMessage}
            </div>
          )}
        </div>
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
  defaultSize: { w: 360, h: 220 },
  handles: () => NO_GROUP_HANDLES,
}

/** Built-in NodeUiDefinition for visual `node_group` container nodes. */
export const nodeGroupNodeDefinition: NodeUiDefinition = {
  type: 'node_group',
  render: NodeGroupNodeCard,
  defaultSize: { w: 360, h: 220 },
  handles: () => NO_GROUP_HANDLES,
}
