export {
  PINNED_CAPTION_FONT_NAME,
  PINNED_CAPTION_FONT_SHA256,
  createManagedFfmpeg,
  escapeSubtitlesFilterPath,
  type ManagedFfmpegHandle,
  type ManagedFfmpegOptions,
} from './managed-ffmpeg.ts'
export {
  CANONICAL_DISSOLVE_8S_CAPTIONS,
  HETEROGENEOUS_SAMPLE_SPECS,
  buildAssDocument,
  buildCanonicalDissolve8sEdl,
  escapeAssText,
  generateDissolve8sFixture,
  generateHeterogeneousSamples,
  type CanonicalCaptionCue,
  type GeneratedHeterogeneousSamples,
  type HeterogeneousSampleKey,
  type HeterogeneousSampleSpec,
} from './samples.ts'
export {
  DISSOLVE_8S_CHECKPOINTS,
  measureAudioRms,
  probeFixtureMedia,
  sampleFrameMetrics,
  verifyDissolve8sCheckpoints,
  type Dissolve8sVerificationReport,
  type FrameMetrics,
  type ProbedFixtureMedia,
  type RgbTriplet,
} from './checkpoints.ts'
