/**
 * Whether a model really reads video or audio (docs/design/agent-plaza/19 §B). A relay may accept
 * a request with a video part, answer 200 and pass on only the text: the model then answers
 * without having seen anything. So a probe sends a clip whose content is known and checks the
 * answer, instead of trusting that the request went through. Each costs one small model call.
 */
import type { MediaProbeResult } from '@mina/contracts/modules/language-models'
import { generateText, type LanguageModel } from 'ai'

import { PROBE_AUDIO_BASE64, PROBE_VIDEO_BASE64 } from './probe-media'
import { transcribe, TranscriptionError, type AudioTransport, type TranscriptionTarget } from './transcription'
import { NO_VIDEO_MARKER, isVideoInputRejection, videoPart } from './video-parts'

const PROBE_TIMEOUT_MS = 90_000

const VIDEO_QUESTION = `What number is shown in this video, and what background colours appear, in order? Answer in one short line. If you did not receive any video, answer exactly ${NO_VIDEO_MARKER}.`

/** The probe clip shows "47" on red, then on blue: either colour with the number means the frames were read. */
export const readsProbeVideo = (answer: string): boolean => {
  const text = answer.toLowerCase()
  if (text.includes(NO_VIDEO_MARKER.toLowerCase())) return false
  return /47|四十七/.test(text) && /red|blue|红|蓝/.test(text)
}

export const probeVideoInput = async (model: LanguageModel, signal?: AbortSignal): Promise<MediaProbeResult> => {
  try {
    const result = await generateText({
      model, maxOutputTokens: 400, maxRetries: 0,
      abortSignal: signal ? AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]) : AbortSignal.timeout(PROBE_TIMEOUT_MS),
      messages: [{ role: 'user', content: [{ type: 'text', text: VIDEO_QUESTION }, videoPart(`data:video/mp4;base64,${PROBE_VIDEO_BASE64}`, 'probe clip')] }],
    })
    return readsProbeVideo(result.text) ? 'supported' : 'dropped'
  } catch (error) {
    if (signal?.aborted) throw error
    return isVideoInputRejection(error) ? 'refused' : 'unknown'
  }
}

/** The probe audio says "seven blue apples"; two of its words heard (in any language or as a digit) means it was transcribed. */
export const heardProbeAudio = (text: string): boolean => {
  const lower = text.toLowerCase()
  const hits = [/seven|7|七/, /blue|蓝/, /apple|苹果/].filter(pattern => pattern.test(lower)).length
  return hits >= 2
}

export const probeAudioInput = async (target: TranscriptionTarget, signal?: AbortSignal): Promise<{ result: MediaProbeResult; transport?: AudioTransport }> => {
  try {
    const transcript = await transcribe(target, { bytes: Buffer.from(PROBE_AUDIO_BASE64, 'base64'), mime: 'audio/mpeg', format: 'mp3', name: 'probe.mp3' },
      { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]) : AbortSignal.timeout(PROBE_TIMEOUT_MS) })
    return heardProbeAudio(transcript.text) ? { result: 'supported', transport: transcript.transport } : { result: 'dropped' }
  } catch (error) {
    if (signal?.aborted) throw error
    return { result: error instanceof TranscriptionError && error.refused ? 'refused' : 'unknown' }
  }
}
