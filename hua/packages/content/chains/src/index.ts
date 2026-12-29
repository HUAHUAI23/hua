/** @hua/chains 的 Host 服务与跨包数据类型。 */
export * from './contract.ts'
export type { ChainPreview, ChainSpend, PlaybookChainBinding, PlaybookChainHost } from './host.ts'
export * from './errors.ts'
export * from './failure.ts'
export * from './requests.ts'
export * from './results.ts'
export * from './registry.ts'
export * from './replay.ts'
export { createFakeChains, type FakeChainsOptions } from './fake.ts'
export type { ChainTargets, ChainTargets as FakeChainTargets } from './write-candidate.ts'
export { prepareChainInput, prepareChainRepair, prepareScreenplayMaterial, type AssetInventoryEntry, type AssetInventoryVariant, type ChainContext, type ChainInputServices, type ChainMediaSource } from './input.ts'
export { prepareChainQuote, prepareScreenplayQuote, estimateChainRun, checkChainApproval, type ChainQuote, type ChainLimits, type ChainPrice, type ChainPricing, type ChainSpendPolicy } from './quote.ts'
export { routesSchema, normalizeChainSpendConfig, type ChainSpendConfig, type Routes } from './spend.ts'
export * from './plugin.ts'
export { CHAIN_MIGRATIONS } from './migrations.ts'
export { ChainStore, type StoredChainRun } from './store.ts'
export type { ChainInput } from './stored-input.ts'
export type { ApplicationReservation, ChainAppliedEvent, ChainApplicationId, PendingApplication } from './applications.ts'
export * from './jobs.ts'
export * from './json-output.ts'
export * from './repair.ts'
export { styleChain, executeStyleChain } from './chains/style/chain.ts'
export { styleProtocols } from './chains/style/prompt.ts'
export {
  StylePromptProfileStrictSchema, StyleBindResultSchema, StylePromptProfilePatchSchema, StyleBindPatchSchema,
  parseStyleBindResult, parseStyleBindPatch, type StyleBindResult, type StyleBindPatch,
} from './chains/style/schema.ts'
export {
  applyStyleBindPatch, type AppliedStylePatch, type StyleField, type StyleProfileFields,
} from './chains/style/patch.ts'
export { applyStoredCandidate, recoverStoredApplications, type ChainApplicationHost } from './apply.ts'
export type { ChainModelBinding, ChainPreviewEvent, ChainCallUsage, ChainModelStream } from './stream.ts'
export * from './controller.ts'
export { screenplayProtocols } from './writing/screenplay/prompt.ts'
export {
  MAX_SCREENPLAY_CHARS, screenplayBasisRefs, parseScreenplayOutput, splitWrittenText, joinWrittenText, executeScreenplayChain, screenplayChain,
} from './writing/screenplay/chain.ts'
export { assetsExtractChain, executeAssetsExtractChain } from './chains/assets-extract/chain.ts'
export { assetsExtractProtocols } from './chains/assets-extract/prompt.ts'
export {
  AssetExtractionItemSchema, AssetExtractionOutputSchema, AssetExtractionStateSchema,
  MAX_EXTRACTION_ASSETS, MAX_EXTRACTION_STATES, MAX_EXTRACTION_UNRESOLVED,
  type AssetExtractionItem, type AssetExtractionOutput, type AssetExtractionState,
} from './chains/assets-extract/schema.ts'
export {
  createAssetsExtractParser, inventoryFromManifest, makeAssetCandidateId, normalizeAssetStateKey,
  reconcileAssetsExtraction, type ReconciledAssetsExtraction, type ReconcileAssetsExtractionOptions,
} from './chains/assets-extract/delta.ts'
export {
  storyboardChain,
  executeStoryboardChain,
  parseStoryboardOutput,
  storyboardBasisRefs,
  MAX_STORYBOARD_CHARS,
  type StoryboardOutputValue,
  type ParseStoryboardOutputOptions,
} from './writing/storyboard/chain.ts'
export { storyboardProtocols } from './writing/storyboard/prompt.ts'
export {
  shotsCompileChain,
  executeShotsCompileChain,
  parseShotsCompileOutput,
} from './chains/shots-compile/chain.ts'
export { shotsCompileProtocols } from './chains/shots-compile/prompt.ts'
export {
  STORYBOARD_SHOT_ID_PATTERN,
  stripInvisibleMarks,
  readStoryboardDuration,
  readStoryboardContinuation,
  formatContinuationLine,
  normalizeStoryboardText,
  parseStoryboardDocument,
  renderStoryboardShot,
  formatStoryboardDocument,
  createStoryboardShotId,
  ensureStoryboardShotIds,
  renumberStoryboardShots,
  repairStoryboardShotIds,
  mergeStoryboardByShotId,
  removeStoryboardShots,
  insertStoryboardShot,
  replaceStoryboardShot,
  type StoryboardDuration,
  type StoryboardContinuation,
  type StoryboardUnreadContinuation,
  type StoryboardDocumentShot,
  type StoryboardParseError,
  type StoryboardParseResult,
  type StoryboardShotChange,
  type MergeStoryboardResult,
  type StoryboardEditResult,
  type StoryboardShotDraft,
  type StoryboardIdRepair,
  type FormatStoryboardShotInput,
} from './writing/storyboard/protocol.ts'
export { reviewChain, executeReviewChain } from './production/review/chain.ts'
export { reviewProtocols } from './production/review/prompt.ts'
export { NO_MEDIA_MARKER, NO_VIDEO_MARKER, watchProtocols } from './production/watch/prompt.ts'
export {
  preflightWatchModalities, validateWatchSegment, validateWatchSegments, sampleWatchFrameTimes, createWatchMediaReader,
  type WatchMediaRecord, type WatchDerivedFrame, type WatchMediaDeriver, type WatchMediaLibrary,
  type WatchImageAttachmentStore, type WatchMediaSamplingConfig, type WatchMediaReaderOptions,
} from './production/watch/preflight.ts'
export {
  WATCH_CONCURRENCY, MAX_WATCH_OBSERVATION_CHARS, MAX_WATCH_LIST_ITEMS, MAX_WATCH_ITEM_CHARS,
  inOrder, parseWatchObservation, createWatchExecutor, executeWatchChain, createWatchChain, watchChain,
  type InOrderOptions, type WatchChainOptions,
} from './production/watch/chain.ts'
export { localChains } from './local.ts'
