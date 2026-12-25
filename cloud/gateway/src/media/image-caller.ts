import type { ConnectionId, GenTaskId } from '@hua/ids'
import {
  createVolcengineArkSeedream55Caller, createVolcengineArkSeedreamProCaller, ProviderCallerError,
  type HttpTransport, type ProviderStart, type ProviderTask,
} from '@hua/provider-callers'
import { z } from 'zod'
import { GatewayHttpError } from '../admission/errors.ts'
import type { MediaTaskRequest } from '../app.ts'
import type { Attempt } from '../channels/selection.ts'
import { uuid } from '../contracts/http.ts'
import type { VerifiedInput } from './inputs.ts'

/** The exact parameters validated for the caller also supply the server's billing dimensions. */
export interface ImageSubmission {
  readonly params: MediaTaskRequest['params']
  readonly format: string
  start(attempt: Attempt, transport: HttpTransport, signal: AbortSignal): Promise<ProviderStart>
}

// generation-cloud sends the desktop task config. Its local IDs never resolve on the gateway.
const desktopConfig = z.strictObject({
  model: z.string(),
  params: z.record(z.string(), z.unknown()),
  media: z.strictObject({
    inputImages: z.array(z.strictObject({
      mediaObjectId: uuid, kind: z.literal('image'), role: z.enum(['reference', 'input']).optional(),
      metadata: z.strictObject({
        mimeType: z.string().optional(), hasAlpha: z.boolean().optional(), durationSeconds: z.number().optional(),
      }).optional(),
    })),
  }),
})

function invalid(): never {
  throw new GatewayHttpError('HUA_GW_INVALID_REQUEST', 'Invalid image model, parameters or input references')
}

/** Validate a Seedream request before freezing. Only verified, ordered input IDs can reach the provider. */
export function prepareSeedream(request: MediaTaskRequest, verified: ReadonlyMap<string, VerifiedInput>): ImageSubmission {
  const { model, inputs } = request
  const factory = [createVolcengineArkSeedreamProCaller, createVolcengineArkSeedream55Caller]
    .find(create => create().key === model)
  if (!factory || request.kind !== 'image') invalid()
  const caller = factory()
  if (caller.key === '*' || !caller.validate) throw new Error('Missing Seedream input validation')
  let params = request.params
  if (Object.hasOwn(params, 'params')) {
    const parsed = desktopConfig.safeParse(params)
    if (!parsed.success || parsed.data.model !== model || parsed.data.media.inputImages.length !== inputs.length) invalid()
    params = parsed.data.params
  }
  const media = inputs.map(mediaObjectId => {
    const input = verified.get(mediaObjectId)
    if (!input?.mime.startsWith('image/')) invalid()
    return { mediaObjectId, kind: 'image', metadata: { mimeType: input.mime } }
  })
  const task: ProviderTask = {
    model: caller.key, config: { model, params, media: { inputImages: media } }, media, mode: 'sync', pricingInput: {},
  }
  try {
    caller.validate(task)
  } catch (error) {
    if (error instanceof ProviderCallerError) invalid()
    throw error
  }
  // No price band has been defined for custom pixel dimensions.
  if (typeof params.size === 'string' && /^\d+x\d+$/.test(params.size)) invalid()
  // Pro can return a base plus 16 layers. 5.5 sends the validated layer limit to Ark.
  const count = params.layerDecomposition ? params.maxImages ?? 17 : 1
  return {
    params: { ...params, count }, format: caller.format,
    start({ key, route, lease, submissionId, model: alias }, transport, signal) {
      const upstream = alias === model ? caller : factory({ upstreamModel: alias })
      return upstream.start(task, {
        connectionId: route.channelId as ConnectionId, taskId: lease.id as GenTaskId,
        source: 'cloud', transport, signal, baseUrl: route.upstream, submissionToken: submissionId,
        headers: { Authorization: `Bearer ${key.toString('utf8')}` },
        resolveMedia: ({ mediaObjectId }) => verified.get(mediaObjectId)!.dataUrl(),
      })
    },
  }
}
