/** Desktop access to the same story assets used by Host tools. */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {
  AddImageRequest, AssetDetail, AssetFilter, AssetId, AssetImage, AssetImageId, AssetInput,
  AssetScope, AssetView, CopyAssetOptions, ManifestOptions, RemoteAssetManifest, ResolvedRef, ResolveImageOptions, StoryAssets,
  StoryAssetsChange, UpdateImageInput, VariantId, VideoRequest, VoiceRequest,
} from './contract.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    storyAssetsRemote: StoryAssetsController
  }
}

/** The desktop may edit assets as a person. Only Host tools can assign an Agent origin. */
export class StoryAssetsController extends TypertRemoteService {
  private readonly hostCtx: Context
  private disposed = false
  private readonly closeWatchers = new Set<() => void>()

  constructor(ctx: Context, private readonly assets: StoryAssets) {
    super(ctx, 'storyAssetsRemote', { namespace: 'storyAssets' })
    this.hostCtx = ctx
    ctx.effect(() => () => {
      this.disposed = true
      for (const close of this.closeWatchers) close()
      this.closeWatchers.clear()
    }, 'story-assets: remote watchers')
  }

  /** @param id - asset. @param input - video and requested edit. */
  @Remote
  changeVideo(id: AssetId, input: VideoRequest): void {
    this.assets.changeVideo(id, input)
  }

  /** @param id - character. @param input - audio and requested edit. */
  @Remote
  changeVoice(id: AssetId, input: VoiceRequest): void {
    this.assets.changeVoice(id, input.mediaId, input.action)
  }

  /** @param scope - visible project or canvas. @param filter - optional category. @returns Live summaries. */
  @Remote
  list(scope: AssetScope, filter?: AssetFilter): readonly AssetView[] {
    return this.assets.list(scope, filter)
  }

  /** @param scope - Project or standalone canvas. @returns Readable summaries and whether any records were skipped. */
  @Remote
  listForLibrary(scope: AssetScope): { items: readonly AssetView[]; incomplete: boolean } {
    let incomplete = false
    const items = this.assets.list(scope, undefined, (assetId, error) => {
      incomplete = true
      this.hostCtx.logger('hua-story-assets').warn('Cannot read story asset', { scope, assetId, error })
    })
    return { items, incomplete }
  }

  /** @param scope - visible project or canvas. @returns All reserved ref keys, including soft-deleted tombstones. */
  @Remote
  reservedRefs(scope: AssetScope): readonly string[] {
    return this.assets.reservedRefs(scope)
  }

  /** @param id - asset ID. @returns All live variants and images. */
  @Remote
  get(id: AssetId): AssetDetail {
    const asset = this.assets.get(id)
    const images = asset.images.map(image => this.hostCtx.mediaDerive.imageLineage(image.mediaId)?.kind === 'annotate'
      ? { ...image, annotated: true as const } : image)
    return { ...asset, images }
  }

  /** @param scope - destination scope. @param input - edits from the UI. @returns Saved summary. */
  @Remote
  upsert(scope: AssetScope, input: AssetInput): AssetView {
    return this.assets.upsert(scope, input, { author: 'person' })
  }

  /** @param id - asset in any scope. @param scope - destination scope. @param options - optional new name. @returns The independent copy. */
  @Remote
  copy(id: AssetId, scope: AssetScope, options: CopyAssetOptions): AssetView {
    return this.assets.copy(id, scope, options, { author: 'person' })
  }

  /** @param id - asset to soft-delete with its variants and images. */
  @Remote
  delete(id: AssetId): void {
    this.assets.delete(id)
  }

  /** @param id - non-default state to remove with its images. */
  @Remote
  deleteVariant(id: VariantId): void {
    this.assets.deleteVariant(id)
  }

  /**
   * @param variantId - target state.
   * @param input - image, caption and primary selection.
   * @returns New or existing binding.
   */
  @Remote
  addImage(variantId: VariantId, input: AddImageRequest): AssetImage {
    return this.assets.addImage(variantId, input.mediaId, input)
  }

  /** @param id - binding ID. @param input - metadata edits. @returns Updated binding. */
  @Remote
  updateImage(id: AssetImageId, input: UpdateImageInput): AssetImage {
    return this.assets.updateImage(id, input)
  }

  /** @param imageId - binding to remove from its state. */
  @Remote
  removeImage(imageId: AssetImageId): void {
    this.assets.removeImage(imageId)
  }

  /** @param scope - visible scope. @param opts - selection and budget. @returns Text and JSON index. */
  @Remote
  manifest(scope: AssetScope, opts?: ManifestOptions): RemoteAssetManifest {
    const { text, refs } = this.assets.manifest(scope, opts)
    return { text, refs: Object.fromEntries(refs) }
  }

  /**
   * @param scope - visible scope.
   * @param ref - bare key or @key.
   * @param imageOptions - optional state selection.
   * @returns The live target, or null for an unresolved key.
   */
  @Remote
  resolveRef(scope: AssetScope, ref: string, imageOptions?: ResolveImageOptions): ResolvedRef | null {
    return this.assets.resolveRef(scope, ref, imageOptions) ?? null
  }

  /**
   * Stream committed story asset changes from the Host to connected Clients.
   * @param signal - Aborted when the client disconnects or unsubscribes.
   * @returns Async stream of change notifications.
   */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<StoryAssetsChange> {
    const queue: StoryAssetsChange[] = []
    let wake: (() => void) | undefined
    const notify = (): void => {
      const resolve = wake
      wake = undefined
      resolve?.()
    }
    const dispose = this.hostCtx.on('hua/story-assets/changed', change => {
      queue.push(change)
      notify()
    })
    this.closeWatchers.add(notify)
    signal.addEventListener('abort', notify, { once: true })
    try {
      while (!signal.aborted && !this.disposed) {
        const next = queue.shift()
        if (next !== undefined) {
          yield next
          continue
        }
        await new Promise<void>(resolve => { wake = resolve })
      }
    } finally {
      signal.removeEventListener('abort', notify)
      this.closeWatchers.delete(notify)
      dispose()
    }
  }
}
