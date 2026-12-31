/** Host service for scoped characters, scenes, props and their visual references. */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { SqliteSession } from '@hua/db'
import type { AssetVideo, TaskInitiator } from '@hua/contracts'
import { uuidv7, type AssetVariantId, type CanvasId, type GenTaskId, type MediaObjectId, type NodeId, type ProjectId } from '@hua/ids'

/** Stable asset identity across renames. */
export type AssetId = Branded<'HuaStoryAssetId'>
/** One state of an asset, including its default state. */
export type VariantId = AssetVariantId
/** One binding between a variant and a media object. */
export type AssetImageId = Branded<'HuaStoryAssetImageId'>

/** @returns A new UUIDv7 asset ID. */
export const newAssetId = (): AssetId => brandString<AssetId>(uuidv7())
/** @returns A new UUIDv7 variant ID. */
export const newVariantId = (): VariantId => brandString<VariantId>(uuidv7())
/** @returns A new UUIDv7 image binding ID. */
export const newAssetImageId = (): AssetImageId => brandString<AssetImageId>(uuidv7())

/** Codes for localized reports from callers of the asset service. */
export const HUA_ASSET_ERROR_CODES = [
  'HUA_ASSET_NOT_FOUND',
  'HUA_ASSET_VARIANT_NOT_FOUND',
  'HUA_ASSET_INVALID_INPUT',
  'HUA_ASSET_CONFLICT',
  'HUA_ASSET_MEDIA_INVALID',
  'HUA_ASSET_STORAGE_FAILED',
] as const

/** A stable failure discriminator. */
export type AssetErrorCode = typeof HUA_ASSET_ERROR_CODES[number]

/** The diagnostic cause stays separate from the public code. */
export class AssetError extends HarnessError {
  constructor(override readonly code: AssetErrorCode, options?: ErrorOptions) {
    super(code, code, options)
    this.name = 'AssetError'
  }
}

/** The project service selects the scope before calling storyAssets. */
export type AssetScope =
  | { readonly kind: 'canvas'; readonly id: CanvasId }
  | { readonly kind: 'project'; readonly id: ProjectId }

/** The asset type determines its reference prefix. */
export type AssetType = 'character' | 'scene' | 'prop'

/** One state to merge by key. A parent can be chosen only at creation. */
export interface VariantInput {
  readonly stateKey: string
  readonly title: string
  readonly inheritsFromVariantId?: VariantId
}

/** Omitted optional fields are retained. Null clears the corresponding value. */
export interface AssetInput {
  readonly id?: AssetId
  /** When true, fail with `HUA_ASSET_CONFLICT` instead of updating a same-type, same-name asset. */
  readonly createOnly?: boolean
  readonly type: AssetType
  readonly name: string
  readonly description?: string | null
  /** Optional first clip when creating a new asset. */
  readonly videoMediaId?: MediaObjectId
  readonly voiceMediaId?: MediaObjectId | null
  readonly variants?: readonly VariantInput[]
}

/** Summary without hydrated variants or images. */
export interface AssetView {
  readonly id: AssetId
  readonly scope: AssetScope
  readonly type: AssetType
  readonly refKey: string
  readonly name: string
  readonly description: string | null
  readonly videoCount: number
  readonly voiceMediaId: MediaObjectId | null
  /** Display vocabulary for prompt editors without loading images or inheritance. */
  readonly variantRefs?: readonly Pick<AssetVariant, 'title' | 'refKey'>[]
  readonly defaultVariantId: VariantId
  readonly origin: TaskInitiator
}

/** The reserved state key "base" identifies the default variant. */
export interface AssetVariant extends VariantInput {
  /** Changes even when the user switches away and back. */
  readonly selectionVersion?: number
  readonly id: VariantId
  readonly assetId: AssetId
  readonly refKey: string
}

/** Controls initial image metadata and explicit primary selection. */
export interface AddImageOptions {
  readonly caption?: string
  readonly isPrimary?: boolean
}

/** Updates fields on an existing image binding. Null clears its caption. */
export interface UpdateImageInput {
  readonly caption?: string | null
  readonly isPrimary?: boolean
}

export type ImageResultPolicy = 'primary' | 'additional' | 'candidate'

/** Inputs captured before dispatch. */
export interface ImageRequest {
  readonly resultPolicy: ImageResultPolicy
  readonly selectionVersion: number
  readonly descriptionRevision: string
  readonly styleRevision: string
}

/** A media binding owned by exactly one variant. */
export interface AssetImage {
  readonly id: AssetImageId
  readonly assetId: AssetId
  readonly variantId: VariantId
  readonly mediaId: MediaObjectId
  readonly refKey: string
  readonly caption: string | null
  /** Remote details identify annotated output even after the source node is removed. */
  readonly annotated?: true
  readonly isPrimary: boolean
  readonly candidateReason?: 'candidate' | 'selection_changed'
  readonly outdatedReasons?: readonly ('description' | 'style')[]
}

