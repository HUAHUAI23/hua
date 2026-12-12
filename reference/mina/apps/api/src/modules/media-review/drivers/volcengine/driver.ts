/**
 * 真人素材备案 on Volcengine's own API: one shared AIGC asset group per project in the Ark private
 * asset library, an asset per medium, `asset://<id>` in place of the medium once it is Active.
 * See docs/design/media-review and temp/private-media-management.md for the upstream's rules.
 */
import {
  VolcengineReviewConfigSchema,
  VolcengineReviewSecretSchema,
  type MediaReviewErrorCode,
  type VolcengineReviewConfig,
  type VolcengineReviewSecret,
} from '@mina/contracts/modules/media-review'
import type { ResourceKind, ResourceRole } from '@mina/contracts/modules/tasks'
import { z } from 'zod'

import { ReviewError, type ReviewContext, type ReviewDriver, type ReviewInspection, type ReviewMedium, type ReviewRefusal } from '../../review-driver'
import { seedanceReviews, seedanceTakesAssets } from '../seedance-assets'
import { ArkAssetClient, ArkOpenApiError, type ArkAssetAction } from './client'

/** The group the system finds or creates in each project when none is named. */
export const VOLCENGINE_REVIEW_GROUP_NAME = 'mina-assets'

const VolcengineReviewStateSchema = z.object({ groupId: z.string().min(1), groupName: z.string().optional() })
type VolcengineReviewState = z.infer<typeof VolcengineReviewStateSchema>
type Context<State = VolcengineReviewState> = ReviewContext<VolcengineReviewConfig, VolcengineReviewSecret, State>

const assetTypes: Record<ResourceKind, 'Image' | 'Video' | 'Audio'> = { image: 'Image', video: 'Video', audio: 'Audio' }

const matches = (code: string | undefined, pattern: RegExp): boolean => Boolean(code && pattern.test(code))

/**
 * Reduces an OpenAPI answer to what the interface tells apart. `NotFound` means different things per
 * call, so a call that expects it handles it before asking here.
 */
export const classifyVolcengineReviewError = (error: unknown): MediaReviewErrorCode => {
  if (!(error instanceof ArkOpenApiError)) return 'transient'
  const { errorCode, statusCode } = error
  if (statusCode === 401 || matches(errorCode, /Signature|AccessKey|Authorization|AuthFailure|Unauthorized|Credential|Authentication/i)) return 'auth_failed'
  if (statusCode === 429 || matches(errorCode, /Throttl|RateLimit|TooManyRequests|FlowLimit|RequestLimit/i)) return 'transient'
  if (statusCode === 403 || matches(errorCode, /AccessDenied|Forbidden|Permission|NotAuthorized|NotOpen|Unsubscribed|Entitlement|Quota/i)) return 'permission_denied'
  if (statusCode >= 500 || statusCode === 0) return 'transient'
  // A parameter the request left out, or a filter it shaped wrongly, is about our request, never
  // the space, even when the parameter's name mentions a group (`MissingParameter.Filter.GroupType`).
  if (matches(errorCode, /^MissingParameter\b|^InvalidParameter\.Filter\b/i)) return 'rejected'
  if (matches(errorCode, /Project|Group/i)) return 'space_unavailable'
  if (matches(errorCode, /Download|Fetch|URL|Url|Unreachable/)) return 'source_unreachable'
  return 'rejected'
}

/**
 * The published limits of one image asset (docs: 私域虚拟人像素材资产库使用指南): checked before
 * CreateAsset so a picture the library cannot take fails at once, with the reason, instead of after
 * an upload. A fact the medium does not carry is left to the upstream.
 */
export const VOLCENGINE_IMAGE_LIMITS = {
  minSide: 300,
  maxSide: 6000,
  /** Width / height, both exclusive. */
  minRatio: 0.4,
  maxRatio: 2.5,
  maxBytes: 30 * 1024 * 1024,
  formats: ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/tiff', 'image/gif', 'image/heic', 'image/heif'],
} as const

