export {
  createManagedFfmpeg,
  type ManagedFfmpegHandle,
  type ManagedFfmpegOptions,
} from './managed-ffmpeg.ts'
export {
  REFERENCE_SAMPLE_SPECS,
  generateReferenceSamples,
  type ExpectedShotSpan,
  type GeneratedReferenceSample,
  type GeneratedReferenceSamples,
  type RangeMs,
  type ReferenceSampleKey,
  type ReferenceSampleSpec,
} from './samples.ts'
export {
  REF_DEFAULT_LIMITS,
  assertValidRange,
  mergeVisualBatchReplies,
  planSampleTimesMs,
  resolveActualSampleTimeline,
  splitFrameBatches,
  type BatchFailure,
  type FrameBatchPlan,
  type MergedReferenceShot,
  type MergedVisualAnalysis,
  type RefSamplingLimits,
  type RejectedCut,
  type SampleTimelineResult,
  type VisualBatchReplyInput,
  type VisualShotSuggestion,
} from './timeline.ts'
export {
  THREE_BATCH_FAST_CUT_FRAMES_MS,
  TWO_BATCH_FAST_CUT_FRAMES_MS,
  VISUAL_REPLY_FIXTURES,
  type VisualReplyScenarioFixture,
} from './visual-replies.ts'
