/** Resolve stable agent-chain ids to the localized titles already used by the chain picker. */
import type { ChainKey } from '@mina/contracts/modules/agent/chain'

import type { WebMessages } from '../../../../lib/i18n-messages'

// Keep lookup values narrow: indexing all WebMessages produces an oversized union.
const titleMessageKeyByChain = {
  'assets.curation': 'agent_chain_assets_curation_title',
  'assets.extract': 'agent_chain_assets_extract_title',
  'conversation.general': 'agent_chain_conversation_general_title',
  'conversation.free': 'agent_chain_conversation_free_title',
  'conversation.compact': 'agent_chain_conversation_compact_title',
  'production.single_shot': 'agent_chain_production_single_shot_title',
  'production.node_form_revise': 'agent_chain_production_node_form_revise_title',
  'production.storyboard_to_video': 'agent_chain_production_storyboard_to_video_title',
  'reference.analyze': 'agent_chain_reference_analyze_title',
  'production.review': 'agent_chain_production_review_title',
  'production.watch': 'agent_chain_production_review_title',
  'style.bind': 'agent_chain_style_bind_title',
  'agent.turn': 'agent_chain_agent_turn_title',
  'writing.episode_plan': 'agent_chain_writing_episode_plan_title',
  'writing.episode_breakdown': 'agent_chain_writing_episode_breakdown_title',
  'writing.novel': 'agent_chain_writing_novel_title',
  'writing.screenplay': 'agent_chain_writing_screenplay_title',
  'writing.storyboard': 'agent_chain_writing_storyboard_title',
} as const satisfies Record<ChainKey, keyof WebMessages>

export const agentChainTitle = (m: WebMessages, chainKey: ChainKey | string): string => {
  const messageKey = titleMessageKeyByChain[chainKey as ChainKey]
  const candidate = messageKey ? m[messageKey] : undefined
  return typeof candidate === 'function' ? candidate() : chainKey
}

const assetOperationMessageKey = {
  audit: 'agent_asset_operation_audit',
  discuss: 'agent_asset_operation_discuss',
  extract: 'agent_asset_operation_extract',
  revise: 'agent_asset_operation_revise',
  plan_images: 'agent_asset_operation_plan_images',
  remake: 'agent_asset_operation_remake',
  clarify: 'agent_asset_operation_clarify',
} as const satisfies Record<string, keyof WebMessages>

/**
 * One assets conversation runs several kinds of work; the server records which one each message
 * was routed to. Name that, so an edit, an inventory answer and an extraction read differently.
 */
export const assetOperationLabel = (m: WebMessages, steps: ReadonlyArray<{ stepId: string; data?: Record<string, unknown> | undefined }> | undefined): string | undefined => {
  const operation = steps?.find(step => step.stepId === 'assets.intent.route')?.data?.operation
  const key = typeof operation === 'string' && operation in assetOperationMessageKey
    ? assetOperationMessageKey[operation as keyof typeof assetOperationMessageKey] : undefined
  return key ? m[key]() : undefined
}
