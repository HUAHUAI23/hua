import type {
  AssetScope,
  StoryAsset,
  StoryAssetImage,
  StoryAssetSummary,
  StoryAssetVariant,
  StoryAssetVoice,
} from '@mina/contracts/modules/story-assets'

import type {
  CreateStoryAssetImageRecordInput,
  HydrateStoryAssetsInput,
  ListStoryAssetSummariesInput,
  CreateStoryAssetRecordInput,
  CreateStoryAssetVoiceRecordInput,
  CreateStoryAssetVariantRecordInput,
  ListStoryAssetsInput,
  MergeStoryAssetsRecordInput,
  MoveStoryAssetScopeInput,
  SetPrimaryStoryAssetImageInput,
  SetPrimaryStoryAssetVoiceInput,
  StoryAssetsRepository,
  UpdateStoryAssetImageRecordInput,
  UpdateStoryAssetRecordInput,
  UpdateStoryAssetVoiceRecordInput,
  UpdateStoryAssetVariantRecordInput,
} from '../../../modules/story-assets/story-assets.repository'
import { clone } from '../shared/clone'

export class FakeStoryAssetsRepository implements StoryAssetsRepository {
  readonly createAssetInputsForTest: CreateStoryAssetRecordInput[] = []
  readonly #assets = new Map<string, StoryAsset>()
  readonly #deletedAssetIds = new Set<string>()
  readonly #deletedImageIds = new Set<string>()
  readonly #deletedVoiceIds = new Set<string>()
  readonly #deletedVariantIds = new Set<string>()
  readonly #images = new Map<string, StoryAssetImage>()
  readonly #voices = new Map<string, StoryAssetVoice>()
  readonly #variants = new Map<string, StoryAssetVariant>()

  async createAsset(input: CreateStoryAssetRecordInput): Promise<StoryAsset> {
    this.createAssetInputsForTest.push(clone(input))
    if ([...this.#assets.values()].some((asset) =>
      this.sameScope(asset.scope, input.scope) &&
      asset.refKey === input.refKey &&
      !this.#deletedAssetIds.has(asset.id)
    )) {
      throw new Error('story_assets_scope_ref_key_uidx')
    }
    const asset: StoryAsset = {
      accountId: input.accountId,
      aliases: clone(input.aliases ?? []),
      assetType: input.assetType,
      attributes: input.attributes ?? {},
      createdAt: input.timestamp,
      ...(input.description ? { description: input.description } : {}),
      id: input.id,
      images: [],
      name: input.name,
      refKey: input.refKey,
      scope: clone(input.scope),
      updatedAt: input.timestamp,
      variants: [],
      voices: [],
    }
    const defaultVariant: StoryAssetVariant = {
      ...(input.defaultVariant.productionContext ? { productionContext: clone(input.defaultVariant.productionContext) } : {}),
      accountId: input.accountId,
      createdAt: input.timestamp,
      id: input.defaultVariant.id,
      isDefault: true,
      refKey: input.defaultVariant.refKey,
      sortOrder: 0,
      stateKey: input.defaultVariant.stateKey,
      storyAssetId: input.id,
      title: input.defaultVariant.title,
      updatedAt: input.timestamp,
    }
    this.#variants.set(defaultVariant.id, defaultVariant)
    this.#assets.set(asset.id, asset)
    return this.withRelations(asset)
  }

