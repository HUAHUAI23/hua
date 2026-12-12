import { useCallback, useEffect, useRef, useState } from 'react'
import { canRecompileAssetPlanItem, type AgentPlanStatus, type PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import type { ChatPlanPart } from '@mina/contracts/modules/chat'
import type { CanvasSection } from '@mina/contracts/modules/canvas'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { recompileAssetPlan } from '../api/agent-client'
import { createChatMessage } from '../api/chat-client'
import { agentKeys } from '../api/chat-keys'
import { storyAssetKeys } from '../../../story-assets/api/story-assets-keys'
import { Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { isPlanProjectionComplete, planItemCounts, planItemIssueCount, planItemErrorMessages, planItemRetryTarget, planRetryRequest } from '../plan/agent-plan-card-view'
import { useAgentPlan, useInsertPlanItems, type InsertPlanOptions, type InsertPlanResult } from '../plan/use-insert-plan'
import { sectionTitle } from '../../domain/canvas-sections'
import { useCanvasStore } from '../../store/canvas-store'
import { useWorkflowCanvasSynced } from '../../sync/yjs/use-workflow-canvas-synced'

const statusLabel = (m: WebMessages, status: AgentPlanStatus | PlanItem['status']): string => {
  if (status === 'planned') {
    return m.workflow_canvas_agent_plan_status_planned()
  }
  if (status === 'blocked') {
    return m.workflow_canvas_agent_plan_status_blocked()
  }
  if (status === 'partial') {
    return m.workflow_canvas_agent_plan_status_partial()
  }
  return m.workflow_canvas_agent_plan_status_failed()
}

const statusToneClass = (status: AgentPlanStatus | PlanItem['status']): string => {
  if (status === 'planned') {
    return 'bg-foreground/70'
  }
  if (status === 'failed') {
    return 'bg-destructive'
  }
  return 'bg-muted-foreground'
}

const statusTextClass = (status: AgentPlanStatus | PlanItem['status']): string => {
  if (status === 'failed') {
    return 'text-destructive'
  }
  if (status === 'blocked' || status === 'partial') {
    return 'text-muted-foreground'
  }
  return 'text-foreground-quaternary'
}

function StatusDot({ status }: { status: AgentPlanStatus | PlanItem['status'] }) {
  return (
    <span
      aria-hidden="true"
      className={cn('size-1.5 flex-none rounded-full ring-2 ring-popover', statusToneClass(status))}
    />
  )
}

function MissingMaterialSummary({ item }: { item: PlanItem }) {
  const m = useMessages()
  const refs = item.report.blockedRefs
  if (refs.length === 0) {
    return null
  }
  const preview = refs.slice(0, 3).map((ref) => ref.label).join(' / ')
  const extra = refs.length > 3 ? ` +${refs.length - 3}` : ''
  return (
    <div className="mt-1 flex min-w-0 items-center gap-1.5 border-l border-border pl-2 text-xs leading-4 text-muted-foreground">
      <span className="flex-none">{m.workflow_canvas_agent_plan_missing_materials()}</span>
      <span className="min-w-0 truncate text-foreground-secondary">{preview}{extra}</span>
    </div>
  )
}

/** The shot opens on a generated still; the production model's own reason, shown as written. */
function KeyframeNote({ item }: { item: PlanItem }) {
  const m = useMessages()
  const keyframe = item.report.keyframe
  if (!keyframe) {
    return null
  }
  return (
    <div className="mt-1 flex min-w-0 items-center gap-1.5 border-l border-border pl-2 text-xs leading-4 text-muted-foreground">
      <span className="flex-none">{m.workflow_canvas_agent_plan_keyframe()}</span>
      {keyframe.reason ? <span className="min-w-0 truncate text-foreground-secondary" title={keyframe.reason}>{keyframe.reason}</span> : null}
    </div>
  )
}

/** What the compiler changed; the record of why an image was planned is not a change. */
const adjustmentCount = (item: PlanItem): number => item.report.adjustments.filter(adjustment => adjustment.code !== 'image_planned').length

function PlanItemMeta({ item }: { item: PlanItem }) {
  const m = useMessages()
  const meta = [
    item.report.durationSeconds
      ? m.workflow_canvas_agent_plan_item_duration({ seconds: item.report.durationSeconds })
      : undefined,
    adjustmentCount(item) > 0
      ? m.workflow_canvas_agent_plan_item_adjustments({ count: adjustmentCount(item) })
      : undefined,
    planItemIssueCount(item) > 0
      ? m.workflow_canvas_agent_plan_item_issues({ count: planItemIssueCount(item) })
      : undefined,
  ].filter(Boolean)
  if (meta.length === 0) {
    return null
  }
  return (
    <span className="hidden min-w-0 truncate text-xs text-foreground-quaternary sm:inline">
      {meta.join(' · ')}
    </span>
  )
}

function PlanItemErrors({ item }: { item: PlanItem }) {
  const m = useMessages()
  return planItemErrorMessages(item, m).map(message => (
    <p className="border-l border-destructive/40 pl-2 text-xs leading-5 text-destructive" key={message}>
      {message}
    </p>
  ))
}

export function AgentPlanCard({
  autoProject = false,
  part,
  section,
  threadId,
}: {
  autoProject?: boolean
  part: ChatPlanPart
  section?: CanvasSection
  threadId?: string
}) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const planQuery = useAgentPlan(part.planId)
  const sectionKey = section ? `${section.kind}:${section.episodeId}` : ''
  const canvasWorkflowId = useCanvasStore((state) => state.workflowId)
  const removeGraphNodes = useCanvasStore((state) => state.removeGraphNodes)
  const canvasReady = useWorkflowCanvasSynced(canvasWorkflowId)
  const insertPlanItems = useInsertPlanItems(section, section
    ? sectionTitle(section, {
        assets: m.workflow_canvas_section_episode_assets(),
        shots: m.workflow_canvas_section_episode_shots(),
      })
    : undefined)
  const [lastInsert, setLastInsert] = useState<InsertPlanResult | undefined>(undefined)
  const [insertFailed, setInsertFailed] = useState(false)

  const recompile = useMutation({
    mutationFn: () => recompileAssetPlan(part.planId),
    onSuccess: ({ item }) => {
      queryClient.setQueryData(agentKeys.plan(part.planId), item)
      void queryClient.invalidateQueries({ queryKey: storyAssetKeys.all })
      try {
        setLastInsert(insertPlanItems(item))
        setInsertFailed(false)
      } catch {
        setInsertFailed(true)
      }
    },
  })

  const plan = planQuery.data
  const items = plan?.planGraph?.items ?? []
  const insertableItems = items.filter((item) => item.status !== 'failed' && item.nodes.length > 0)
  const counts = planItemCounts(part, items, insertableItems.length)
  const keyframeCount = items.filter(item => item.report.keyframe).length

  // A failed item is re-planned on its own; the new run's plan lands in the
  // same section, so nothing here needs to change once it is submitted.
  const retryableItems = threadId && section ? items.filter((item) => planItemRetryTarget(part.chainKey, item)) : []
  const [retryPending, setRetryPending] = useState<ReadonlySet<string>>(() => new Set())
  const [retrySubmitted, setRetrySubmitted] = useState<ReadonlySet<string>>(() => new Set())
  const [retryFailed, setRetryFailed] = useState(false)
  const pendingRetryItems = retryableItems.filter((item) => !retrySubmitted.has(item.key))
  const retry = useCallback((targets: readonly PlanItem[]) => {
    if (!threadId || !section || targets.length === 0) return
    const request = planRetryRequest({
      chainKey: part.chainKey,
      clientMessageId: `plan-retry:${part.planId}:${crypto.randomUUID()}`,
      episodeId: section.episodeId,
      items: targets,
      text: (titles) => m.workflow_canvas_agent_plan_retry_prompt({ titles }),
    })
    if (!request) return
    const keys = targets.map((item) => item.key)
    setRetryFailed(false)
    setRetryPending((current) => new Set([...current, ...keys]))
    void createChatMessage(threadId, request)
      .then(() => setRetrySubmitted((current) => new Set([...current, ...keys])))
      .catch(() => setRetryFailed(true))
      .finally(() => setRetryPending((current) => new Set([...current].filter((key) => !keys.includes(key)))))
  }, [m, part.chainKey, part.planId, section, threadId])

  const runInsert = useCallback((itemKeys?: readonly string[], options: InsertPlanOptions = {}) => {
    if (!plan) {
      return
    }
    try {
      setLastInsert(insertPlanItems(plan, itemKeys, options))
      setInsertFailed(false)
    } catch (error) {
      console.error('Plan insertion failed', error)
      setInsertFailed(true)
    }
  }, [insertPlanItems, plan])

  // A section panel projects its own plans: the conversation is the only
  // control surface there, so waiting for a manual "insert" would leave the
  // canvas empty. Projection is idempotent through the section's ledger, and
  // this ref keeps one mount from re-running it while the plan query refreshes.
  const projectedPlanRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!autoProject || !sectionKey || !plan || !canvasReady || insertableItems.length === 0) {
      return
    }
    const runKey = `${plan.id}:${sectionKey}`
    if (projectedPlanRef.current === runKey) {
      return
    }
    projectedPlanRef.current = runKey
    runInsert(undefined, { autoProject: true })
  }, [autoProject, canvasReady, insertableItems.length, plan, runInsert, sectionKey])

  const fullyProjected = isPlanProjectionComplete({
    alreadyProjectedItemCount: lastInsert?.alreadyProjectedItemKeys.length ?? 0,
    autoProject,
    hasSection: Boolean(section),
    insertableItemCount: insertableItems.length,
    projectedItemCount: lastInsert?.report.insertedItemKeys.length ?? 0,
  })

  return (
    <section className="grid w-full gap-2 text-xs leading-5 text-muted-foreground">
      <header className="flex items-center justify-between gap-2 border-b border-border pb-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <StatusDot status={plan?.status ?? part.status} />
          <span className="font-medium text-foreground-secondary">{m.workflow_canvas_agent_plan_title()}</span>
          <span className="font-mono text-xs tabular-nums text-foreground-quaternary">
            {counts.insertable}/{counts.total}
          </span>
          {keyframeCount > 0 ? (
            <span className="hidden text-xs text-foreground-quaternary sm:inline">
              {m.workflow_canvas_agent_plan_keyframes({ count: keyframeCount })}
            </span>
          ) : null}
          {counts.blocked > 0 ? (
            <span className="hidden text-xs text-foreground-quaternary sm:inline">
              {statusLabel(m, 'blocked')} {counts.blocked}
            </span>
          ) : null}
          {counts.failed > 0 ? (
            <span className="hidden text-xs text-destructive sm:inline">
              {statusLabel(m, 'failed')} {counts.failed}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {pendingRetryItems.length > 0 ? (
            <Button size="xs" type="button" variant="outline" className="h-7 px-2 text-xs"
              disabled={pendingRetryItems.some((item) => retryPending.has(item.key))}
              onClick={() => retry(pendingRetryItems)}
              title={m.workflow_canvas_agent_plan_retry_hint()}>
              {pendingRetryItems.some((item) => retryPending.has(item.key)) ? <Loader2 aria-hidden className="size-3 animate-spin" /> : null}
              {m.workflow_canvas_agent_plan_retry_failed({ count: pendingRetryItems.length })}
            </Button>
          ) : null}
          {plan?.chainKey === 'assets.extract' && items.some(canRecompileAssetPlanItem) ? (
            <Button size="xs" type="button" variant="outline" className="h-7 px-2 text-xs"
              disabled={!canvasReady || recompile.isPending} onClick={() => recompile.mutate()}
              title={m.workflow_canvas_agent_plan_recompile_hint()}>
              {recompile.isPending ? <Loader2 aria-hidden className="size-3 animate-spin" /> : null}
              {m.workflow_canvas_agent_plan_recompile_assets()}
            </Button>
          ) : null}
          <Button
            className="h-7 rounded-md border-border px-2 text-xs text-foreground-secondary shadow-none hover:bg-accent hover:text-foreground"
            disabled={!plan || !canvasReady || recompile.isPending || insertableItems.length === 0}
            onClick={() => runInsert()}
            size="xs"
            type="button"
            variant="outline"
          >
            {fullyProjected
              ? m.workflow_canvas_agent_plan_reinsert_all()
              : m.workflow_canvas_agent_plan_insert_all()}
          </Button>
        </div>
      </header>
      {planQuery.isPending ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 aria-hidden className="size-3.5 animate-spin" />
          {m.workflow_canvas_agent_plan_loading()}
        </p>
      ) : null}
      {planQuery.isError ? (
        <p className="text-xs text-destructive">{m.workflow_canvas_agent_plan_load_failed()}</p>
      ) : null}
      {recompile.isError ? (
        <p className="text-xs text-destructive" role="alert">{m.workflow_canvas_agent_plan_recompile_failed()}</p>
      ) : null}
      {insertFailed ? (
        <p className="text-xs text-destructive" role="alert">{m.workflow_canvas_agent_plan_insert_failed()}</p>
      ) : null}
      {retryFailed ? (
        <p className="text-xs text-destructive" role="alert">{m.workflow_canvas_agent_plan_retry_error()}</p>
      ) : null}
      {items.length > 0 ? (
        <ul className="grid gap-0.5">
          {items.map((item) => (
            <li className="group/plan-item grid min-h-8 gap-0.5 border-b border-border py-1.5 last:border-b-0" key={item.key}>
              <div className="flex min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <StatusDot status={item.status} />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground-secondary">{item.title}</span>
                  {item.status !== 'planned' ? (
                    <span className={cn('shrink-0 text-xs font-medium', statusTextClass(item.status))}>
                      {statusLabel(m, item.status)}
                    </span>
                  ) : null}
                  <PlanItemMeta item={item} />
                </div>
                {retryableItems.includes(item) ? (
                  retrySubmitted.has(item.key) ? (
                    <span className="flex-none text-xs text-foreground-quaternary">{m.workflow_canvas_agent_plan_retry_submitted()}</span>
                  ) : (
                    // A row action, like insert: revealed on hover or focus. The header keeps the visible entry.
                    <Button className="h-7 flex-none rounded-md px-2 text-xs font-medium text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/plan-item:opacity-100 data-[pending=true]:opacity-100"
                      data-pending={retryPending.has(item.key)} disabled={retryPending.has(item.key)}
                      onClick={() => retry([item])} size="xs" title={m.workflow_canvas_agent_plan_retry_hint()} type="button" variant="ghost">
                      {retryPending.has(item.key) ? <Loader2 aria-hidden className="size-3 animate-spin" /> : null}
                      {m.workflow_canvas_agent_plan_retry_item()}
                    </Button>
                  )
                ) : <Button
                  className="h-7 flex-none rounded-md px-2 text-xs font-medium text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/plan-item:opacity-100 disabled:opacity-0"
                  disabled={item.status === 'failed' || item.nodes.length === 0}
                  onClick={() => runInsert([item.key])}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  {m.workflow_canvas_agent_plan_insert_item()}
                </Button>}
              </div>
              <KeyframeNote item={item} />
              <MissingMaterialSummary item={item} />
              <PlanItemErrors item={item} />
            </li>
          ))}
        </ul>
      ) : null}
      {lastInsert ? (
        <footer className="grid gap-0.5 border-t border-border pt-1.5 text-xs text-muted-foreground">
          <span>{m.workflow_canvas_agent_plan_inserted({ count: lastInsert.insertedNodeIds.length })}</span>
          {lastInsert.report.skippedPlaceholders.length > 0 ? (
            <span>
              {m.workflow_canvas_agent_plan_insert_placeholders({
                count: lastInsert.report.skippedPlaceholders.length,
              })}
            </span>
          ) : null}
          {lastInsert.report.skippedItems.length > 0 ? (
            <span>{m.workflow_canvas_agent_plan_insert_skipped({ count: lastInsert.report.skippedItems.length })}</span>
          ) : null}
          {lastInsert.upsert.skippedHandEditedNodeIds.length > 0 ? (
            <span>{m.workflow_canvas_plan_skipped_hand_edited({ count: lastInsert.upsert.skippedHandEditedNodeIds.length })}</span>
          ) : null}
          {lastInsert.upsert.orphanNodeIds.length > 0 ? (
            <div className="flex items-center justify-between gap-2">
              <span>{m.workflow_canvas_plan_orphan_summary({ count: lastInsert.upsert.orphanNodeIds.length })}</span>
              <Button
                onClick={() => removeGraphNodes(lastInsert.upsert.orphanNodeIds)}
                size="xs"
                type="button"
                variant="outline"
              >
                {m.workflow_canvas_plan_orphan_cleanup()}
              </Button>
            </div>
          ) : null}
        </footer>
      ) : null}
    </section>
  )
}
