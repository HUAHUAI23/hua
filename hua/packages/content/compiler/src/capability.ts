/** Resolve video settings using only the Host's model snapshot. */
import type { CompileReport } from '@hua/contracts'
import type { ShotDuration } from './settings.ts'
import type { ResolvedPrompt } from './references.ts'

type Mode = NonNullable<CompileReport['mode']>

/** Effective limits after applying model, resolution and input constraints. Zero disables a slot. */
export interface ShotCapabilities {
  readonly maxReferenceImages: number
  readonly maxReferenceVideos: number
  readonly maxReferenceAudio: number
  readonly maxKeyframeInputs: number
  /** Whether a reference audio input must be paired with an image or video input. */
  readonly referenceAudioRequiresVisualInput: boolean
  readonly defaultDurationSeconds: number
  /** Automatic-only editing keeps the model's sentinel out of the positive seconds report. */
  readonly automaticOnly?: boolean
  /** Unconstrained models preserve source timings without advertising them as model choices. */
  readonly undeclaredDurations?: boolean
  /** Positive seconds offered per mode. An absent or empty list disables the mode. */
  readonly durations: Readonly<Partial<Record<Mode, readonly number[]>>>
}

/** Confirmed storyboard timing takes precedence over the draft, including an explicit default. */
export interface ShotSettings {
  readonly plan?: Mode
  readonly duration?: ShotDuration
  readonly sourceDuration?: ShotDuration
}

/**
 * @param video Ordered video inputs, including generated frames.
 * @param model Supported modes and durations for the chosen configuration.
 * @param settings Draft settings and confirmed timing.
 * @param report Per-shot diagnostics and effective settings.
 * @returns Selected mode, retained for preview even when blocked.
 */
export function resolveVideoMode(video: ResolvedPrompt, model: ShotCapabilities, settings: ShotSettings, report: CompileReport): Mode {
  const hasImage = video.bindings.some(binding => binding.kind === 'image')
  const preferred = settings.plan ?? (video.bindings.length ? 'reference_images' : 'text_to_video')
  const hasContinuation = video.bindings.some(binding => binding.source.type === 'shot_output')
  let mode = hasContinuation ? 'first_frame' : preferred
  if (hasContinuation && preferred !== mode) {
    report.adjustments.push({ code: 'mode_fallback', before: preferred, after: mode })
  } else if (preferred === 'reference_images' && hasImage && (!model.maxReferenceImages || !model.durations.reference_images?.length)
    && model.durations.first_frame?.length) {
    mode = 'first_frame'
    report.adjustments.push({ code: 'mode_fallback', before: preferred, after: mode })
  }
  report.mode = mode
  const durations = model.durations[mode]
  const duration = settings.sourceDuration ?? settings.duration
  if (model.automaticOnly && durations) {
    if (duration?.kind === 'seconds') report.issues.push({ code: 'automatic_duration_required', severity: 'error' })
    return mode
  }
  if (!durations || durations[0] === undefined) {
    report.issues.push({ code: 'no_supported_video_mode', severity: 'error' })
    return mode
  }
  if (!model.undeclaredDurations) report.availableDurationSeconds = [...durations]
  const requested = duration?.kind === 'seconds' ? duration.seconds
    : durations.includes(model.defaultDurationSeconds) ? model.defaultDurationSeconds : durations[0]
  const seconds = durations.reduce((best, candidate) => {
    const difference = Math.abs(candidate - requested) - Math.abs(best - requested)
    return difference < 0 || (difference === 0 && candidate < best) ? candidate : best
  })
  if (seconds !== requested) report.adjustments.push({ code: 'duration_clamped', before: requested, after: seconds })
  report.durationSeconds = seconds
  return mode
}
