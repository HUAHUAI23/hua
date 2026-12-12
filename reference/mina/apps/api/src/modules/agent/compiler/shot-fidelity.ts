import { extractReferences } from '@mina/contracts/modules/agent/reference'
import type { CompileIssue } from '@mina/contracts/modules/agent/plan-graph'
import type { StoryAsset, StoryAssetSummary } from '@mina/contracts/modules/story-assets'
import type { MinaLocale } from '@mina/i18n'

import type { ParsedShotProduction, ParsedStoryboardShot } from './compiler-types'
import type { EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'

const visualReferenceKinds = new Set(['image', 'character', 'scene', 'prop', 'variant'])

/**
 * Finds visual refs that the source storyboard named but the generated production envelope did
 * not repeat. This is a diagnostic only: a prompt package may legitimately express the same
 * visual fact in a different way, so callers must report it as a warning rather than reject the
 * creative output.
 */
export const omittedVisualReferences = (output: ParsedShotProduction, sourceText: string, storyAssets: readonly StoryAsset[] = []): string[] => {
  const sourceRefs = new Set(extractReferences(sourceText)
    .filter(reference => visualReferenceKinds.has(reference.kind))
    .map(reference => reference.refKey))
  const outputRefs = new Set(extractReferences([output.body, output.keyframe?.prompt ?? ''].join('\n'))
    .filter(reference => visualReferenceKinds.has(reference.kind))
    .map(reference => reference.refKey))
  const ownerByRef = new Map<string, string>()
  for (const asset of storyAssets) {
    ownerByRef.set(asset.refKey, asset.id)
    for (const variant of asset.variants) ownerByRef.set(variant.refKey, asset.id)
    for (const image of asset.images) ownerByRef.set(image.refKey, asset.id)
  }
  const outputOwners = new Set([...outputRefs].flatMap(reference => {
    const owner = ownerByRef.get(reference)
    return owner ? [owner] : []
  }))
  return [...sourceRefs].filter(reference => !outputRefs.has(reference)
    && (!ownerByRef.has(reference) || !outputOwners.has(ownerByRef.get(reference)!)))
}

export interface ShotSource {
  shot: ParsedStoryboardShot
  neighbors: ParsedStoryboardShot[]
  assets: StoryAssetSummary[]
  locale: MinaLocale
  videoModel?: string
  defaultDurationSeconds?: number
  episodeUsagesByAssetId?: ReadonlyMap<string, readonly EpisodeAssetUsage[]>
  /** Ref keys of the attachments this run may cite (`upload_<n>`). */
  uploadRefKeys?: readonly string[]
}

/** Every ref key the episode scope and the run's attachments can resolve. */
export const knownReferenceKeys = (source: Pick<ShotSource, 'assets' | 'uploadRefKeys'>): Set<string> => new Set([
  ...source.assets.flatMap(asset => [asset.refKey, ...asset.variantRefKeys, ...asset.imageRefKeys, ...asset.voiceRefKeys,
    ...asset.variantSummaries.map(state => state.refKey)]),
  ...(source.uploadRefKeys ?? []),
])

/** Explicit refs in `text` that nothing in scope resolves. */
export const unknownReferencesIn = (text: string, known: ReadonlySet<string>): string[] =>
  [...new Set(extractReferences(text).map(reference => reference.refKey).filter(refKey => !known.has(refKey)))]

/**
 * What the model can fix but that never makes its output unusable: refs it wrote that do not
 * exist. They earn one repair round; whatever remains is dropped by the compiler and reported.
 */
export const shotReferenceAdvisories = (output: ParsedShotProduction, source: ShotSource): string[] => {
  const unknown = unknownReferencesIn([output.body, output.keyframe?.prompt ?? ''].join('\n'), knownReferenceKeys(source))
  if (!unknown.length) return []
  const zh = source.locale === 'zh-Hans'
  return [`shot.reference: ${zh
    ? `这些引用不在资产清单中：${unknown.map(ref => `@${ref}`).join('、')}。按语义从清单里选表示同一人物、场景或物品的引用；清单里没有对应资产时写进正文，不加引用。`
    : `These refs are not in the asset manifest: ${unknown.map(ref => `@${ref}`).join(', ')}. Choose the manifest ref that stands for the same person, place or object; when the manifest has none, describe it in prose without a ref.`}`]
}

/**
 * Where the model chose a different state of an asset than the storyboard named or the episode
 * usage records. The prompt package owns that judgement (a shot may show a later state); this
 * only makes the choice visible.
 */
export const stateSubstitutionWarnings = (output: ParsedShotProduction, source: ShotSource): CompileIssue[] => {
  const zh = source.locale === 'zh-Hans'
  const sourceRefs = new Set(extractReferences(source.shot.body).map(ref => ref.refKey))
  const outputRefs = new Set(extractReferences([output.body, output.keyframe?.prompt ?? ''].join('\n')).map(ref => ref.refKey))
  const warnings: CompileIssue[] = []
  for (const asset of source.assets) {
    const explicitStates = asset.variantSummaries.filter(state => sourceRefs.has(state.refKey))
    const recorded = source.episodeUsagesByAssetId?.get(asset.id)?.filter(usage => source.shot.shotId && usage.shotId === source.shot.shotId) ?? []
    const expected = explicitStates.length ? explicitStates.map(state => state.id) : recorded.map(usage => usage.variantId)
    // A state the prompt adds beside the expected one is not a substitution: a shot of several
    // compositions may show the asset in another state the storyboard describes in words alone.
    if (asset.variantSummaries.some(state => expected.includes(state.id) && outputRefs.has(state.refKey))) continue
    const chosen = asset.variantSummaries.find(state => outputRefs.has(state.refKey) && expected.length && !expected.includes(state.id))
    if (!chosen) continue
    const expectedTitles = asset.variantSummaries.filter(state => expected.includes(state.id)).map(state => state.title).join(zh ? '、' : ', ')
    warnings.push({
      code: 'state_substituted', severity: 'warning',
      message: zh
        ? `${asset.name}：${explicitStates.length ? '分镜写的' : '本集记录的'}状态是「${expectedTitles}」，生成提示词选了「${chosen.title}」。`
        : `${asset.name}: the ${explicitStates.length ? 'storyboard names' : 'episode records'} "${expectedTitles}"; the prompt chose "${chosen.title}".`,
      params: { refKey: asset.refKey, chosen: chosen.refKey, source: explicitStates.length ? 'storyboard' : 'usage' },
    })
  }
  return warnings
}

export const sourceShotText = (text: string, source?: ShotSource): string => {
  const staleRefs = source ? unknownReferencesIn(text, knownReferenceKeys(source)) : []
  const zh = source?.locale === 'zh-Hans'
  return [
    zh
      ? '## 唯一生成目标：当前镜头\n只扩写下方当前镜头。相邻参考用于核对同一地点持续在场的人物和群演，不得提前复制邻镜的反应、事件或台词。保留本镜出场人物、场景、动作顺序、台词说话人和时长。'
      : '## Generation target: current shot only\nExpand only the current shot below. Neighbors are continuity references, never replacement scenes or additional dialogue. Preserve subjects, setting, action order, speakers and duration.',
    JSON.stringify({
      ...(source ? { shotIndex: source.shot.index, shotId: source.shot.shotId, duration: source.shot.duration } : {}),
      source: text,
      ...(source?.episodeUsagesByAssetId ? { recordedStates: source.assets.flatMap(asset =>
        (source.episodeUsagesByAssetId?.get(asset.id) ?? []).filter(usage => source.shot.shotId && usage.shotId === source.shot.shotId)
          .map(usage => ({ assetRef: asset.refKey, state: asset.variantSummaries.find(state => state.id === usage.variantId) }))) } : {}),
    }),
    ...(source?.episodeUsagesByAssetId ? [zh
      ? 'recordedStates 是资产整理时登记的本镜状态，作为参考；与本镜事实不符时按本镜事实选状态。'
      : 'recordedStates are the states recorded for this shot when assets were organised; they are a reference, and the facts of this shot decide the state.'] : []),
    ...(staleRefs.length ? [zh
      ? `源分镜里的 ${staleRefs.map(ref => `@${ref}`).join('、')} 已不在资产清单中（资产可能已改名或删除）。按语义从清单里选表示同一事实的引用；清单里没有时写进正文。`
      : `The source refs ${staleRefs.map(ref => `@${ref}`).join(', ')} no longer exist in the asset manifest (the asset may have been renamed or removed). Choose the manifest ref for the same fact by meaning; when there is none, describe it in prose.`] : []),
  ].join('\n')
}
