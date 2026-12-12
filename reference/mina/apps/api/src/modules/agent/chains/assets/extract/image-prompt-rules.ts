import type { StoryAssetType } from '@mina/contracts/modules/story-assets'

import type { AssetImagePlan, ImageVariant } from './schema'

const CANONICAL_VARIANT_KEY: Record<StoryAssetType, string> = {
  character: 'identity_anchor',
  scene: 'space_anchor',
  prop: 'object_anchor',
}

export const canonicalImageVariantKey = (assetType: StoryAssetType): string =>
  CANONICAL_VARIANT_KEY[assetType]

export const mergeNegativeTerms = (
  base: string | undefined,
  required: string[],
): string => {
  const merged = new Map<string, string>()
  for (const term of (base ?? '').split(/[,，、;；]/).map((item) => item.trim()).filter(Boolean)) {
    merged.set(term.toLowerCase(), term)
  }
  for (const term of required) {
    if (!merged.has(term.toLowerCase())) {
      merged.set(term.toLowerCase(), term)
    }
  }
  return [...merged.values()].join(', ')
}

export interface NormalizedImageVariant {
  faceVisibility?: string
  framing?: string
  key: string
  negativePrompt?: string
  prompt: string
  tags: string[]
  title?: string
  viewAngle?: string
}

/**
 * Each prompt sub-call implements one registered reference. Prefer a matching render
 * if a model still returns extra candidates; never promote those extras into new
 * production requirements. Multiple references are planned in separate sub-calls.
 */
export const normalizeImagePlan = (
  assetType: StoryAssetType,
  plan: AssetImagePlan,
  options: { renderKey?: string } = {},
): NormalizedImageVariant[] => {
  const candidates: ImageVariant[] = plan.variants.length > 0
    ? plan.variants
    : [{ prompt: plan.prompt, tags: [], ...(plan.negativePrompt ? { negativePrompt: plan.negativePrompt } : {}) }]
  const key = options.renderKey ?? CANONICAL_VARIANT_KEY[assetType]
  const variant = candidates.find(candidate => candidate.key === key) ?? candidates[0]!
  const negativePrompt = mergeNegativeTerms(
    [plan.negativePrompt, variant.negativePrompt].filter(Boolean).join(', '),
    [],
  )
  return [{
    ...(variant.faceVisibility ? { faceVisibility: variant.faceVisibility.trim() } : {}),
    ...(variant.framing ? { framing: variant.framing.trim() } : {}),
    key,
    ...(negativePrompt ? { negativePrompt } : {}),
    prompt: variant.prompt.trim(),
    tags: [...new Set(variant.tags.map((tag) => tag.trim()).filter(Boolean))],
    ...(variant.title ? { title: variant.title.trim() } : {}),
    ...(variant.viewAngle ? { viewAngle: variant.viewAngle.trim() } : {}),
  }]
}
