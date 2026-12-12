import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { ChatRunConfirmationPart, RunIntent } from '@mina/contracts/modules/chat'
import type {
  AssetCurationOperation,
  StoryAssetMergeProposal,
  StoryAssetSummary,
} from '@mina/contracts/modules/story-assets'
import type { MinaLocale } from '@mina/i18n'

type MergeOperation = Extract<AssetCurationOperation, { op: 'merge_asset' }>

export const splitAssetMergeOperations = (
  operations: AssetCurationOperation[],
  assets: Array<Pick<StoryAssetSummary, 'name' | 'refKey'>>,
): {
  mergeOperations: MergeOperation[]
  proposals: StoryAssetMergeProposal[]
  safeOperations: AssetCurationOperation[]
} => {
  const mergeOperations = operations.filter((operation): operation is MergeOperation => operation.op === 'merge_asset')
  const namesByRef = new Map(assets.map((asset) => [asset.refKey, asset.name]))
  return {
    mergeOperations,
    proposals: mergeOperations.map((operation) => ({
      reason: operation.reason,
      sourceName: namesByRef.get(operation.sourceRefKey) ?? operation.sourceRefKey,
      sourceRefKey: operation.sourceRefKey,
      targetName: namesByRef.get(operation.targetRefKey) ?? operation.targetRefKey,
      targetRefKey: operation.targetRefKey,
    })),
    safeOperations: operations.filter((operation) => operation.op !== 'merge_asset'),
  }
}

export const confirmedAssetMergeOperations = (
  runIntent: RunIntent | undefined,
): MergeOperation[] | undefined => runIntent?.mode === 'confirm_asset_merges'
  ? runIntent.merges.map((merge) => ({ ...merge, op: 'merge_asset' as const }))
  : undefined

export const assetMergeConfirmationPart = (input: {
  chainKey: ChainKey
  locale: MinaLocale
  proposals: StoryAssetMergeProposal[]
}): ChatRunConfirmationPart => ({
  affected: [],
  assetMerges: input.proposals,
  chainKey: input.chainKey,
  estimatedModelCalls: 0,
  imagelessAssets: [],
  runIntent: {
    merges: input.proposals.map(({ reason, sourceRefKey, targetRefKey }) => ({ reason, sourceRefKey, targetRefKey })),
    mode: 'confirm_asset_merges',
  },
  staleAfterRun: 0,
  title: input.locale === 'zh-Hans'
    ? `确认 ${input.proposals.length} 项资产身份合并`
    : `Confirm ${input.proposals.length} asset identity merge(s)`,
  type: 'run_confirmation',
})
