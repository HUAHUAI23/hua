import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import type { ChatPlanPart, CreateChatMessageInput } from '@mina/contracts/modules/chat'
import type { CanvasSection } from '@mina/contracts/modules/canvas'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { getChatErrorMessage } from '../domain/chat-error-message'

export interface AgentPlanItemCounts {
  blocked: number
  failed: number
  insertable: number
  total: number
}

export interface PlanProjectionCompletionInput {
  alreadyProjectedItemCount: number
  autoProject: boolean
  hasSection: boolean
  insertableItemCount: number
  projectedItemCount: number
}

export const isPlanProjectionComplete = (input: PlanProjectionCompletionInput): boolean =>
  input.autoProject &&
  input.hasSection &&
  input.insertableItemCount > 0 &&
  input.projectedItemCount + input.alreadyProjectedItemCount >= input.insertableItemCount

export const planItemIssueCount = (item: PlanItem): number =>
  item.report.blockedRefs.length + item.report.issues.filter((issue) => issue.severity !== 'info').length

/** Saved provider diagnostics are not user copy; use classified, localized reasons. */
export const planItemErrorMessages = (item: PlanItem, m: WebMessages): string[] => [...new Set(
  item.report.issues.filter(issue => issue.severity === 'error').map(issue => {
    // Compatibility with plans persisted before structured failure reasons.
    if (issue.code === 'image_plan_generation_failed'
      && issue.message === 'Configure an active token price for this knowledge retrieval model before using it.') {
      return m.chat_error_knowledge_pricing_missing()
    }
    const fallback = m.workflow_canvas_agent_plan_generation_failed()
    if (typeof issue.params.messageKey === 'string') return getChatErrorMessage({
      type: 'error', message: fallback, messageKey: issue.params.messageKey, params: issue.params,
    }, m)
    if (['scene_subject_reference_missing', 'variant_source_plan_missing', 'variant_source_image_missing'].includes(issue.code)) {
      return m.workflow_canvas_agent_plan_dependency_failed()
    }
    if (issue.code === 'image_plan_parse_failed') return m.workflow_canvas_agent_plan_format_failed()
    if (issue.code === 'scene_subject_reference_capacity') return m.workflow_canvas_agent_plan_reference_capacity()
    return fallback
  }),
)]

export const planSectionForEpisode = (
  part: ChatPlanPart,
  episodeId: string | undefined,
): CanvasSection | undefined => {
  if (!episodeId) {
    return undefined
  }
  if (part.chainKey === 'assets.extract') {
    return { episodeId, kind: 'episode_assets' }
  }
  if (part.chainKey === 'production.storyboard_to_video') {
    return { episodeId, kind: 'episode_shots' }
  }
  return undefined
}

export const planItemCounts = (
  part: ChatPlanPart,
  items: readonly PlanItem[],
  insertableCount: number,
): AgentPlanItemCounts => {
  const loaded = items.length > 0
  const total = loaded ? items.length : part.itemCount
  return {
    blocked: loaded ? items.filter((item) => item.status === 'blocked').length : part.blockedCount,
    failed: loaded ? items.filter((item) => item.status === 'failed').length : part.failedCount,
    insertable: loaded ? insertableCount : Math.max(0, part.itemCount - part.failedCount),
    total,
  }
}

/**
 * What a failed item's retry re-plans: one asset reference (its state, and
 * the view when it is not the anchor) or one shot. Both chains' fill-gaps
 * mode plans exactly these and leaves the rest of the plan untouched.
 */
export const planItemRetryTarget = (chainKey: ChatPlanPart['chainKey'], item: PlanItem): string | undefined => {
  if (item.status !== 'failed' || !item.identity) return undefined
  if (chainKey === 'assets.extract' && item.identity.kind === 'asset_variant') {
    return item.identity.renderKey ? `${item.identity.variantId}#${item.identity.renderKey}` : item.identity.variantId
  }
  if (chainKey === 'production.storyboard_to_video' && item.identity.kind === 'shot') return item.identity.shotId
  return undefined
}

/** A retry is an ordinary targeted run: its plan lands in the episode section like any other. */
export const planRetryRequest = (input: {
  chainKey: ChatPlanPart['chainKey']
  /** Fresh per click: a retry of a retry is a new run, not a duplicate submit. */
  clientMessageId: string
  episodeId: string
  items: readonly PlanItem[]
  text: (titles: string) => string
}): CreateChatMessageInput | undefined => {
  const retryable = input.items.flatMap((item) => {
    const target = planItemRetryTarget(input.chainKey, item)
    return target ? [{ item, target }] : []
  })
  if (!retryable.length) return undefined
  const targetIds = [...new Set(retryable.map((entry) => entry.target))]
  return {
    chainKey: input.chainKey,
    clientMessageId: input.clientMessageId,
    documentTarget: {
      docType: input.chainKey === 'assets.extract' ? 'episode_script' : 'storyboard',
      episodeId: input.episodeId,
    },
    parts: [{ text: input.text([...new Set(retryable.map((entry) => entry.item.title))].join('、')), type: 'text' }],
    runIntent: { mode: 'fill_gaps', targetIds },
  }
}