export const volcengineImageRefusal = (medium: ReviewMedium): ReviewRefusal | undefined => {
  if (medium.kind !== 'image') return undefined
  const limits = VOLCENGINE_IMAGE_LIMITS
  const mime = medium.mimeType?.toLowerCase()
  if (mime && !(limits.formats as readonly string[]).includes(mime)) return { reason: 'format', params: { format: mime.replace(/^image\//, '') } }
  if (medium.byteSize !== undefined && medium.byteSize >= limits.maxBytes) {
    return { reason: 'file_size', params: { sizeMb: Math.ceil(medium.byteSize / (1024 * 1024)), maxMb: limits.maxBytes / (1024 * 1024) } }
  }
  const { width, height } = medium
  if (!width || !height) return undefined
  if (width < limits.minSide || height < limits.minSide || width > limits.maxSide || height > limits.maxSide) {
    return { reason: 'dimensions', params: { width, height, min: limits.minSide, max: limits.maxSide } }
  }
  const ratio = width / height
  if (ratio <= limits.minRatio || ratio >= limits.maxRatio) {
    return { reason: 'aspect_ratio', params: { width, height, ratio: Math.round(ratio * 100) / 100, min: limits.minRatio, max: limits.maxRatio } }
  }
  return undefined
}

const FIND_PAGES = 5
const FIND_PAGE_SIZE = 50

const isNotFound = (error: unknown): boolean =>
  error instanceof ArkOpenApiError && (error.statusCode === 404 || matches(error.errorCode, /NotFound|NotExist/i))

export class VolcengineReviewDriver implements ReviewDriver<VolcengineReviewConfig, VolcengineReviewSecret, VolcengineReviewState> {
  readonly upstream = 'volcengine' as const
  readonly configSchema = VolcengineReviewConfigSchema
  readonly secretSchema = VolcengineReviewSecretSchema
  readonly stateSchema = VolcengineReviewStateSchema

  constructor(private readonly client = new ArkAssetClient()) {}

  secretPreview(secret: VolcengineReviewSecret): string {
    const id = secret.accessKeyId
    return id.length > 8 ? `${id.slice(0, 4)}…${id.slice(-4)}` : '••••'
  }

  spaceLabel(config: VolcengineReviewConfig, state: VolcengineReviewState): string {
    return `${state.groupName ?? state.groupId} · ${config.projectName}`
  }

  supports(model: string): boolean {
    return seedanceTakesAssets(model)
  }

  reviews(model: string, input: { kind: ResourceKind; role: ResourceRole }): boolean {
    return seedanceReviews(model, input)
  }

  refuses(medium: ReviewMedium): ReviewRefusal | undefined {
    return volcengineImageRefusal(medium)
  }

  async setup(context: Context<VolcengineReviewState | undefined>): Promise<{ spaceKey: string; state: VolcengineReviewState }> {
    const { config } = context
    // Proves the key pair and the project before anything is created.
    await this.call(context, 'ListAssetGroups', { Filter: { GroupType: 'AIGC' }, ProjectName: config.projectName, PageNumber: 1, PageSize: 1 })
    const state = config.groupId ? await this.namedGroup(context, config.groupId) : await this.sharedGroup(context)
    return { spaceKey: `${config.region}/${config.projectName}/${state.groupId}`, state }
  }

  async submit(context: Context, input: { sourceUrl: string; kind: ResourceKind; clientRef: string }): Promise<string> {
    const result = await this.call<{ Id?: string }>(context, 'CreateAsset', {
      GroupId: context.state.groupId,
      URL: input.sourceUrl,
      AssetType: assetTypes[input.kind],
      Name: input.clientRef,
      ProjectName: context.config.projectName,
    })
    if (!result.Id) throw new ReviewError('transient', 'CreateAsset answered without an asset id.')
    return result.Id
  }

  /**
   * Our own asset by the name we gave it. `Name` is a fuzzy filter, so the exact name is compared
   * here, a few pages deep; `GroupType` is required by ListAssets even beside `GroupIds`.
   */
  async find(context: Context, clientRef: string): Promise<string | undefined> {
    let nextToken: string | undefined
    for (let page = 0; page < FIND_PAGES; page += 1) {
      const result = await this.call<{ Items?: Array<{ Id?: string; Name?: string }>; NextToken?: string }>(context, 'ListAssets', {
        Filter: { GroupIds: [context.state.groupId], GroupType: 'AIGC', Name: clientRef },
        ProjectName: context.config.projectName,
        MaxResults: FIND_PAGE_SIZE,
        ...(nextToken ? { NextToken: nextToken } : {}),
      })
      const found = result.Items?.find(item => item.Name === clientRef && item.Id)?.Id
      if (found) return found
      nextToken = result.NextToken || undefined
      if (!nextToken) return undefined
    }
    return undefined
  }

  async inspect(context: Context, remoteId: string): Promise<ReviewInspection> {
    const result = await this.callUnlessMissing<{ Status?: string; FailureReason?: string; FailedReason?: string; Message?: string }>(
      context, 'GetAsset', { Id: remoteId, ProjectName: context.config.projectName })
    // Removed on the upstream's side while we waited: it will never become usable.
    if (!result) return { state: 'rejected', detail: 'The asset no longer exists.' }
    if (result.Status === 'Active') return { state: 'ready', ref: `asset://${remoteId}` }
    if (result.Status === 'Failed') {
      const detail = result.FailureReason ?? result.FailedReason ?? result.Message
      return { state: 'rejected', ...(detail ? { detail } : {}) }
    }
    return { state: 'processing' }
  }

  async remove(context: Context, remoteId: string): Promise<void> {
    await this.callUnlessMissing(context, 'DeleteAsset', { Id: remoteId, ProjectName: context.config.projectName })
  }

  private async namedGroup(context: Context<unknown>, groupId: string): Promise<VolcengineReviewState> {
    const group = await this.callUnlessMissing<{ Id?: string; Name?: string }>(context, 'GetAssetGroup', { Id: groupId, ProjectName: context.config.projectName })
    if (!group) throw new ReviewError('space_unavailable', `Asset group ${groupId} was not found in project ${context.config.projectName}.`)
    return { groupId, ...(group.Name ? { groupName: group.Name } : {}) }
  }

  /** The project's shared group, by its exact name; created the first time. */
  private async sharedGroup(context: Context<unknown>): Promise<VolcengineReviewState> {
    const listed = await this.call<{ Items?: Array<{ Id?: string; Name?: string }> }>(context, 'ListAssetGroups', {
      Filter: { Name: VOLCENGINE_REVIEW_GROUP_NAME, GroupType: 'AIGC' },
      ProjectName: context.config.projectName,
      PageNumber: 1,
      PageSize: 100,
    })
    const existing = listed.Items?.find(item => item.Name === VOLCENGINE_REVIEW_GROUP_NAME && item.Id)
    if (existing?.Id) return { groupId: existing.Id, groupName: VOLCENGINE_REVIEW_GROUP_NAME }
    let created: { Id?: string }
    try {
      created = await this.call(context, 'CreateAssetGroup', {
        Name: VOLCENGINE_REVIEW_GROUP_NAME,
        Description: 'Mina real-person media review',
        GroupType: 'AIGC',
        ProjectName: context.config.projectName,
      })
    } catch (error) {
      // Credentials already proved themselves above; failing to create the group is about the space.
      if (error instanceof ReviewError && error.code === 'rejected') throw new ReviewError('space_unavailable', error.message)
      throw error
    }
    if (!created.Id) throw new ReviewError('space_unavailable', 'CreateAssetGroup answered without a group id.')
    return { groupId: created.Id, groupName: VOLCENGINE_REVIEW_GROUP_NAME }
  }

  private async call<T>(context: Context<unknown>, action: ArkAssetAction, body: Record<string, unknown>): Promise<T> {
    const result = await this.request<T>(context, action, body, false)
    return result as T
  }

  /** For calls about one object, where its absence is an answer rather than a failure. */
  private async callUnlessMissing<T>(context: Context<unknown>, action: ArkAssetAction, body: Record<string, unknown>): Promise<T | undefined> {
    return this.request<T>(context, action, body, true)
  }

  private async request<T>(context: Context<unknown>, action: ArkAssetAction, body: Record<string, unknown>, missingIsAnswer: boolean): Promise<T | undefined> {
    try {
      return await this.client.call<T>({
        accessKeyId: context.secret.accessKeyId,
        secretAccessKey: context.secret.secretAccessKey,
        region: context.config.region,
      }, action, body)
    } catch (error) {
      // A missing project is about the settings, never an answer about the object.
      if (missingIsAnswer && isNotFound(error) && !matches((error as ArkOpenApiError).errorCode, /Project/i)) return undefined
      throw new ReviewError(classifyVolcengineReviewError(error), error instanceof Error ? error.message : `${action} failed.`, {
        action,
        ...(error instanceof ArkOpenApiError ? {
          httpStatus: error.statusCode,
          ...(error.errorCode ? { upstreamCode: error.errorCode } : {}),
          ...(error.requestId ? { requestId: error.requestId } : {}),
          ...(error.statusCode === 429 || matches(error.errorCode, /Throttl|RateLimit|TooManyRequests|FlowLimit|RequestLimit/i) ? { throttled: true } : {}),
        } : {}),
      })
    }
  }
}