  async createImage(input: CreateStoryAssetImageRecordInput): Promise<StoryAssetImage> {
    if ([...this.#images.values()].some((image) =>
      image.storyAssetId === input.storyAssetId &&
      image.mediaObjectId === input.mediaObjectId &&
      !this.#deletedImageIds.has(image.id)
    )) {
      throw new Error('story_asset_images_asset_media_uidx')
    }
    if ([...this.#images.values()].some((image) => image.refKey === input.refKey && !this.#deletedImageIds.has(image.id))) {
      throw new Error('story_asset_images_ref_key_uidx')
    }
    if (input.isPrimary && [...this.#images.values()].some((image) =>
      image.storyAssetId === input.storyAssetId &&
      image.isPrimary &&
      !this.#deletedImageIds.has(image.id)
    )) {
      throw new Error('story_asset_images_primary_uidx')
    }
    const image: StoryAssetImage = {
      createdAt: input.timestamp,
      id: input.id,
      isPrimary: input.isPrimary,
      mediaObjectId: input.mediaObjectId,
      ...(input.profile ? { profile: clone(input.profile) } : {}),
      refKey: input.refKey,
      sortOrder: input.sortOrder,
      storyAssetId: input.storyAssetId,
      updatedAt: input.timestamp,
      variantId: input.variantId,
    }
    this.#images.set(image.id, image)
    return clone(image)
  }

  async createVariant(input: CreateStoryAssetVariantRecordInput): Promise<StoryAssetVariant> {
    const activeVariants = [...this.#variants.values()]
      .filter((variant) => !this.#deletedVariantIds.has(variant.id))
    if (activeVariants.some((variant) =>
      variant.storyAssetId === input.storyAssetId && variant.stateKey === input.stateKey
    )) {
      throw new Error('story_asset_variants_asset_state_uidx')
    }
    if (input.isDefault && activeVariants.some((variant) =>
      variant.storyAssetId === input.storyAssetId && variant.isDefault
    )) {
      throw new Error('story_asset_variants_asset_default_uidx')
    }
    const variant: StoryAssetVariant = {
      ...(input.productionContext ? { productionContext: clone(input.productionContext) } : {}),
      accountId: input.accountId,
      createdAt: input.timestamp,
      ...(input.description ? { description: input.description } : {}),
      id: input.id,
      ...(input.inheritsFromVariantId ? { inheritsFromVariantId: input.inheritsFromVariantId } : {}),
      isDefault: input.isDefault,
      ...(input.originEpisodeId ? { originEpisodeId: input.originEpisodeId } : {}),
      refKey: input.refKey,
      sortOrder: input.sortOrder,
      stateKey: input.stateKey,
      storyAssetId: input.storyAssetId,
      title: input.title,
      updatedAt: input.timestamp,
    }
    this.#variants.set(variant.id, variant)
    return clone(variant)
  }

  async createVoice(input: CreateStoryAssetVoiceRecordInput): Promise<StoryAssetVoice> {
    if ([...this.#voices.values()].some((voice) =>
      voice.storyAssetId === input.storyAssetId &&
      voice.mediaObjectId === input.mediaObjectId &&
      !this.#deletedVoiceIds.has(voice.id)
    )) {
      throw new Error('story_asset_voices_asset_media_uidx')
    }
    if ([...this.#voices.values()].some((voice) => voice.refKey === input.refKey && !this.#deletedVoiceIds.has(voice.id))) {
      throw new Error('story_asset_voices_ref_key_uidx')
    }
    if (input.isPrimary && [...this.#voices.values()].some((voice) =>
      voice.storyAssetId === input.storyAssetId &&
      voice.isPrimary &&
      !this.#deletedVoiceIds.has(voice.id)
    )) {
      throw new Error('story_asset_voices_primary_uidx')
    }
    const voice: StoryAssetVoice = {
      createdAt: input.timestamp,
      id: input.id,
      isPrimary: input.isPrimary,
      mediaObjectId: input.mediaObjectId,
      ...(input.note ? { note: input.note } : {}),
      refKey: input.refKey,
      storyAssetId: input.storyAssetId,
      updatedAt: input.timestamp,
    }
    this.#voices.set(voice.id, voice)
    return clone(voice)
  }

  async findAssetById(accountId: string, assetId: string): Promise<StoryAsset | undefined> {
    const asset = this.#assets.get(assetId)
    return asset?.accountId === accountId && !this.#deletedAssetIds.has(asset.id)
      ? this.withRelations(asset)
      : undefined
  }

  async findAssetByVariantId(accountId: string, variantId: string): Promise<StoryAsset | undefined> {
    const variant = this.#variants.get(variantId)
    return variant && !this.#deletedVariantIds.has(variant.id)
      ? this.findAssetById(accountId, variant.storyAssetId)
      : undefined
  }

  /** Test lifecycle helper mirroring project-scope asset graph soft deletion. */
  async softDeleteScopeForTest(accountId: string, scope: AssetScope): Promise<void> {
    const assetIds = new Set(
      [...this.#assets.values()]
        .filter((asset) => asset.accountId === accountId && this.sameScope(asset.scope, scope))
        .map((asset) => asset.id),
    )
    for (const assetId of assetIds) this.#deletedAssetIds.add(assetId)
    for (const variant of this.#variants.values()) {
      if (assetIds.has(variant.storyAssetId)) this.#deletedVariantIds.add(variant.id)
    }
    for (const image of this.#images.values()) {
      if (assetIds.has(image.storyAssetId)) this.#deletedImageIds.add(image.id)
    }
    for (const voice of this.#voices.values()) {
      if (assetIds.has(voice.storyAssetId)) this.#deletedVoiceIds.add(voice.id)
    }
  }

  async findAssetByRefKey(input: { accountId: string; refKey: string; scope: AssetScope }): Promise<StoryAsset | undefined> {
    const asset = [...this.#assets.values()].find((item) =>
      item.accountId === input.accountId &&
      this.sameScope(item.scope, input.scope) &&
      item.refKey === input.refKey &&
      !this.#deletedAssetIds.has(item.id)
    )
    return asset ? this.withRelations(asset) : undefined
  }

  async hydrateAssets(input: HydrateStoryAssetsInput): Promise<StoryAsset[]> {
    return input.assetIds
      .map((assetId) => this.#assets.get(assetId))
      .filter((asset): asset is StoryAsset =>
        Boolean(asset) && asset!.accountId === input.accountId && !this.#deletedAssetIds.has(asset!.id))
      .map((asset) => this.withRelations(asset))
  }

  async listAssetSummaries(input: ListStoryAssetSummariesInput): Promise<StoryAssetSummary[]> {
    return [...this.#assets.values()]
      .filter((asset) =>
        asset.accountId === input.accountId &&
        this.sameScope(asset.scope, input.scope) &&
        !this.#deletedAssetIds.has(asset.id))
      .sort((left, right) => left.assetType.localeCompare(right.assetType) || left.name.localeCompare(right.name) || left.id.localeCompare(right.id))
      .map((asset) => {
        const hydrated = this.withRelations(asset)
        return {
          aliases: hydrated.aliases,
          assetType: hydrated.assetType,
          ...(hydrated.description ? { description: hydrated.description } : {}),
          id: hydrated.id,
          imageRefKeys: hydrated.images.map((image) => image.refKey),
          name: hydrated.name,
          refKey: hydrated.refKey,
          variantRefKeys: hydrated.variants.map((variant) => variant.refKey),
          variantStateKeys: hydrated.variants.map((variant) => variant.stateKey),
          variantSummaries: hydrated.variants.map((variant) => ({
            ...(variant.productionContext ? { productionContext: clone(variant.productionContext) } : {}),
            ...(variant.description ? { description: variant.description } : {}),
            hasImage: hydrated.images.some((image) => image.variantId === variant.id),
            id: variant.id,
            isDefault: variant.isDefault,
            ...(variant.originEpisodeId ? { originEpisodeId: variant.originEpisodeId } : {}),
            refKey: variant.refKey,
            stateKey: variant.stateKey,
            title: variant.title,
          })),
          voiceRefKeys: hydrated.voices.map((voice) => voice.refKey),
        }
      })
  }

  async listAssetIdentities(input: ListStoryAssetSummariesInput) {
    return [...this.#assets.values()]
      .filter((asset) =>
        asset.accountId === input.accountId &&
        this.sameScope(asset.scope, input.scope) &&
        !this.#deletedAssetIds.has(asset.id))
      .map(({ aliases, id, name, refKey }) => ({ aliases: clone(aliases), id, name, refKey }))
  }

  /** Deleted assets keep their ordinal reserved, as in the real repository. */
  async nextNumericRefOrdinal(input: { accountId: string; prefix: string; scope: AssetScope }): Promise<number> {
    const prefix = `${input.prefix}_`
    return Math.max(0, ...[...this.#assets.values()]
      .filter((asset) =>
        asset.accountId === input.accountId &&
        this.sameScope(asset.scope, input.scope) &&
        asset.refKey.startsWith(prefix))
      .map((asset) => Number(/^\d+$/u.test(asset.refKey.slice(prefix.length)) ? asset.refKey.slice(prefix.length) : 0))) + 1
  }

  async listAssets(input: ListStoryAssetsInput): Promise<StoryAsset[]> {
    const matching = [...this.#assets.values()]
      .filter((asset) =>
        asset.accountId === input.accountId &&
        this.sameScope(asset.scope, input.scope) &&
        !this.#deletedAssetIds.has(asset.id) &&
        (!input.type || asset.assetType === input.type)
      )
    const ordered = input.limit === undefined
      ? matching.sort((left, right) => left.assetType.localeCompare(right.assetType) || left.name.localeCompare(right.name))
      : matching.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id))
    return (input.limit === undefined ? ordered : ordered.slice(0, input.limit))
      .map((asset) => this.withRelations(asset))
  }

  async mergeAssetInto(input: MergeStoryAssetsRecordInput) {
    const source = this.#assets.get(input.sourceAssetId)
    const target = this.#assets.get(input.targetAssetId)
    if (
      !source || !target || source.accountId !== input.accountId || target.accountId !== input.accountId ||
      this.#deletedAssetIds.has(source.id) || this.#deletedAssetIds.has(target.id)
    ) {
      return undefined
    }
    const targetVariants = [...this.#variants.values()].filter((variant) =>
      variant.storyAssetId === target.id && !this.#deletedVariantIds.has(variant.id))
    const targetByState = new Map(targetVariants.map((variant) => [variant.stateKey, variant]))
    const refRewrites = [{ fromRefKey: source.refKey, toRefKey: target.refKey }]
    const variantIdMap = new Map<string, string>()
    const inheritsOverrideByVariantId = new Map<string, string>()
    const sourceImagesByVariant = new Set([...this.#images.values()]
      .filter((image) => image.storyAssetId === source.id && !this.#deletedImageIds.has(image.id))
      .map((image) => image.variantId))
    for (const variant of [...this.#variants.values()].filter((item) =>
      item.storyAssetId === source.id && !this.#deletedVariantIds.has(item.id))) {
      const existing = targetByState.get(variant.stateKey)
      // Same rule as the real repository: a duplicate identity's own
      // default look becomes a state of its own rather than merging
      // into the target's default, so two costumes never share a state.
      const keepAsOwnState = Boolean(existing) && ((variant.isDefault && sourceImagesByVariant.has(variant.id)) ||
        Boolean(variant.productionContext && JSON.stringify(variant.productionContext) !== JSON.stringify(existing?.productionContext)))
      if (existing && !keepAsOwnState) {
        variantIdMap.set(variant.id, existing.id)
        refRewrites.push({ fromRefKey: variant.refKey, toRefKey: existing.refKey })
        this.#deletedVariantIds.add(variant.id)
        continue
      }
      let stateKey = variant.stateKey
      if (existing) {
        const preferredStateKey = `merged-${source.refKey.slice(source.refKey.indexOf('_') + 1)}`
        stateKey = preferredStateKey
        for (let suffix = 2; targetByState.has(stateKey); suffix += 1) {
          stateKey = `${preferredStateKey}-${suffix}`
        }
        inheritsOverrideByVariantId.set(variant.id, existing.id)
      }
      const refKey = `var_${target.refKey.slice(target.refKey.indexOf('_') + 1)}-${stateKey}`
      variantIdMap.set(variant.id, variant.id)
      refRewrites.push({ fromRefKey: variant.refKey, toRefKey: refKey })
      const migrated = {
        ...variant,
        isDefault: false,
        refKey,
        stateKey,
        storyAssetId: target.id,
        title: existing ? source.name : variant.title,
        updatedAt: input.timestamp,
      }
      this.#variants.set(variant.id, migrated)
      targetByState.set(stateKey, migrated)
    }
    for (const image of [...this.#images.values()].filter((item) =>
      item.storyAssetId === source.id && !this.#deletedImageIds.has(item.id))) {
      const variantId = variantIdMap.get(image.variantId)
      if (!variantId) continue
      const hasPrimary = [...this.#images.values()].some((item) =>
        item.storyAssetId === target.id && item.variantId === variantId && item.isPrimary && !this.#deletedImageIds.has(item.id))
      this.#images.set(image.id, {
        ...image,
        isPrimary: image.isPrimary && !hasPrimary,
        storyAssetId: target.id,
        updatedAt: input.timestamp,
        variantId,
      })
    }
    for (const voice of [...this.#voices.values()].filter((item) =>
      item.storyAssetId === source.id && !this.#deletedVoiceIds.has(item.id))) {
      const hasPrimary = [...this.#voices.values()].some((item) =>
        item.storyAssetId === target.id && item.isPrimary && !this.#deletedVoiceIds.has(item.id))
      this.#voices.set(voice.id, {
        ...voice,
        isPrimary: voice.isPrimary && !hasPrimary,
        storyAssetId: target.id,
        updatedAt: input.timestamp,
      })
    }
    for (const variant of this.#variants.values()) {
      if (variant.storyAssetId !== target.id) {
        continue
      }
      const override = inheritsOverrideByVariantId.get(variant.id)
      const replacement = override
        ?? (variant.inheritsFromVariantId ? variantIdMap.get(variant.inheritsFromVariantId) : undefined)
      if (replacement) {
        this.#variants.set(variant.id, { ...variant, inheritsFromVariantId: replacement, updatedAt: input.timestamp })
      }
    }
    this.#deletedAssetIds.add(source.id)
    this.#assets.set(source.id, { ...source, updatedAt: input.timestamp })
    this.#assets.set(target.id, { ...target, aliases: clone(input.aliases), updatedAt: input.timestamp })
    return { refRewrites, target: this.withRelations(this.#assets.get(target.id)!) }
  }

  async moveAssetScope(input: MoveStoryAssetScopeInput): Promise<StoryAsset | undefined> {
    const asset = this.#assets.get(input.assetId)
    if (!asset || asset.accountId !== input.accountId || this.#deletedAssetIds.has(asset.id)) {
      return undefined
    }
    if ([...this.#assets.values()].some((item) =>
      item.id !== asset.id &&
      this.sameScope(item.scope, input.scope) &&
      item.refKey === input.refKey &&
      !this.#deletedAssetIds.has(item.id)
    )) {
      throw new Error('story_assets_scope_ref_key_uidx')
    }
    const updated: StoryAsset = {
      ...asset,
      refKey: input.refKey,
      scope: clone(input.scope),
      updatedAt: input.timestamp,
    }
    this.#assets.set(updated.id, updated)
    const assetSlug = input.refKey.slice(input.refKey.indexOf('_') + 1)
    for (const [id, variant] of this.#variants) {
      if (variant.storyAssetId === asset.id && !this.#deletedVariantIds.has(id)) {
        this.#variants.set(id, {
          ...variant,
          refKey: `var_${assetSlug}-${variant.stateKey}`,
          updatedAt: input.timestamp,
        })
      }
    }
    return this.withRelations(updated)
  }

  async setPrimaryImage(input: SetPrimaryStoryAssetImageInput): Promise<StoryAssetImage | undefined> {
    if (input.guarded?.create) await this.createImage(input.guarded.create)
    const image = this.#images.get(input.imageId)
    if (
      !image ||
      image.storyAssetId !== input.storyAssetId ||
      this.#deletedImageIds.has(image.id) ||
      this.#assets.get(input.storyAssetId)?.accountId !== input.accountId
    ) {
      return undefined
    }
    for (const item of this.#images.values()) {
      if (item.storyAssetId === input.storyAssetId && !this.#deletedImageIds.has(item.id)) {
        if (item.variantId !== input.variantId) {
          continue
        }
        this.#images.set(item.id, {
          ...item,
          isPrimary: false,
          updatedAt: input.timestamp,
        })
      }
    }
    const updated: StoryAssetImage = {
      ...image,
      isPrimary: true,
      updatedAt: input.timestamp,
    }
    this.#images.set(updated.id, updated)
    return clone(updated)
  }

  async setPrimaryVoice(input: SetPrimaryStoryAssetVoiceInput): Promise<StoryAssetVoice | undefined> {
    const voice = this.#voices.get(input.voiceId)
    if (
      !voice ||
      voice.storyAssetId !== input.storyAssetId ||
      this.#deletedVoiceIds.has(voice.id) ||
      this.#assets.get(input.storyAssetId)?.accountId !== input.accountId
    ) {
      return undefined
    }
    for (const item of this.#voices.values()) {
      if (item.storyAssetId === input.storyAssetId && !this.#deletedVoiceIds.has(item.id)) {
        this.#voices.set(item.id, {
          ...item,
          isPrimary: false,
          updatedAt: input.timestamp,
        })
      }
    }
    const updated: StoryAssetVoice = {
      ...voice,
      isPrimary: true,
      updatedAt: input.timestamp,
    }
    this.#voices.set(updated.id, updated)
    return clone(updated)
  }

  async softDeleteAsset(input: { accountId: string; assetId: string; timestamp: string }): Promise<boolean> {
    const asset = this.#assets.get(input.assetId)
    if (!asset || asset.accountId !== input.accountId || this.#deletedAssetIds.has(asset.id)) {
      return false
    }
    this.#deletedAssetIds.add(asset.id)
    this.#assets.set(asset.id, { ...asset, updatedAt: input.timestamp })
    for (const variant of this.#variants.values()) {
      if (variant.storyAssetId === asset.id && !this.#deletedVariantIds.has(variant.id)) {
        this.#deletedVariantIds.add(variant.id)
        this.#variants.set(variant.id, { ...variant, updatedAt: input.timestamp })
      }
    }
    return true
  }

  async softDeleteImage(input: { accountId: string; imageId: string; storyAssetId: string; timestamp: string }): Promise<boolean> {
    const image = this.#images.get(input.imageId)
    const asset = this.#assets.get(input.storyAssetId)
    if (
      !image ||
      !asset ||
      asset.accountId !== input.accountId ||
      image.storyAssetId !== input.storyAssetId ||
      this.#deletedImageIds.has(image.id)
    ) {
      return false
    }
    this.#deletedImageIds.add(image.id)
    if (image.isPrimary) {
      const next = [...this.#images.values()].find(i => i.variantId === image.variantId && !this.#deletedImageIds.has(i.id))
      if (next) await this.setPrimaryImage({ ...input, imageId: next.id, variantId: next.variantId })
    }
    this.#images.set(image.id, {
      ...image,
      updatedAt: input.timestamp,
    })
    return true
  }

  async softDeleteVoice(input: { accountId: string; storyAssetId: string; timestamp: string; voiceId: string }): Promise<boolean> {
    const voice = this.#voices.get(input.voiceId)
    const asset = this.#assets.get(input.storyAssetId)
    if (
      !voice ||
      !asset ||
      asset.accountId !== input.accountId ||
      voice.storyAssetId !== input.storyAssetId ||
      this.#deletedVoiceIds.has(voice.id)
    ) {
      return false
    }
    this.#deletedVoiceIds.add(voice.id)
    this.#voices.set(voice.id, {
      ...voice,
      updatedAt: input.timestamp,
    })
    return true
  }

  async softDeleteVariant(input: { accountId: string; storyAssetId: string; timestamp: string; variantId: string }): Promise<boolean> {
    const variant = this.#variants.get(input.variantId)
    if (
      !variant ||
      variant.accountId !== input.accountId ||
      variant.storyAssetId !== input.storyAssetId ||
      this.#deletedVariantIds.has(variant.id)
    ) {
      return false
    }
    this.#deletedVariantIds.add(variant.id)
    this.#variants.set(variant.id, { ...variant, updatedAt: input.timestamp })
    for (const image of this.#images.values()) {
      if (image.variantId === variant.id && !this.#deletedImageIds.has(image.id)) {
        this.#deletedImageIds.add(image.id)
        this.#images.set(image.id, { ...image, updatedAt: input.timestamp })
      }
    }
    for (const child of this.#variants.values()) {
      if (child.inheritsFromVariantId === variant.id && !this.#deletedVariantIds.has(child.id)) {
        const updated = { ...child, updatedAt: input.timestamp }
        if (variant.inheritsFromVariantId) {
          updated.inheritsFromVariantId = variant.inheritsFromVariantId
        } else {
          delete updated.inheritsFromVariantId
        }
        this.#variants.set(child.id, updated)
      }
    }
    return true
  }

  async updateAsset(input: UpdateStoryAssetRecordInput): Promise<StoryAsset | undefined> {
    const asset = this.#assets.get(input.assetId)
    if (!asset || asset.accountId !== input.accountId || this.#deletedAssetIds.has(asset.id)) {
      return undefined
    }
    const updated: StoryAsset = {
      ...asset,
      ...(input.aliases !== undefined ? { aliases: clone(input.aliases) } : {}),
      ...(input.attributes ? { attributes: input.attributes } : {}),
      ...(input.description !== undefined ? { ...(input.description === null ? {} : { description: input.description }) } : {}),
      ...(input.name ? { name: input.name } : {}),
      ...(input.productionRecipe ? { productionRecipe: input.productionRecipe } : {}),
      updatedAt: input.timestamp,
    }
    if (input.description === null) {
      delete updated.description
    }
    if (input.productionRecipe === null) {
      delete updated.productionRecipe
    }
    this.#assets.set(updated.id, updated)
    return this.withRelations(updated)
  }

  async updateImage(input: UpdateStoryAssetImageRecordInput): Promise<StoryAssetImage | undefined> {
    const image = this.#images.get(input.imageId)
    const asset = this.#assets.get(input.storyAssetId)
    const targetVariantId = input.variantId ?? image?.variantId
    const targetVariant = targetVariantId ? this.#variants.get(targetVariantId) : undefined
    if (
      !image ||
      !asset ||
      asset.accountId !== input.accountId ||
      image.storyAssetId !== input.storyAssetId ||
      !targetVariant ||
      targetVariant.storyAssetId !== input.storyAssetId ||
      this.#deletedImageIds.has(image.id) ||
      this.#deletedVariantIds.has(targetVariant.id)
    ) {
      return undefined
    }
    const other = [...this.#images.values()].find(item =>
      item.id !== image.id && item.variantId === targetVariantId && item.isPrimary && !this.#deletedImageIds.has(item.id))
    if (input.isPrimary && other) this.#images.set(other.id, { ...other, isPrimary: false })
    if (targetVariantId !== image.variantId && image.isPrimary) {
      const replacement = [...this.#images.values()].find(i => i.id !== image.id && i.variantId === image.variantId && !this.#deletedImageIds.has(i.id))
      if (replacement) this.#images.set(replacement.id, { ...replacement, isPrimary: true })
    }
    const updated: StoryAssetImage = {
      ...image,
      isPrimary: input.isPrimary ?? (image.isPrimary && !other),
      ...(input.profile !== undefined && input.profile !== null ? { profile: clone(input.profile) } : {}),
      ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      ...(input.variantId ? { variantId: input.variantId } : {}),
      updatedAt: input.timestamp,
    }
    if (input.profile === null) {
      delete updated.profile
    }
    this.#images.set(updated.id, updated)
    return clone(updated)
  }

  async updateVoice(input: UpdateStoryAssetVoiceRecordInput): Promise<StoryAssetVoice | undefined> {
    const voice = this.#voices.get(input.voiceId)
    const asset = this.#assets.get(input.storyAssetId)
    if (
      !voice ||
      !asset ||
      asset.accountId !== input.accountId ||
      voice.storyAssetId !== input.storyAssetId ||
      this.#deletedVoiceIds.has(voice.id)
    ) {
      return undefined
    }
    if (input.isPrimary === true && [...this.#voices.values()].some((item) =>
      item.id !== voice.id &&
      item.storyAssetId === voice.storyAssetId &&
      item.isPrimary &&
      !this.#deletedVoiceIds.has(item.id)
    )) {
      throw new Error('story_asset_voices_primary_uidx')
    }
    const updated: StoryAssetVoice = {
      ...voice,
      ...(input.isPrimary !== undefined ? { isPrimary: input.isPrimary } : {}),
      ...(input.note !== undefined && input.note !== null ? { note: input.note } : {}),
      updatedAt: input.timestamp,
    }
    if (input.note === null) {
      delete updated.note
    }
    this.#voices.set(updated.id, updated)
    return clone(updated)
  }

  async updateVariant(input: UpdateStoryAssetVariantRecordInput): Promise<StoryAssetVariant | undefined> {
    const variant = this.#variants.get(input.variantId)
    if (
      !variant ||
      variant.accountId !== input.accountId ||
      variant.storyAssetId !== input.storyAssetId ||
      this.#deletedVariantIds.has(variant.id)
    ) {
      return undefined
    }
    if (input.isDefault === true) {
      for (const item of this.#variants.values()) {
        if (item.storyAssetId === input.storyAssetId && !this.#deletedVariantIds.has(item.id)) {
          this.#variants.set(item.id, { ...item, isDefault: false, updatedAt: input.timestamp })
        }
      }
    }
    const updated: StoryAssetVariant = {
      ...variant,
      ...(input.productionContext ? { productionContext: clone(input.productionContext) } : {}),
      ...(input.description !== undefined && input.description !== null ? { description: input.description } : {}),
      ...(input.inheritsFromVariantId !== undefined && input.inheritsFromVariantId !== null
        ? { inheritsFromVariantId: input.inheritsFromVariantId }
        : {}),
      ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
      ...(input.productionRecipe ? { productionRecipe: input.productionRecipe } : {}),
      ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
      updatedAt: input.timestamp,
    }
    if (input.description === null) delete updated.description
    if (input.inheritsFromVariantId === null) delete updated.inheritsFromVariantId
    if (input.productionRecipe === null) delete updated.productionRecipe
    if (input.productionContext === null) delete updated.productionContext
    this.#variants.set(updated.id, updated)
    return clone(updated)
  }

  private sameScope(left: AssetScope, right: AssetScope): boolean {
    return left.type === right.type && left.id === right.id
  }

  private withRelations(asset: StoryAsset): StoryAsset {
    return clone({
      ...asset,
      images: [...this.#images.values()]
        .filter((image) => image.storyAssetId === asset.id && !this.#deletedImageIds.has(image.id))
        .sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id)),
      variants: [...this.#variants.values()]
        .filter((variant) => variant.storyAssetId === asset.id && !this.#deletedVariantIds.has(variant.id))
        .sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id)),
      voices: [...this.#voices.values()]
        .filter((voice) => voice.storyAssetId === asset.id && !this.#deletedVoiceIds.has(voice.id))
        .sort((left, right) => left.id.localeCompare(right.id)),
    })
  }
}
