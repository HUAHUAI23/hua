/** 按 mina 的 ImageRequestSchema 和 asset-production 比对生成时的输入。 */
import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { StylePromptProfile } from '@hua/style-profiles'
import type { AssetImage, AssetVariant, AssetView, ImageRequest, ImageResultPolicy } from './contract.ts'

export const resultPolicySchema = z.enum(['primary', 'additional', 'candidate'])
export const imageRequestSchema = z.object({
  resultPolicy: resultPolicySchema, selectionVersion: z.number().int().nonnegative(),
  descriptionRevision: z.string().min(1), styleRevision: z.string().min(1),
})

function revision(...values: string[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex')
}

export function imageRequest(asset: AssetView, variant: AssetVariant, style: StylePromptProfile | undefined,
  resultPolicy: ImageResultPolicy): ImageRequest {
  return {
    resultPolicy, selectionVersion: variant.selectionVersion ?? 0,
    descriptionRevision: revision(asset.description ?? '', variant.title),
    styleRevision: revision(style?.prompt ?? '', style?.negativePrompt ?? ''),
  }
}

export function placement(request: ImageRequest, variant: AssetVariant, first: boolean) {
  if (request.resultPolicy === 'candidate') return { isPrimary: false, candidateReason: 'candidate' as const }
  if (request.resultPolicy === 'additional') return { isPrimary: false }
  if ((variant.selectionVersion ?? 0) !== request.selectionVersion) {
    return { isPrimary: false, candidateReason: 'selection_changed' as const }
  }
  return { isPrimary: first }
}

export function imageGroups(images: readonly AssetImage[]) {
  const candidates = images.filter(image => image.candidateReason)
  return { images: images.filter(image => !image.candidateReason), ...(candidates.length && { candidates }) }
}

export function outdated(image: AssetImage, current: ImageRequest, description: string, style: string): AssetImage {
  const reasons: ('description' | 'style')[] = []
  if (current.descriptionRevision !== description) reasons.push('description')
  if (current.styleRevision !== style) reasons.push('style')
  return reasons.length ? { ...image, outdatedReasons: reasons } : image
}