export interface VideoRequest {
  readonly mediaId: MediaObjectId
  readonly action: 'bind' | 'remove'
}

export interface VoiceRequest {
  readonly mediaId: MediaObjectId
  readonly action: VoiceAction
}

export type VoiceAction = 'bind' | 'primary' | 'remove'

/** Asset and all its live states and media bindings. */
export interface AssetDetail extends AssetView {
  readonly videos: readonly AssetVideo[]
  /** Primary first. The first item is also exposed as voiceMediaId. */
  readonly voices: readonly MediaObjectId[]
  readonly variants: readonly AssetVariant[]
  readonly images: readonly AssetImage[]
  /** Excluded from manifests, covers and automatic storyboard references. */
  readonly candidates?: readonly AssetImage[]
  readonly imageNodes?: readonly { nodeId: NodeId; variantId: VariantId; resultPolicy: ImageResultPolicy }[]
}

/** Restricts a scope to one category. */
export interface AssetFilter {
  readonly type?: AssetType
}

/** Images are included by default. */
export interface ManifestOptions extends AssetFilter {
  readonly includeImages?: boolean
  /** Conservative token allowance in UTF-8 bytes, including separators. Defaults to 4096. */
  readonly maxTokens?: number
}

/** Direct lookup target for a model-facing key. */
export type ResolvedRef =
  | { readonly kind: 'asset'; readonly assetId: AssetId }
  | { readonly kind: 'variant'; readonly assetId: AssetId; readonly variantId: VariantId }
  | { readonly kind: 'image'; readonly assetId: AssetId; readonly variantId: VariantId; readonly imageId: AssetImageId; readonly mediaId: MediaObjectId }

/** Context used to select a story image from an asset reference. */
export interface ResolveImageOptions {
  /** Prompt or script text containing explicit variant references or a state name. */
  readonly text?: string
  /** Variant bound to the current episode, if any. */
  readonly episodeVariantId?: VariantId
}

/** Bare reference keys in one manifest only. */
export type RefIndex = ReadonlyMap<string, ResolvedRef>

/** Compact text and its matching lookup index. */
export interface AssetManifest {
  readonly text: string
  readonly refs: RefIndex
}

/** Image and optional metadata selected in the desktop. */
export interface AddImageRequest extends AddImageOptions {
  readonly mediaId: MediaObjectId
}

/** JSON representation of the Host's scope-local Map. */
export interface RemoteAssetManifest {
  readonly text: string
  readonly refs: Readonly<Record<string, ResolvedRef>>
}

/** Overrides for an asset copied into another scope. */
export interface CopyAssetOptions {
  /** Name of the copy. Defaults to the source name. */
  readonly name?: string
}

