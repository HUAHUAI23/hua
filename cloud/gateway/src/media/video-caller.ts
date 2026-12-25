import type { ConnectionId, GenTaskId } from '@hua/ids'
import {
  ProviderCallerError,
  VOLCENGINE_SEEDANCE_1_5_PRO_KEY,
  VOLCENGINE_SEEDANCE_2_0_FAST_KEY,
  VOLCENGINE_SEEDANCE_2_0_KEY,
  VOLCENGINE_SEEDANCE_KEYS,
  VolcengineArkSeedanceCaller,
  type HttpTransport,
  type ProviderStart,
  type ProviderTask,
  type ProviderTaskMedia,
} from '@hua/provider-callers'
import { z } from 'zod'
import { GatewayHttpError } from '../admission/errors.ts'
import type { MediaTaskRequest } from '../app.ts'
import type { Attempt, Requirements } from '../channels/selection.ts'
import { uuid } from '../contracts/http.ts'
import type { VerifiedInput } from './inputs.ts'
import type { MediaSubmission } from './tasks.ts'

/** The exact parameters validated for the video caller also supply the server's billing dimensions. */
export interface VideoSubmission extends MediaSubmission {
  readonly requires: Requirements
  start(attempt: Attempt, transport: HttpTransport, signal: AbortSignal): Promise<ProviderStart>
}

// Cover Ark's default 48-hour execution window plus an hour for submission and clock skew.
const VIDEO_URL_TTL_SECONDS = 49 * 60 * 60

const desktopMediaItem = z.strictObject({
  mediaObjectId: uuid,
  kind: z.enum(['image', 'video', 'audio']),
  role: z.enum(['first_frame', 'last_frame', 'reference', 'input']).optional(),
  metadata: z.strictObject({
    mimeType: z.string().optional(),
    hasAlpha: z.boolean().optional(),
    durationSeconds: z.number().optional(),
  }).optional(),
})

// generation-cloud sends the desktop task config. Its local IDs never resolve on the gateway.
const desktopVideoConfig = z.strictObject({
  model: z.string(),
  params: z.record(z.string(), z.unknown()),
  media: z.strictObject({
    firstFrame: desktopMediaItem.optional(),
    lastFrame: desktopMediaItem.optional(),
    referenceImages: z.array(desktopMediaItem),
    referenceVideos: z.array(desktopMediaItem),
    referenceAudios: z.array(desktopMediaItem),
  }),
})

type MediaKind = 'image' | 'video' | 'audio'
type MediaRole = 'first_frame' | 'last_frame' | 'reference'
type SlotDescriptor = {
  readonly kind: MediaKind
  readonly role: MediaRole
  readonly durationSeconds?: number
}

function invalid(): never {
  throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Invalid video model, parameters or input references')
}

function checkSlot(
  item: z.output<typeof desktopMediaItem>,
  expectedKind: MediaKind,
  expectedRole: MediaRole,
): SlotDescriptor {
  if (item.kind !== expectedKind || (item.role !== undefined && item.role !== expectedRole)) invalid()
  return {
    kind: expectedKind,
    role: expectedRole,
    ...(item.metadata?.durationSeconds !== undefined && { durationSeconds: item.metadata.durationSeconds }),
  }
}

function kindFromMime(mime: string): MediaKind {
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  invalid()
}

function flatMedia(
  model: string,
  params: Readonly<Record<string, unknown>>,
  inputs: readonly string[],
  verified: ReadonlyMap<string, VerifiedInput>,
): ProviderTaskMedia[] {
  const entries = inputs.map(mediaObjectId => {
    const input = verified.get(mediaObjectId)
    if (!input) invalid()
    return { mediaObjectId, mime: input.mime, kind: kindFromMime(input.mime) }
  })
  const imageCount = entries.filter(entry => entry.kind === 'image').length
  const nonImageCount = entries.length - imageCount
  const classic = model === VOLCENGINE_SEEDANCE_2_0_KEY || model === VOLCENGINE_SEEDANCE_2_0_FAST_KEY
  const frameMode = model === VOLCENGINE_SEEDANCE_1_5_PRO_KEY || (
    nonImageCount === 0
    && imageCount <= 2
    && (params.omniReferenceTaskType === undefined || params.omniReferenceTaskType === 'auto')
    && (classic || params.ratio === undefined || params.ratio === 'adaptive')
  )
  let imageIndex = 0
  return entries.map(({ mediaObjectId, mime, kind }) => {
    let role: MediaRole = 'reference'
    if (kind === 'image' && frameMode) {
      role = imageIndex === 0 ? 'first_frame' : imageIndex === 1 ? 'last_frame' : 'reference'
      imageIndex += 1
    }
    return { mediaObjectId, kind, role, metadata: { mimeType: mime } }
  })
}

