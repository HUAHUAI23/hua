/** Host-side remote operations and binary upload route for `@hua/ui-assets`. */
import { ReadableStream as NodeReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@hua/canvas'
import { addLibraryNodes, libraryUses, validateSelection } from './library.ts'
import { CanvasIdSchema, MediaObjectIdSchema, ProjectIdSchema } from '@hua/contracts'
import type {} from '@hua/gen-tasks'
import { MediaError } from '@hua/media-store'
import type { MediaFilter, MediaPage } from '@hua/media-store/library-types'
import {
  AssetError,
  AssetActions,
  type AssetView,
  type VariantId,
} from '@hua/story-assets'
import {
  ASSET_IMAGE_UPLOAD_PATH,
  MAX_ASSET_IMAGE_UPLOAD_BYTES,
  type LibraryReference,
  type LibraryIds,
  type LibraryUses,
  type LibraryRemoval,
  type LibraryPlacement,
  type LibraryFocus,
  type OpenAssetImageNodeRequest,
  type OpenAssetImageNodeResult,
  type SaveAssetVariantRequest,
} from './types.ts'

export {
  ASSET_IMAGE_UPLOAD_PATH,
  MAX_ASSET_IMAGE_UPLOAD_BYTES,
  type OpenAssetImageNodeRequest,
  type OpenAssetImageNodeResult,
  type SaveAssetVariantRequest,
  type UploadAssetImageRequest,
} from './types.ts'

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
class UploadLimitError extends Error {
  constructor(readonly status: 400 | 413, readonly code: 'HUA_ASSET_MEDIA_INVALID', message: string) {
    super(message)
  }
}

function parseContentType(header: string | null): string {
  if (!header) return ''
  return header.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

function createBoundedBinaryStream(
  source: ReadableStream<Uint8Array>,
  maxBytes: number,
  onLimitError: (error: UploadLimitError) => void,
): NodeReadableStream<Uint8Array> {
  const reader = source.getReader()
  let totalBytes = 0

  return new NodeReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) {
        if (totalBytes === 0) {
          const emptyError = new UploadLimitError(400, 'HUA_ASSET_MEDIA_INVALID', 'Image upload body is empty.')
          onLimitError(emptyError)
          controller.error(emptyError)
          return
        }
        controller.close()
        return
      }
      totalBytes += value.byteLength
      if (totalBytes > maxBytes) {
        const limitError = new UploadLimitError(
          413,
          'HUA_ASSET_MEDIA_INVALID',
          `Image upload exceeds the ${maxBytes}-byte limit.`,
        )
        onLimitError(limitError)
        await reader.cancel(limitError).catch((_cancelError: unknown) => {
          // Stream may already be closed by the peer; the limit error is reported to the caller.
        })
        controller.error(limitError)
        return
      }
      controller.enqueue(value)
    },
    async cancel(reason) {
      await reader.cancel(reason).catch((_cancelError: unknown) => {
        // Ignore downstream cancel errors after aborting or exceeding the byte limit.
      })
    },
  })
}

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status })
}

