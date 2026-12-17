/** Desktop access to the same story assets used by Host tools. */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {
  AddImageRequest, AssetDetail, AssetFilter, AssetId, AssetImage, AssetImageId, AssetInput,
  AssetScope, AssetView, ManifestOptions, RemoteAssetManifest, ResolvedRef, ResolveImageOptions, StoryAssets,
  UpdateImageInput, VariantId,
} from './contract.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    storyAssetsRemote: StoryAssetsController
  }
}

/** The desktop may edit assets as a person. Only Host tools can assign an Agent origin. */
export class StoryAssetsController extends TypertRemoteService {
  constructor(ctx: Context, private readonly assets: StoryAssets) {
    super(ctx, 'storyAssetsRemote', { namespace: 'storyAssets' })
  }

  /** @param scope - visible project or canvas. @param filter - optional category. @returns Live summaries. */
  @Remote
  list(scope: AssetScope, filter?: AssetFilter): readonly AssetView[] {
    return this.assets.list(scope, filter)
  }

  /** @param id - asset ID. @returns All live variants and images. */
  @Remote
  get(id: AssetId): AssetDetail {
    return this.assets.get(id)
  }

  /** @param scope - destination scope. @param input - edits from the UI. @returns Saved summary. */
  @Remote
  upsert(scope: AssetScope, input: AssetInput): AssetView {
    return this.assets.upsert(scope, input, { author: 'person' })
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
}
