/** @hua/chains 的 Host 服务与跨包数据类型。 */
export * from './contract.ts'
export * from './errors.ts'
export * from './failure.ts'
export * from './requests.ts'
export * from './results.ts'
export * from './registry.ts'
export * from './replay.ts'
export { createFakeChains, type FakeChainsOptions } from './fake.ts'
export type { ChainTargets, ChainTargets as FakeChainTargets } from './write-candidate.ts'
export { prepareChainInput, prepareChainRepair, type AssetInventoryEntry, type AssetInventoryVariant, type ChainContext, type ChainInputServices, type ChainMediaSource } from './input.ts'
export { prepareChainQuote, estimateChainRun, checkChainApproval, type ChainQuote, type ChainLimits, type ChainPrice, type ChainPricing, type ChainSpendPolicy } from './quote.ts'
export * from './migrations.ts'
export { ChainStore, type StoredChainRun } from './store.ts'
export type { ChainInput } from './stored-input.ts'
export type { ApplicationReservation, ChainAppliedEvent, ChainApplicationId, PendingApplication } from './applications.ts'
export * from './jobs.ts'
export * from './json-output.ts'
export * from './repair.ts'
export { applyStoredCandidate, recoverStoredApplications, type ChainApplicationHost } from './apply.ts'
export type { ChainModelBinding, ChainCallUsage, ChainModelStream } from './stream.ts'
export * from './controller.ts'
export { screenplayProtocols } from './writing/screenplay/prompt.ts'
export {
  MAX_SCREENPLAY_CHARS, screenplayBasisRefs, parseScreenplayOutput, executeScreenplayChain, screenplayChain,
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