/** Local synchronous operations shared by Host tools and UI. */
export interface StoryAssets {
  /**
   * @param scope - project or standalone canvas.
   * @param filter - optional asset category.
   * @param onInvalid - Library-only reporting for skipped rows. Omit to require a complete list.
   * @returns Matching live asset summaries.
   */
  list(scope: AssetScope, filter?: AssetFilter, onInvalid?: (id: string, error: unknown) => void): readonly AssetView[]
  /**
   * @param scope - project or standalone canvas.
   * @returns Every reserved reference key in this scope, including soft-deleted tombstones.
   */
  reservedRefs(scope: AssetScope): readonly string[]
  /**
   * @param id - globally unique asset ID.
   * @returns The full asset snapshot.
   * @throws AssetError with HUA_ASSET_NOT_FOUND for an absent asset.
   */
  get(id: AssetId): AssetDetail
  /**
   * @param scope - scope in which the asset must reside.
   * @param input - match by ID, otherwise by type and normalized name.
   * @param origin - initiator assigned by the Host.
   * @returns The saved summary, retaining IDs and reference keys on updates.
   */
  upsert(scope: AssetScope, input: AssetInput, origin: TaskInitiator): AssetView
  /**
   * Copy an asset with its states, images, voices and clips in one transaction. The copy has its own IDs and media references.
   * @param id - live asset in any scope.
   * @param scope - destination scope.
   * @param options - optional name for the copy.
   * @param origin - initiator assigned by the Host.
   * @returns The new summary in the destination scope.
   * @throws AssetError with HUA_ASSET_CONFLICT when the destination already has this type and name. Nothing is merged.
   */
  copy(id: AssetId, scope: AssetScope, options: CopyAssetOptions, origin: TaskInitiator): AssetView
  /**
   * @param id - asset whose live rows should be removed.
   * @returns Nothing after the asset and its children are soft-deleted.
   * @throws AssetError with HUA_ASSET_NOT_FOUND for an absent asset.
   */
  delete(id: AssetId): void
  /**
   * @param id - live asset in any category.
   * @param input - bind a video once or detach it.
   * @returns Current clips in binding order.
   */
  changeVideo(id: AssetId, input: VideoRequest): readonly AssetVideo[]
  /**
   * @param id - live character.
   * @param mediaId - imported audio.
   * @param action - bind once, select a bound voice or detach it.
   * @returns Current voices, primary first.
   */
  changeVoice(id: AssetId, mediaId: MediaObjectId, action: VoiceAction): readonly MediaObjectId[]
  /**
   * @param id - non-default variant to soft-delete with its images.
   * @returns Nothing after the variant and its media references are removed.
   * @throws AssetError with HUA_ASSET_VARIANT_NOT_FOUND for an absent variant.
   */
  deleteVariant(id: VariantId): void
  /**
   * Commit ordered outputs once per task, including the primary change.
   * @param link - Synchronously records the first result ID, including on replay. Failure aborts the write. In-memory providers omit the session.
   */
  applyImageResults(variantId: VariantId, taskId: GenTaskId, request: ImageRequest, outputs: readonly MediaObjectId[],
    link?: (id: AssetImageId, session?: SqliteSession) => void): void
  /** Remember the policy for subsequent runs. A node already owned by another variant raises HUA_ASSET_CONFLICT. */
  setImageNode(variantId: VariantId, nodeId: NodeId, resultPolicy: ImageResultPolicy): void
  /**
   * @param variantId - target state.
   * @param mediaId - image from the media store.
   * @param opts - caption for a new image and optional primary selection.
   * @param origin - Set by the Host after importing a file for this image.
   * @returns The new or existing binding for the same variant and media.
   */
  addImage(variantId: VariantId, mediaId: MediaObjectId, opts?: AddImageOptions, origin?: 'upload'): AssetImage
  /**
   * @param id - image binding to update.
   * @param input - caption or primary image selection.
   * @returns The updated image snapshot.
   * @throws AssetError with HUA_ASSET_NOT_FOUND for an absent image.
   */
  updateImage(id: AssetImageId, input: UpdateImageInput): AssetImage
  /**
   * @param imageId - image binding to soft-delete.
   * @returns Nothing after its media reference is removed.
   * @throws AssetError with HUA_ASSET_NOT_FOUND for an absent image.
   */
  removeImage(imageId: AssetImageId): void
  /**
   * @param scope - scope visible to the model.
   * @param opts - optional category and image selection.
   * @returns The text and keys for precisely that selection.
   */
  manifest(scope: AssetScope, opts?: ManifestOptions): AssetManifest
  /**
   * @param scope - scope in which to resolve the key.
   * @param ref - bare reference or one prefixed with @.
   * @param imageOptions - optional text and episode binding for image selection.
   * @returns A live target in this scope, or undefined. With image options, selects an image by explicit variant reference, text state, episode binding, then default state.
   */
  resolveRef(scope: AssetScope, ref: string, imageOptions?: ResolveImageOptions): ResolvedRef | undefined
}

/** A child edit invalidates its owning asset. */
export type StoryAssetsChange =
  | { readonly kind: 'upsert' | 'delete'; readonly scope: AssetScope; readonly assetId: AssetId }

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * An asset write committed.
     * @mode emit
     * @param change - The affected asset, its scope, and the write operation.
     */
    'hua/story-assets/changed'(change: StoryAssetsChange): void
  }

  interface Context {
    /** Scoped story entities and their model-facing references. */
    storyAssets: StoryAssets
  }
}

/** Request to create or update one variant while preserving the asset's current Host metadata (such as name). */
export interface SaveAssetVariantRequest {
  /** Owning story asset ID. */
  readonly assetId: AssetId
  /** Explicit operation kind so Host never recreates a deleted variant during an edit. */
  readonly mode: 'create' | 'edit'
  /** Required when `mode === 'edit'`: original variant ID being edited for conflict detection. */
  readonly variantId?: VariantId
  /** Variant create or display-title update payload. */
  readonly variant: VariantInput
}

/** Request to locate an existing image-generation node for an asset/variant or create one on the canvas. */
export interface OpenAssetImageNodeRequest {
  readonly resultPolicy?: ImageResultPolicy
  /** Target canvas where the image-generation node lives or should be created. */
  readonly canvasId: CanvasId
  /** Asset being generated or located. */
  readonly assetId: AssetId
  /** Optional variant ID; defaults to the asset's default variant when omitted. */
  readonly variantId?: VariantId
}

/** Result returned after locating or creating an associated image-generation node. */
export interface OpenAssetImageNodeResult {
  /** Canvas containing the target node. */
  readonly canvasId: CanvasId
  /** Existing or newly created image-generation node ID. */
  readonly nodeId: NodeId
  /** `true` when a new image-generation node was created; `false` when an existing node was located. */
  readonly created: boolean
}