/** Validate a Seedance request before freezing. Only verified, ordered input IDs can reach the provider. */
export function prepareSeedance(
  request: MediaTaskRequest,
  verified: ReadonlyMap<string, VerifiedInput>,
): VideoSubmission {
  const { model, inputs } = request
  const modelKey = VOLCENGINE_SEEDANCE_KEYS.find(key => key === model)
  if (!modelKey || request.kind !== 'video') invalid()
  const caller = new VolcengineArkSeedanceCaller(modelKey)

  let params = request.params
  let media: ProviderTaskMedia[]
  if (Object.hasOwn(params, 'params')) {
    const parsed = desktopVideoConfig.safeParse(params)
    if (!parsed.success || parsed.data.model !== model) invalid()
    const rawMedia = parsed.data.media
    const slots: SlotDescriptor[] = [
      ...(rawMedia.firstFrame ? [checkSlot(rawMedia.firstFrame, 'image', 'first_frame')] : []),
      ...(rawMedia.lastFrame ? [checkSlot(rawMedia.lastFrame, 'image', 'last_frame')] : []),
      ...rawMedia.referenceImages.map(item => checkSlot(item, 'image', 'reference')),
      ...rawMedia.referenceVideos.map(item => checkSlot(item, 'video', 'reference')),
      ...rawMedia.referenceAudios.map(item => checkSlot(item, 'audio', 'reference')),
    ]
    if (slots.length !== inputs.length) invalid()
    media = inputs.map((mediaObjectId, index) => {
      const slot = slots[index]!
      const input = verified.get(mediaObjectId)
      if (!input?.mime.startsWith(`${slot.kind}/`)) invalid()
      return {
        mediaObjectId,
        kind: slot.kind,
        role: slot.role,
        metadata: {
          mimeType: input.mime,
          ...(slot.durationSeconds !== undefined && { durationSeconds: slot.durationSeconds }),
        },
      }
    })
    params = parsed.data.params
  } else {
    media = flatMedia(modelKey, params, inputs, verified)
  }

  // Unit-price dimensions must be explicit in the request so the gateway never prices an unknown provider default.
  if (typeof params.resolution !== 'string') invalid()

  const task: ProviderTask = {
    model: modelKey,
    config: { model, params },
    media,
    mode: 'async',
    pricingInput: {},
  }
  try {
    caller.validate(task)
  } catch (error) {
    if (error instanceof ProviderCallerError) invalid()
    throw error
  }

  const kinds = [...new Set(media.map(item => item.kind))]
  const requires: Requirements = kinds.length === 0 ? {} : kinds.length === 1 ? { inputs: kinds[0]! } : { inputs: kinds }

  return {
    params,
    format: caller.format,
    requires,
    start({ key, route, lease, submissionId, model: alias }, transport, signal) {
      const upstream = alias === model ? caller : new VolcengineArkSeedanceCaller(modelKey, { upstreamModel: alias })
      return upstream.start(task, {
        connectionId: route.channelId as ConnectionId,
        taskId: lease.id as GenTaskId,
        source: 'cloud',
        transport,
        signal,
        baseUrl: route.upstream,
        submissionToken: submissionId,
        headers: { Authorization: `Bearer ${key.toString('utf8')}` },
        resolveMedia: ({ mediaObjectId, kind }) => {
          const input = verified.get(mediaObjectId)!
          if (kind === 'video') return input.signedUrl(VIDEO_URL_TTL_SECONDS)
          return input.dataUrl()
        },
      })
    },
  }
}
