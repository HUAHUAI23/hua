/**
 * 真人素材备案 on 蘑菇云: assets are registered with the connection's own key at the host its videos
 * go to, and belong to that key's account there. There is no group to prepare and nothing to set; an
 * asset is used as `asset://<id>` once `active`. 蘑菇云 cleans up assets itself and offers no delete,
 * so removal only forgets one here.
 */
import { createHash } from 'node:crypto'

import { MoguReviewConfigSchema, type MediaReviewErrorCode, type MoguReviewConfig } from '@mina/contracts/modules/media-review'
import type { ResourceKind, ResourceRole } from '@mina/contracts/modules/tasks'
import { z } from 'zod'

import { ReviewError, type ConnectionKey, type ReviewContext, type ReviewDriver, type ReviewInspection } from '../../review-driver'
import { seedanceReviews, seedanceTakesAssets } from '../seedance-assets'
import { MoguAssetClient, MoguAssetError } from './client'

const ConnectionKeySchema = z.object({ apiKey: z.string().min(1), baseUrl: z.url() })
const MoguReviewStateSchema = z.object({ host: z.string().min(1) })
type MoguReviewState = z.infer<typeof MoguReviewStateSchema>
type Context<State = MoguReviewState> = ReviewContext<MoguReviewConfig, ConnectionKey, State>

/** Asset names take only letters, digits, CJK, underscores and hyphens. */
const assetName = (clientRef: string): string => clientRef.replace(/[^\p{L}\p{N}_-]/gu, '-')

export const classifyMoguReviewError = (error: unknown): MediaReviewErrorCode => {
  if (!(error instanceof MoguAssetError)) return 'transient'
  const { errorType, statusCode } = error
  if (statusCode === 401 || errorType === 'authentication_error') return 'auth_failed'
  if (statusCode === 403) return 'permission_denied'
  if (errorType === 'asset_store_unavailable') return 'space_unavailable'
  if (statusCode === 429 || statusCode >= 500 || statusCode === 0) return 'transient'
  if (errorType === 'invalid_asset_url') return 'source_unreachable'
  return 'rejected'
}

export class MoguReviewDriver implements ReviewDriver<MoguReviewConfig, ConnectionKey, MoguReviewState> {
  readonly upstream = 'mogu' as const
  readonly usesConnectionKey = true
  readonly configSchema = MoguReviewConfigSchema
  readonly secretSchema = ConnectionKeySchema
  readonly stateSchema = MoguReviewStateSchema

  constructor(private readonly client = new MoguAssetClient()) {}

  secretPreview(): string {
    return ''
  }

  spaceLabel(_config: MoguReviewConfig, state: MoguReviewState): string {
    return state.host
  }

  supports(model: string): boolean {
    return seedanceTakesAssets(model)
  }

  reviews(model: string, input: { kind: ResourceKind; role: ResourceRole }): boolean {
    return seedanceReviews(model, input)
  }

  async setup(context: Context<MoguReviewState | undefined>): Promise<{ spaceKey: string; state: MoguReviewState }> {
    // Proves the key; assets then live in the key's own library.
    await this.call(() => this.client.list(this.origin(context), context.secret.apiKey, { pageSize: 1 }))
    const host = new URL(context.secret.baseUrl).host
    const key = createHash('sha256').update(context.secret.apiKey).digest('hex').slice(0, 24)
    return { spaceKey: `${host}/${key}`, state: { host } }
  }

  async submit(context: Context, input: { sourceUrl: string; kind: ResourceKind; clientRef: string }): Promise<string> {
    const asset = await this.call(() => this.client.create(this.origin(context), context.secret.apiKey, {
      asset_type: input.kind, source_url: input.sourceUrl, name: assetName(input.clientRef),
    }))
    if (!asset.id) throw new ReviewError('transient', 'The asset API answered without an asset id.')
    return asset.id
  }

  async find(context: Context, clientRef: string): Promise<string | undefined> {
    const name = assetName(clientRef)
    // The name filter is fuzzy: only the exact name is ours.
    const listed = await this.call(() => this.client.list(this.origin(context), context.secret.apiKey, { name, pageSize: 20 }))
    return listed.items?.find(item => item.name === name && item.id)?.id
  }

  async inspect(context: Context, remoteId: string): Promise<ReviewInspection> {
    let asset
    try {
      asset = await this.client.get(this.origin(context), context.secret.apiKey, remoteId)
    } catch (error) {
      // Gone, or never this key's: it will never become usable.
      if (error instanceof MoguAssetError && error.statusCode === 404) return { state: 'rejected', detail: 'The asset no longer exists.' }
      throw new ReviewError(classifyMoguReviewError(error), error instanceof Error ? error.message : 'Reading the asset failed.')
    }
    if (asset.status === 'active') return { state: 'ready', ref: asset.uri ?? `asset://${remoteId}` }
    if (asset.status === 'failed' || asset.status === 'disabled') return { state: 'rejected', detail: `The asset is ${asset.status}.` }
    return { state: 'processing' }
  }

  /** 蘑菇云 has no delete and cleans up unused assets itself. */
  async remove(): Promise<void> {}

  private origin(context: Context<unknown>): string {
    return new URL(context.secret.baseUrl).origin
  }

  private async call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (error) {
      throw new ReviewError(classifyMoguReviewError(error), error instanceof Error ? error.message : 'The asset API failed.',
        error instanceof MoguAssetError ? {
          httpStatus: error.statusCode,
          ...(error.errorType ? { upstreamCode: error.errorType } : {}),
          ...(error.statusCode === 429 ? { throttled: true } : {}),
        } : undefined)
    }
  }
}