/** Host remote service providing variant save, binary image upload route, and canvas image-node jump for `@hua/ui-assets`. */
export class AssetActionsRemote extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'storyAssets', 'mediaStore', 'canvas']

  constructor(ctx: Context) {
    super(ctx, 'assetActionsRemote', { namespace: 'assetActions' })
    ctx.inject(['connection'], scope => {
      scope.effect(
        () => scope.connection.fetch.register({
          path: ASSET_IMAGE_UPLOAD_PATH,
          methods: ['POST'],
          requestBody: 'streaming',
          fetch: request => this.handleUploadHttp(request),
        }),
        'hua-ui-assets: binary image upload route',
      )
    })
  }

  private personOrigin() {
    const peer = this.ctx.invocation?.peer
    if (!peer) throw new AssetError('HUA_ASSET_INVALID_INPUT')
    return { author: 'person', clientId: peer.id } as const
  }

  /**
   * Check the destination before inserting an original into a draft. This grants no access.
   * @param request - Media and destination session, with its canvas for an unbound draft.
   * @returns Whether the session can already use the original.
   */
  @Remote('canReferenceMedia')
  canReferenceMedia(request: LibraryReference): boolean {
    const mediaId = MediaObjectIdSchema.parse(request.mediaId)
    const { canvas, mediaStore } = this.ctx
    if (!mediaStore.get(mediaId)) return false
    const project = canvas.projectForSession?.(request.sessionId)
    if (project) return mediaStore.projectAccess(project, mediaId)
    if (!request.canvasId) return false
    const target = canvas.get(CanvasIdSchema.parse(request.canvasId))
    if (target.projectId) return mediaStore.projectAccess(target.projectId, mediaId)
    return canvas.read(target.id).nodes.some(({ data }) => {
      if (data.nodeType === 'local_upload') return data.media?.mediaObjectId === mediaId
      if (data.nodeType !== 'image_generation' && data.nodeType !== 'video_generation') return false
      return data.mediaView.versions.some(version => version.mediaIds.includes(mediaId))
        || Object.values(data.mediaSlots).some(items => items.some(({ source }) =>
          source.type === 'media_object' && source.mediaObjectId === mediaId))
    })
  }

  /**
   * @param ids Originals selected in the global library.
   * @returns Live canvas uses across workspaces, independent of the list filters.
   */
  @Remote('mediaUses')
  mediaUses(ids: LibraryIds): LibraryUses {
    return libraryUses(this.ctx.canvas, ids)
  }

  /**
   * @param request Explicit destination and selected originals in insertion order.
   * @returns First new node to focus after the atomic edit.
   */
  @Remote('addMedia')
  addMedia(request: LibraryPlacement): LibraryFocus {
    return { nodeId: addLibraryNodes(this.ctx, request.canvasId, request.items, this.personOrigin()) }
  }

  /**
   * @param items Selected original IDs and import revisions.
   * @param confirmed Uses shown in the confirmation dialog.
   * @returns False without deleting if the uses changed.
   */
  @Remote('removeMedia')
  removeMedia(items: LibraryRemoval, confirmed: LibraryUses): boolean {
    validateSelection(items)
    const current = this.mediaUses(items.map(item => item.id))
    if (current.length !== confirmed.length || current.some((use, i) => {
      const previous = confirmed[i]
      return !previous || previous.mediaId !== use.mediaId || previous.canvasId !== use.canvasId
        || previous.nodeId !== use.nodeId || previous.canvasTitle !== use.canvasTitle || previous.nodeTitle !== use.nodeTitle
    })) return false
    this.ctx.mediaStore.removeFromLibrary(items)
    return true
  }

  /** Read local originals without changing the scope of story references. */
  @Remote('listMedia')
  listMedia(filter: MediaFilter): MediaPage {
    return this.ctx.mediaStore.list(filter, this.ctx.get('genTasks'))
  }

  private async uploadOriginal(request: Request, params: URLSearchParams): Promise<Response> {
    const name = params.get('filename')?.trim()
    const project = ProjectIdSchema.safeParse(params.get('projectId'))
    if (!request.body || !name || name.length > 255 || /[/\\]/u.test(name)
      || !project.success || !this.ctx.canvas.workspaces?.().some(item => item.projectId === project.data)) {
      return jsonError(400, 'HUA_ASSET_INVALID_INPUT', 'Choose a file and an existing workspace.')
    }
    const mime = parseContentType(request.headers.get('content-type'))
    if (!/^(image|video|audio)\//u.test(mime)) return jsonError(415, 'HUA_ASSET_MEDIA_INVALID', 'Unsupported media type.')
    try {
      const media = await this.ctx.mediaStore.importStream(NodeReadableStream.from(request.body), {
        purpose: 'upload', mimeHint: mime, signal: request.signal,
        owner: { kind: 'library_upload', id: project.data, role: name },
        onCommit(object) {
          if (!/^(image|video|audio)\//u.test(object.mime)) throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
        },
      })
      return Response.json({ id: media.id })
    } catch (error) {
      if (!(error instanceof MediaError)) throw error
      return jsonError(error.code === 'HUA_MEDIA_TOO_LARGE' ? 413 : 400, 'HUA_ASSET_MEDIA_INVALID', error.code)
    }
  }

  /**
   * Handle an authenticated streaming binary POST upload on {@link ASSET_IMAGE_UPLOAD_PATH}.
   * Validates MIME type and enforces {@link MAX_ASSET_IMAGE_UPLOAD_BYTES} before and during streaming.
   * @param request - Incoming Fetch request with raw image bytes in the body.
   * @returns JSON response with the persisted `AssetImage` binding or structured error payload.
   */
  async handleUploadHttp(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return jsonError(405, 'HUA_ASSET_INVALID_INPUT', 'Only POST is supported for asset image uploads.')
    }

    const url = new URL(request.url)
    if (url.searchParams.has('filename')) return this.uploadOriginal(request, url.searchParams)
    const variantIdParam = url.searchParams.get('variantId')?.trim()
    if (!variantIdParam) {
      return jsonError(400, 'HUA_ASSET_INVALID_INPUT', 'Missing required variantId query parameter.')
    }
    const variantId = variantIdParam as VariantId
    const caption = url.searchParams.get('caption') ?? undefined
    const isPrimaryParam = url.searchParams.get('isPrimary')
    const isPrimary = isPrimaryParam === null ? undefined : (isPrimaryParam === 'true' || isPrimaryParam === '1')

    const mimeType = parseContentType(request.headers.get('content-type'))
    if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
      return jsonError(415, 'HUA_ASSET_MEDIA_INVALID', 'Unsupported image MIME type.')
    }

    const contentLengthHeader = request.headers.get('content-length')
    if (contentLengthHeader !== null) {
      const declaredLength = Number(contentLengthHeader)
      if (!Number.isFinite(declaredLength) || declaredLength < 0) {
        return jsonError(400, 'HUA_ASSET_MEDIA_INVALID', 'Invalid Content-Length header.')
      }
      if (declaredLength === 0) {
        return jsonError(400, 'HUA_ASSET_MEDIA_INVALID', 'Image upload body is empty.')
      }
      if (declaredLength > MAX_ASSET_IMAGE_UPLOAD_BYTES) {
        return jsonError(413, 'HUA_ASSET_MEDIA_INVALID', `Image upload exceeds the ${MAX_ASSET_IMAGE_UPLOAD_BYTES}-byte limit.`)
      }
    }

    if (!request.body) {
      return jsonError(400, 'HUA_ASSET_MEDIA_INVALID', 'Image upload body is empty.')
    }

    let limitError: UploadLimitError | undefined
    const boundedStream = createBoundedBinaryStream(
      request.body,
      MAX_ASSET_IMAGE_UPLOAD_BYTES,
      error => { limitError = error },
    )

    try {
      const media = await this.ctx.mediaStore.importStream(boundedStream, {
        purpose: 'upload',
        mimeHint: mimeType,
        signal: request.signal,
      })
      const bound = this.ctx.storyAssets.addImage(variantId, media.id, {
        ...(caption !== undefined ? { caption } : {}),
        ...(isPrimary !== undefined ? { isPrimary } : {}),
      }, 'upload')
      return Response.json(bound, { status: 200 })
    } catch (error) {
      if (limitError) {
        return jsonError(limitError.status, limitError.code, limitError.message)
      }
      if (error instanceof AssetError) {
        const status = error.code === 'HUA_ASSET_VARIANT_NOT_FOUND' || error.code === 'HUA_ASSET_NOT_FOUND'
          ? 404
          : 400
        return jsonError(status, error.code, error.message)
      }
      const message = error instanceof Error ? error.message : 'Failed to upload asset image.'
      return jsonError(400, 'HUA_ASSET_MEDIA_INVALID', message)
    }
  }

  /**
   * Create or update a single variant while reading and preserving the asset's authoritative Host metadata
   * (such as its current name) so stale client detail snapshots never revert concurrent renames.
   * For `mode: 'edit'`, verifies that `variantId` still exists with the same state key so stale forms
   * cannot recreate a deleted variant or overwrite a replaced one.
   * @param request - Target asset ID, create/edit mode, optional original variant ID, and variant input.
   * @returns Updated asset view.
   */
  @Remote('saveVariant')
  saveVariant(request: SaveAssetVariantRequest): AssetView {
    return new AssetActions(this.ctx).saveVariant(request, { author: 'person' })
  }

  /**
   * Locate an existing image-generation node associated with an asset/variant on the target canvas,
   * or create a pre-filled image-generation node when none exists yet.
   * @param request - Target canvas, asset, and optional variant.
   * @returns Canvas and node identifiers to focus via `hua/canvas/navigate`.
   */
  @Remote('openImageNode')
  openImageNode(request: OpenAssetImageNodeRequest): OpenAssetImageNodeResult {
    return new AssetActions(this.ctx).openImageNode(request, this.personOrigin())
  }
}

/** Register the Host remote actions and binary upload route for `@hua/ui-assets`. */
export function apply(ctx: Context): void {
  ctx.plugin(AssetActionsRemote)
}
