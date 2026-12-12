import type { StylePromptProfile } from '@mina/contracts/modules/agent/style-profile'
import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import { assetStyleRevision } from '@mina/contracts/modules/story-assets'

import { appendStylePrompt } from './style-injection'

const STYLE_MARK = '\n\nStyle: '
const AVOID_MARK = '\n\nAvoid: '

/**
 * The prompt without the style it was compiled with, when that can be proven: the suffix the
 * compiler appends (`appendStylePrompt`) is read back and must hash to the revision the plan
 * recorded. A prompt compiled without a style has no suffix. Anything else is not guessed.
 */
const unstyledPrompt = (prompt: string, revision: string | undefined): string | undefined => {
  if (revision === assetStyleRevision(undefined)) return prompt
  const at = prompt.lastIndexOf(STYLE_MARK)
  if (at < 0) return undefined
  const suffix = prompt.slice(at + STYLE_MARK.length)
  const avoid = suffix.indexOf(AVOID_MARK)
  const style = avoid < 0 ? { prompt: suffix } : { prompt: suffix.slice(0, avoid), negativePrompt: suffix.slice(avoid + AVOID_MARK.length) }
  return assetStyleRevision(style) === revision ? prompt.slice(0, at) : undefined
}

export interface RestyledAssetPlan {
  items: PlanItem[]
  /** Asset states whose reference image prompts now carry the current style. */
  restyledVariantIds: string[]
  /** Asset states written under another style whose prompts could not be rewritten. */
  unrestyledVariantIds: string[]
}

/**
 * Brings an asset image plan to the style as it is now, without a model call. A plan is compiled
 * against the style of that moment; when the style is written in parallel with the extraction, or
 * changed later, rendering the old prompts produces images that never bind to their assets (the
 * binding checks the style revision). The model-written part of each prompt is kept; only the
 * style the compiler appended, and the revision recorded with it, are replaced.
 */
export const restyleAssetPlanItems = (items: readonly PlanItem[], style: StylePromptProfile | undefined): RestyledAssetPlan => {
  const revision = assetStyleRevision(style)
  const restyled = new Set<string>()
  const unrestyled = new Set<string>()
  const next = items.map(item => {
    if (item.identity?.kind !== 'asset_variant') return item
    let changed = false
    const nodes = item.nodes.map(node => {
      if (node.nodeType !== 'image_generation' || !node.assetBinding?.profile) return node
      const recorded = node.assetBinding.profile.styleRevision
      if (recorded === revision) return node
      const base = unstyledPrompt(node.prompt, recorded)
      if (base === undefined) { unrestyled.add(node.assetBinding.variantId); return node }
      changed = true
      restyled.add(node.assetBinding.variantId)
      const prompt = style ? appendStylePrompt(base, style) : base
      return { ...node, prompt, ...('taskDraft' in node && node.taskDraft ? { taskDraft: { ...node.taskDraft, prompt } } : {}),
        assetBinding: { ...node.assetBinding, profile: { ...node.assetBinding.profile, styleRevision: revision } } }
    })
    return changed ? { ...item, nodes } : item
  })
  return { items: next as PlanItem[], restyledVariantIds: [...restyled], unrestyledVariantIds: [...unrestyled].filter(id => !restyled.has(id)) }
}
