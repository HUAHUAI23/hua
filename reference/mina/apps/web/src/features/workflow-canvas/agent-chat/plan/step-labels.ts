import type { WebMessages } from '../../../../lib/i18n-messages'

const itemStepPattern = /^item\.(\d+)\.(generate|repair|compile)$/
const assetPromptStepPattern = /^asset\.(\d+)\.prompt\.(generate|repair)$/

/**
 * Human label for a run step id. Step ids are a stable contract
 * between chains and the timeline: `<scope>.<n>.<action>` for fan-out
 * steps, `<scope>.<action>` otherwise.
 */
export const stepLabel = (m: WebMessages, stepId: string): string => {
  if (stepId.startsWith('assets.target.')) return m.workflow_canvas_agent_phase_asset_targets()
  switch (stepId) {
    case 'context':
      return m.agent_settings_context_title()
    case 'context.compact':
    case 'context.compact.llm':
      return m.free_chat_lane_compressed()
    case 'quality.review':
      return m.quality_review_title()
    case 'assets.intent.classify':
    case 'assets.intent.route':
      return m.workflow_canvas_agent_phase_asset_intent()
    case 'assets.inventory.read':
    case 'assets.inventory.answer':
      return m.workflow_canvas_agent_phase_asset_inventory()
    case 'assets.requirements.reconcile':
      return m.workflow_canvas_agent_phase_asset_requirements()
    case 'storyboard.intent.classify':
      return m.workflow_canvas_agent_phase_storyboard_intent()
    case 'storyboard.intent.route':
      return m.workflow_canvas_agent_phase_storyboard_scope()
    case 'storyboard.discuss':
      return m.workflow_canvas_agent_phase_storyboard_discuss()
    case 'chain.generate':
      return m.workflow_canvas_agent_phase_generate()
    case 'storyboard.parse':
      return m.workflow_canvas_agent_phase_storyboard_parse()
    case 'storyboard.timing.repair':
    case 'storyboard.timing.repair.validation':
    case 'storyboard.repair':
      return m.workflow_canvas_agent_phase_storyboard_repair()
    case 'plan.persist':
      return m.workflow_canvas_agent_phase_plan_persist()
    case 'curation.generate':
      return m.workflow_canvas_agent_step_curation()
    case 'curation.apply':
      return m.workflow_canvas_agent_step_curation_apply()
    case 'extract.generate':
      return m.workflow_canvas_agent_step_extract()
    case 'extract.apply':
      return m.workflow_canvas_agent_step_extract_apply()
    case 'style.generate':
      return m.workflow_canvas_agent_step_style()
    case 'style.persist':
      return m.workflow_canvas_agent_step_style_persist()
    case 'curation.repair':
    case 'extract.repair':
    case 'style.repair':
      return m.workflow_canvas_agent_step_repair()
    default:
      break
  }
  const itemMatch = itemStepPattern.exec(stepId)
  if (itemMatch?.[1] && itemMatch[2] === 'generate') {
    return m.workflow_canvas_agent_phase_item_generate({ index: itemMatch[1] })
  }
  if (itemMatch?.[1] && itemMatch[2] === 'repair') {
    return m.workflow_canvas_agent_phase_item_repair({ index: itemMatch[1] })
  }
  if (itemMatch?.[1] && itemMatch[2] === 'compile') {
    return m.workflow_canvas_agent_phase_item_compile({ index: itemMatch[1] })
  }
  const assetMatch = assetPromptStepPattern.exec(stepId)
  if (assetMatch?.[1] && assetMatch[2] === 'generate') {
    return m.workflow_canvas_agent_step_asset_prompt({ index: assetMatch[1] })
  }
  if (assetMatch?.[1] && assetMatch[2] === 'repair') {
    return m.workflow_canvas_agent_step_repair()
  }
  return m.workflow_canvas_agent_phase_generate()
}
