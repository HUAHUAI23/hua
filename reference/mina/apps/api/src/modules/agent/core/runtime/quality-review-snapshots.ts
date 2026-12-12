import { parseStoryboardProtocol, reviewShotText } from '@mina/contracts/modules/series/storyboard-protocol'
import type { StoryAsset } from '@mina/contracts/modules/story-assets'
import type { QualityReviewSnapshot, ReviewText } from './quality-review'

export { reviewShotText }

export function storyboardReviewSnapshot(input: {
  content: string
  before?: string | undefined
  script: string
  selection: boolean
  targetIds?: string[] | undefined
  prompts?: string | undefined
}): QualityReviewSnapshot {
  const shots = parseStoryboardProtocol(input.content).value ?? []
  const old = new Map((parseStoryboardProtocol(input.before ?? '').value ?? []).map(shot => [shot.shotId, reviewShotText(shot)]))
  const selected = shots.filter(shot => !input.selection || input.targetIds?.includes(shot.shotId ?? '')
    || old.get(shot.shotId) !== reviewShotText(shot))
  const selectedIds = new Set(selected.map(shot => shot.shotId))
  const targets = selected.flatMap(shot => shot.shotId ? [{ id: shot.shotId,
    label: `${shot.index}${shot.title ? ` · ${shot.title}` : ''}`, text: reviewShotText(shot),
  }] : [])
  const neighbors = shots.filter((shot, index) => !selectedIds.has(shot.shotId)
    && (selectedIds.has(shots[index - 1]?.shotId) || selectedIds.has(shots[index + 1]?.shotId)))
  return { subject: 'storyboard', scope: input.selection ? 'selection' : 'full', targets,
    references: [
      { id: 'script', label: 'Source screenplay', text: input.script },
      ...neighbors.map(shot => ({ id: `neighbor:${shot.shotId}`, label: String(shot.index), text: reviewShotText(shot) })),
      ...(input.prompts ? [{ id: 'video-prompts', label: 'Synchronized video prompts', text: input.prompts }] : []),
    ],
  }
}

/** Exclude media/recipes/timestamps: completing an image does not stale a text review. */
export const reviewAssetText = (asset: StoryAsset): string => JSON.stringify({
  refKey: asset.refKey, name: asset.name, aliases: asset.aliases, type: asset.assetType,
  description: asset.description ?? '', attributes: asset.attributes,
  variants: [...asset.variants].sort((a, b) => a.refKey.localeCompare(b.refKey)).map(variant => ({
    refKey: variant.refKey, title: variant.title, stateKey: variant.stateKey,
    description: variant.description ?? '', isDefault: variant.isDefault,
    inheritsFromVariantId: variant.inheritsFromVariantId ?? null,
    population: variant.productionContext?.population ?? null,
    references: variant.productionContext?.references ?? [],
  })),
})

export const assetReviewTargets = (assets: StoryAsset[]): ReviewText[] => {
  const targets = [...assets].sort((a, b) => a.refKey.localeCompare(b.refKey))
    .map(asset => ({ id: asset.refKey, label: asset.name, text: reviewAssetText(asset) }))
  // Aggregate context for omission findings, not another persisted asset list.
  // Keep the text stable: repair uses its fingerprint to detect inventory edits.
  return [...targets, { id: 'missing-assets', label: '资产遗漏核对 / Asset omission check',
    text: JSON.stringify({ inventory: targets.map(({ id, label }) => ({ id, name: label })) }),
    fingerprintText: JSON.stringify(targets) }]
}
