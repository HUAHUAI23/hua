import type { AssetImagePlan } from './schema'
import type { AssetImagePlanVariant } from '../../../compiler/compile-asset-image-plan'

export function imageVariant(key: string, plan: AssetImagePlan, layout?: string): AssetImagePlanVariant {
  return { key, prompt: plan.prompt, ...(plan.negativePrompt ? { negativePrompt: plan.negativePrompt } : {}),
    ...(plan.description ? { description: plan.description } : {}), tags: [...(layout ? [layout] : []), ...(plan.tags ?? [])] }
}
