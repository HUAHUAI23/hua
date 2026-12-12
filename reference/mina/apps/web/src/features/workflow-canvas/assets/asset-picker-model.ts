import type { AssetLibraryItemWithRelations } from '@mina/contracts/modules/assets'
import type { NodeMediaSlotItem } from '@mina/contracts/modules/media'
import type { StoryAsset, StoryAssetType } from '@mina/contracts/modules/story-assets'
import type { ResourceKind } from '@mina/contracts/modules/tasks'

export interface CanvasAssetChoice {
  id: string
  mediaObjectId: string
  kind: ResourceKind
  name: string
  detail: string
  description: string
  searchText: string
  libraryAssetId?: string
  assetType?: StoryAssetType
  primary?: boolean
}

export class AssetSelectionError extends Error {}

export const libraryAssetChoices = (items: AssetLibraryItemWithRelations[]): CanvasAssetChoice[] =>
  items.filter((item): item is AssetLibraryItemWithRelations & { mediaObjectId: string; mediaObject: NonNullable<AssetLibraryItemWithRelations['mediaObject']> } => item.status === 'active' && Boolean(item.mediaObjectId) && item.mediaObject?.status === 'ready' && item.mediaObject.kind !== 'file')
    .map((item) => ({
      id: `library:${item.id}`,
      libraryAssetId: item.id,
      mediaObjectId: item.mediaObjectId,
      kind: item.mediaObject.kind as ResourceKind,
      name: item.displayName,
      detail: [item.folder?.name, ...item.tags.map((tag) => tag.name)].filter(Boolean).join(' · '),
      description: item.description ?? '',
      searchText: '', // Global search is ranked and paginated by the server.
    }))

const normalizeSearch = (value: string): string => value.normalize('NFKC').toLocaleLowerCase().trim()

export const storyAssetChoices = (assets: StoryAsset[], kind: ResourceKind): CanvasAssetChoice[] =>
  assets.flatMap((asset): CanvasAssetChoice[] => {
    const base = {
      assetType: asset.assetType,
      name: asset.name,
      description: asset.description ?? '',
    }
    const identityText = [asset.name, ...asset.aliases, asset.refKey, asset.description ?? ''].join(' ')
    if (kind === 'audio') {
      return [...asset.voices].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)).map((voice) => ({
        ...base,
        id: `story:${voice.id}`,
        mediaObjectId: voice.mediaObjectId,
        kind,
        detail: voice.note ?? '',
        primary: voice.isPrimary,
        searchText: normalizeSearch([identityText, voice.refKey, voice.note].join(' ')),
      }))
    }
    if (kind !== 'image') return []
    return [...asset.images].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.sortOrder - b.sortOrder).map((image) => {
      const variant = asset.variants.find((candidate) => candidate.id === image.variantId)
      const profile = image.profile
      return {
        ...base,
        id: `story:${image.id}`,
        mediaObjectId: image.mediaObjectId,
        kind,
        detail: [variant?.title, profile?.viewAngle, profile?.framing].filter(Boolean).join(' · '),
        primary: image.isPrimary,
        searchText: normalizeSearch([
          identityText, variant?.title, variant?.description, variant?.stateKey, variant?.refKey,
          image.refKey, profile?.viewAngle, profile?.framing, profile?.faceVisibility, ...(profile?.tags ?? []),
        ].join(' ')),
      }
    })
  })

export const searchStoryAssetChoices = (items: CanvasAssetChoice[], query: string, type: StoryAssetType | ''): CanvasAssetChoice[] => {
  const terms = normalizeSearch(query).split(/\s+/).filter(Boolean)
  return items.filter((item) => (!type || item.assetType === type) && terms.every((term) => item.searchText.includes(term)))
    .sort((a, b) => {
      if (!terms.length) return 0
      const score = (item: CanvasAssetChoice) => terms.reduce((total, term) => total + (normalizeSearch(item.name).includes(term) ? 2 : 0) + (normalizeSearch(item.detail).includes(term) ? 1 : 0), 0)
      return score(b) - score(a)
    })
}

export const attachedMediaIds = (items: readonly NodeMediaSlotItem[]): Set<string> =>
  new Set(items.flatMap((item) => item.source.type === 'media_object' ? [item.source.mediaObjectId] : []))

/** Recheck against live form state: a collaborator or model switch can change capacity while the picker is open. */
export const canAttachAssetChoices = (
  choices: readonly CanvasAssetChoice[],
  items: readonly NodeMediaSlotItem[],
  kind: ResourceKind,
  maxItems?: number,
): boolean => {
  const ids = attachedMediaIds(items)
  return choices.length > 0 && (maxItems === undefined || items.length + choices.length <= maxItems)
    && choices.every((choice) => {
      if (choice.kind !== kind || ids.has(choice.mediaObjectId)) return false
      ids.add(choice.mediaObjectId)
      return true
    })
}
