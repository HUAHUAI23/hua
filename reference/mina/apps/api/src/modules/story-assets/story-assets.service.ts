import { assetAnchorRenderKey, assetReferenceRequirements, assetReferenceRevision, assetReferencePopulation, StoryAssetProductionContextSchema } from '@mina/contracts/modules/story-assets'
import type {
  AssetCurationOperation,
  AssetOperationSummary,
  AssetScope,
  StoryAssetProductionRecipe,
  StoryAssetProductionContext,
  StoryAssetRefRewrite,
  MovedStoryAsset,
  BindStoryAssetImageRequest,
  BindStoryAssetVoiceRequest,
  CreateStoryAssetVariantRequest,
  CreateStoryAssetRequest,
  ListStoryAssetsQuery,
  StoryAsset,
  StoryAssetType,
  UpdateStoryAssetImageRequest,
  UpdateStoryAssetRequest,
  UpdateStoryAssetVariantRequest,
} from '@mina/contracts/modules/story-assets'
import type { MediaObjectKind } from '@mina/contracts/modules/media/media-object'

import { HttpError } from '../../lib/http/http-error'
import type { MediaObjectService } from '../media/media-object.service'
import type { ProjectRepository } from '../projects/projects.repository'
import type { WorkflowDefinitionRepository } from '../workflows/repositories/workflow-definition.repository'
import {
  NoopStoryAssetWorkflowEventPublisher,
  type StoryAssetWorkflowEventPublisher,
} from './story-asset-workflow-event-publisher'
import type { StoryAssetIdentityRecord, StoryAssetsRepository } from './story-assets.repository'
import { variantRefKey } from './variant-ref'

const MAX_UNIQUE_REF_ATTEMPTS = 5
const MAX_ASSET_ALIASES = 80

const nowIso = (): string => new Date().toISOString()

export const mergeProductionContext = (current: StoryAssetProductionContext | undefined, patch: StoryAssetProductionContext): StoryAssetProductionContext => StoryAssetProductionContextSchema.parse({
  ...current, ...patch,
  ...(patch.renderRecipes ? { renderRecipes: { ...current?.renderRecipes, ...patch.renderRecipes } } : {}),
  ...(patch.references?.length ? { references: [...new Map([...(current?.references ?? []), ...patch.references]
    .map(reference => [reference.renderKey, reference])).values()] } : {}),
  ...(patch.evidence?.length ? { evidence: [...new Map([...(current?.evidence ?? []), ...patch.evidence]
    .map(evidence => [JSON.stringify(evidence), evidence])).values()].slice(-80) } : {}),
})
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
const currentSortOrder = (): number => Math.floor(Date.now() / 1000)

const assetTypePrefix: Record<StoryAssetType, 'char' | 'prop' | 'scene'> = {
  character: 'char',
  prop: 'prop',
  scene: 'scene',
}

const slugifyRefSegment = (value: string): string =>
  value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')

const normalizeIdentity = (value: string): string => value.normalize('NFKC').trim().toLocaleLowerCase()

const uniqueAliases = (name: string, aliases: string[]): string[] => {
  const canonicalName = normalizeIdentity(name)
  const seen = new Set<string>()
  return aliases.flatMap((alias) => {
    const normalized = normalizeIdentity(alias)
    if (!normalized || normalized === canonicalName || seen.has(normalized)) return []
    seen.add(normalized)
    return [alias.normalize('NFKC').trim()]
  })
}

const uniqueMediaRefKey = (prefix: 'img' | 'voice'): string =>
  `${prefix}_${crypto.randomUUID().slice(0, 8)}`

const databaseErrorCode = (error: unknown): string | undefined => {
  if (!error || typeof error !== 'object') {
    return undefined
  }
  if ('code' in error && typeof error.code === 'string') {
    return error.code
  }
  if ('cause' in error) {
    return databaseErrorCode(error.cause)
  }
  return undefined
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const knownUniqueConstraints = [
  'story_assets_scope_ref_key_uidx',
  'story_asset_variants_asset_state_uidx',
  'story_asset_variants_asset_default_uidx',
] as const

type StoryAssetUniqueConstraint = typeof knownUniqueConstraints[number]

const databaseConstraintName = (error: unknown): string | undefined => {
  if (!error || typeof error !== 'object') {
    return undefined
  }
  const record = error as Record<string, unknown>
  for (const key of ['constraint', 'constraint_name'] as const) {
    if (typeof record[key] === 'string') {
      return record[key]
    }
  }
  const constraint = knownUniqueConstraints.find((item) => errorText(error).includes(item))
  if (constraint) return constraint
  const namedIndex = errorText(error).match(/\b([a-z][a-z0-9_]+_(?:uidx|pkey))\b/i)?.[1]
  if (namedIndex) return namedIndex
  return 'cause' in record ? databaseConstraintName(record.cause) : undefined
}

const isUniqueConstraintError = (error: unknown): boolean =>
  databaseErrorCode(error) === '23505' || errorText(error).includes('_uidx')

const isConstraintError = (error: unknown, constraintName: string): boolean =>
  isUniqueConstraintError(error) && databaseConstraintName(error) === constraintName


export class StoryAssetsService {
  constructor(
    private readonly storyAssets: StoryAssetsRepository,
    private readonly mediaObjectService: MediaObjectService,
    private readonly projects: ProjectRepository,
    private readonly workflowDefinitions: WorkflowDefinitionRepository,
    private readonly eventPublisher: StoryAssetWorkflowEventPublisher = new NoopStoryAssetWorkflowEventPublisher(),
  ) {}

  async bindImage(accountId: string, assetId: string, input: BindStoryAssetImageRequest): Promise<StoryAsset> {
    const asset = await this.requireAsset(accountId, assetId)
    const variant = asset.variants.find((item) => item.id === input.variantId)
    if (!variant) {
      throw this.variantNotFound()
    }
    // Explicit asset-management actions retain media without creating duplicates.
    const existing = asset.images.find(image => image.mediaObjectId === input.mediaObjectId)
    if (existing && existing.variantId !== variant.id) return asset
    await this.requireMediaKind(accountId, input.mediaObjectId, 'image')
    const timestamp = nowIso()
    const image = existing ?? await this.createImageIdempotently(accountId, asset.id, input, timestamp)
    if (existing) await this.storyAssets.updateImage({ accountId, storyAssetId: asset.id, imageId: existing.id, timestamp })
    if (input.isPrimary === true || !asset.images.some((item) => item.variantId === variant.id)) {
      await this.storyAssets.setPrimaryImage({
        accountId,
        imageId: image.id,
        storyAssetId: asset.id,
        timestamp: nowIso(),
        variantId: variant.id,
      })
    }
    const updated = await this.requireAsset(accountId, asset.id)
    await this.publishChanged({
      accountId,
      assetId: asset.id,
      mediaObjectId: input.mediaObjectId,
      scope: updated.scope,
    })
    return updated
  }

  async bindVoice(accountId: string, assetId: string, input: BindStoryAssetVoiceRequest): Promise<StoryAsset> {
    const asset = await this.requireAsset(accountId, assetId)
    this.assertVoiceAssetType(asset)
    // Match image binding semantics: output auto-binding and chat curation
    // may retry, so the same media object should not create duplicate voices.
    if (asset.voices.some((voice) => voice.mediaObjectId === input.mediaObjectId)) {
      return asset
    }
    await this.requireMediaKind(accountId, input.mediaObjectId, 'audio')
    const timestamp = nowIso()
    const voice = await this.createVoiceIdempotently(accountId, asset.id, input, timestamp)
    if (input.isPrimary === true || asset.voices.length === 0) {
      await this.storyAssets.setPrimaryVoice({
        accountId,
        storyAssetId: asset.id,
        timestamp: nowIso(),
        voiceId: voice.id,
      })
    }
    const updated = await this.requireAsset(accountId, asset.id)
    await this.publishChanged({
      accountId,
      assetId: asset.id,
      mediaObjectId: input.mediaObjectId,
      scope: updated.scope,
    })
    return updated
  }

  async createAsset(
    accountId: string,
    userId: string,
    scope: AssetScope,
    input: CreateStoryAssetRequest,
  ): Promise<StoryAsset> {
    await this.requireScope(accountId, scope)
    const aliases = uniqueAliases(input.name, input.aliases)
    this.assertAliasCapacity(aliases)
    await this.assertIdentityAvailable(accountId, scope, [input.name, ...aliases])
    return this.persistNewAsset(accountId, userId, scope, input, aliases)
  }

  private async persistNewAsset(
    accountId: string,
    userId: string,
    scope: AssetScope,
    input: CreateStoryAssetRequest,
    aliases: string[],
  ): Promise<StoryAsset> {
    const created = await this.withUniqueRefRetry(async () => {
      const timestamp = nowIso()
      const assetId = createId('story_asset')
      const refKey = await this.uniqueAssetRefKey(accountId, scope, input.assetType, input.name)
      const defaultVariantRef = variantRefKey(refKey, 'base', await this.scopeVariantRefKeys(accountId, scope))
      return this.storyAssets.createAsset({
        accountId,
        aliases,
        assetType: input.assetType,
        attributes: input.attributes,
        createdByUserId: userId,
        ...(input.description ? { description: input.description } : {}),
        defaultVariant: {
          ...(input.baseProductionContext ? { productionContext: input.baseProductionContext } : {}),
          id: createId('story_asset_variant'),
          refKey: defaultVariantRef,
          stateKey: 'base',
          title: '默认造型',
        },
        id: assetId,
        name: input.name,
        refKey,
        scope,
        timestamp,
      })
    })
    await this.publishChanged({ accountId, assetId: created.id, scope: created.scope })
    return created
  }

  async createVariant(
    accountId: string,
    assetId: string,
    input: CreateStoryAssetVariantRequest,
    metadata?: { originEpisodeId?: string },
  ): Promise<StoryAsset> {
    const asset = await this.requireAsset(accountId, assetId)
    if (asset.variants.some((variant) => variant.stateKey === input.stateKey)) {
      throw new HttpError(409, 'STORY_ASSET_VARIANT_STATE_CONFLICT', {
        fallbackMessage: 'This asset already has a variant with the same state key.',
      })
    }
    if (input.inheritsFromVariantId && !asset.variants.some((variant) => variant.id === input.inheritsFromVariantId)) {
      throw this.variantNotFound()
    }
    const refKey = variantRefKey(asset.refKey, input.stateKey, await this.scopeVariantRefKeys(accountId, asset.scope))
    await this.withUniqueRefRetry(() => this.storyAssets.createVariant({
      accountId,
      ...(input.productionContext ? { productionContext: input.productionContext } : {}),
      ...(input.description ? { description: input.description } : {}),
      id: createId('story_asset_variant'),
      ...(input.inheritsFromVariantId ? { inheritsFromVariantId: input.inheritsFromVariantId } : {}),
      isDefault: false,
      ...(metadata?.originEpisodeId ? { originEpisodeId: metadata.originEpisodeId } : {}),
      refKey,
      sortOrder: Math.max(-1, ...asset.variants.map((variant) => variant.sortOrder)) + 1,
      stateKey: input.stateKey,
      storyAssetId: asset.id,
      timestamp: nowIso(),
      title: input.title,
    }))
    const updated = await this.requireAsset(accountId, asset.id)
    await this.publishChanged({ accountId, assetId: asset.id, scope: updated.scope })
    return updated
  }

  async updateVariant(
    accountId: string,
    variantId: string,
    input: UpdateStoryAssetVariantRequest,
  ): Promise<StoryAsset> {
    const asset = await this.requireAssetForVariant(accountId, variantId)
    const variant = asset.variants.find((item) => item.id === variantId)!
    if (variant.isDefault && input.isDefault === false) {
      throw new HttpError(422, 'STORY_ASSET_DEFAULT_VARIANT_REQUIRED', {
        fallbackMessage: 'Set another variant as default instead of clearing the current default.',
      })
    }
    if (
      input.inheritsFromVariantId &&
      (input.inheritsFromVariantId === variant.id ||
        !asset.variants.some((item) => item.id === input.inheritsFromVariantId))
    ) {
      throw this.variantNotFound()
    }
    const updatedVariant = await this.storyAssets.updateVariant({
      accountId,
      ...(input.productionContext !== undefined ? { productionContext: input.productionContext === null ? null
        : mergeProductionContext(variant.productionContext, input.productionContext) }
        // A look the author has now written is no longer one the extraction assumed.
        : input.description !== undefined && input.description !== variant.description && variant.productionContext?.assumed
          ? { productionContext: mergeProductionContext(variant.productionContext, { assumed: '' }) } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.inheritsFromVariantId !== undefined
        ? { inheritsFromVariantId: input.inheritsFromVariantId }
        : {}),
      ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
      ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      storyAssetId: asset.id,
      timestamp: nowIso(),
      ...(input.title !== undefined ? { title: input.title } : {}),
      variantId,
    })
    if (!updatedVariant) {
      throw this.variantNotFound()
    }
    const updated = await this.requireAsset(accountId, asset.id)
    await this.publishChanged({ accountId, assetId: asset.id, scope: updated.scope })
    return updated
  }

  async deleteVariant(accountId: string, variantId: string): Promise<void> {
    const asset = await this.requireAssetForVariant(accountId, variantId)
    const variant = asset.variants.find((item) => item.id === variantId)!
    if (variant.isDefault) {
      throw new HttpError(422, 'STORY_ASSET_DEFAULT_VARIANT_REQUIRED', {
        fallbackMessage: 'The default variant cannot be deleted.',
      })
    }
    const deleted = await this.storyAssets.softDeleteVariant({
      accountId,
      storyAssetId: asset.id,
      timestamp: nowIso(),
      variantId,
    })
    if (!deleted) {
      throw this.variantNotFound()
    }
    await this.publishChanged({ accountId, assetId: asset.id, scope: asset.scope })
  }

  async deleteAsset(accountId: string, assetId: string): Promise<void> {
    const asset = await this.requireAsset(accountId, assetId)
    const deleted = await this.storyAssets.softDeleteAsset({
      accountId,
      assetId,
      timestamp: nowIso(),
    })
    if (!deleted) {
      throw this.assetNotFound()
    }
    await this.publishChanged({ accountId, assetId, scope: asset.scope })
  }

  async deleteImage(accountId: string, assetId: string, imageId: string): Promise<void> {
    const asset = await this.requireAsset(accountId, assetId)
    const image = asset.images.find((item) => item.id === imageId)
    if (!image) {
      throw this.imageNotFound()
    }
    const deleted = await this.storyAssets.softDeleteImage({
      accountId,
      imageId,
      storyAssetId: asset.id,
      timestamp: nowIso(),
    })
    if (!deleted) {
      throw this.imageNotFound()
    }
    if (image.isPrimary) {
      const replacement = asset.images.find((item) =>
        item.id !== imageId && item.variantId === image.variantId)
      if (replacement) {
        await this.storyAssets.setPrimaryImage({
          accountId,
          imageId: replacement.id,
          storyAssetId: asset.id,
          timestamp: nowIso(),
          variantId: image.variantId,
        })
      }
    }
    await this.publishChanged({
      accountId,
      assetId: asset.id,
      mediaObjectId: image.mediaObjectId,
      scope: asset.scope,
    })
  }

  async deleteVoice(accountId: string, assetId: string, voiceId: string): Promise<void> {
    const asset = await this.requireAsset(accountId, assetId)
    const voice = asset.voices.find((item) => item.id === voiceId)
    if (!voice) {
      throw this.voiceNotFound()
    }
    const deleted = await this.storyAssets.softDeleteVoice({
      accountId,
      storyAssetId: asset.id,
      timestamp: nowIso(),
      voiceId,
    })
    if (!deleted) {
      throw this.voiceNotFound()
    }
    if (voice.isPrimary) {
      const replacement = asset.voices.find((item) => item.id !== voiceId)
      if (replacement) {
        await this.storyAssets.setPrimaryVoice({
          accountId,
          storyAssetId: asset.id,
          timestamp: nowIso(),
          voiceId: replacement.id,
        })
      }
    }
    await this.publishChanged({
      accountId,
      assetId: asset.id,
      mediaObjectId: voice.mediaObjectId,
      scope: asset.scope,
    })
  }

  async getAsset(accountId: string, assetId: string): Promise<StoryAsset> {
    return this.requireAsset(accountId, assetId)
  }

  async listAssets(accountId: string, scope: AssetScope, query: ListStoryAssetsQuery) {
    await this.requireScope(accountId, scope)
    return {
      items: await this.storyAssets.listAssets({
        accountId,
        scope,
        ...(query.type ? { type: query.type } : {}),
      }),
    }
  }

  /**
   * The asset scope a canvas resolves to right now: its project when it
   * belongs to one, otherwise the workflow itself.
   */
  async resolveWorkflowScope(accountId: string, workflowId: string): Promise<AssetScope> {
    await this.requireScope(accountId, { id: workflowId, type: 'workflow' })
    const membership = await this.projects.findWorkflowMembership(accountId, workflowId)
    return membership
      ? { id: membership.projectId, type: 'project' }
      : { id: workflowId, type: 'workflow' }
  }

  /**
   * Explicitly move a standalone canvas's assets into a project scope
   * (used when a canvas joins a project and the user opts to bring its
   * assets along). Ref keys are re-derived on conflict; the rename list
   * is returned so callers can surface it.
   */
  async moveWorkflowAssetsToProject(
    accountId: string,
    workflowId: string,
    projectId: string,
  ): Promise<{ moved: MovedStoryAsset[] }> {
    const fromScope: AssetScope = { id: workflowId, type: 'workflow' }
    const toScope: AssetScope = { id: projectId, type: 'project' }
    await this.requireScope(accountId, fromScope)
    await this.requireScope(accountId, toScope)
    const assets = await this.storyAssets.listAssets({ accountId, scope: fromScope })
    const moved: MovedStoryAsset[] = []
    try {
      for (const asset of assets) {
        const updated = await this.withUniqueRefRetry(async () => {
          const conflict = await this.storyAssets.findAssetByRefKey({
            accountId,
            refKey: asset.refKey,
            scope: toScope,
          })
          const refKey = conflict
            ? await this.uniqueAssetRefKey(accountId, toScope, asset.assetType, asset.name)
            : asset.refKey
          return this.storyAssets.moveAssetScope({
            accountId,
            assetId: asset.id,
            refKey,
            scope: toScope,
            timestamp: nowIso(),
          })
        })
        if (updated) {
          const updatedVariantByState = new Map(updated.variants.map((variant) => [variant.stateKey, variant]))
          moved.push({
            assetId: asset.id,
            fromRefKey: asset.refKey,
            refRewrites: [
              { fromRefKey: asset.refKey, toRefKey: updated.refKey },
              ...asset.variants.flatMap((variant) => {
                const next = updatedVariantByState.get(variant.stateKey)
                return next && next.refKey !== variant.refKey
                  ? [{ fromRefKey: variant.refKey, toRefKey: next.refKey }]
                  : []
              }),
            ],
            toRefKey: updated.refKey,
          })
        }
      }
      if (moved.length > 0) {
        await this.publishChanged({ accountId, scope: fromScope })
        await this.publishChanged({ accountId, scope: toScope })
      }
    } catch (error) {
      await this.rollbackMovedAssets(accountId, fromScope, moved)
      throw error
    }
    return { moved }
  }

  async restoreWorkflowAssetsFromProject(input: {
    accountId: string
    moved: MovedStoryAsset[]
    projectId: string
    workflowId: string
  }): Promise<void> {
    const fromScope: AssetScope = { id: input.projectId, type: 'project' }
    const toScope: AssetScope = { id: input.workflowId, type: 'workflow' }
    for (let index = input.moved.length - 1; index >= 0; index -= 1) {
      const item = input.moved[index]
      if (!item) {
        continue
      }
      await this.storyAssets.moveAssetScope({
        accountId: input.accountId,
        assetId: item.assetId,
        refKey: item.fromRefKey,
        scope: toScope,
        timestamp: nowIso(),
      })
    }
    if (input.moved.length > 0) {
      await this.publishChanged({ accountId: input.accountId, scope: fromScope })
      await this.publishChanged({ accountId: input.accountId, scope: toScope })
    }
  }

  /**
   * Snapshot the form that produces one state's imagery. A pure UI
   * seed for the workbench asset card; no task is created here.
   *
   * The recipe belongs to the state, not the asset: a character's
   * palace look and hospital look are different prompts over different
   * base images, and writing them to one asset-level slot means the
   * last state planned silently overwrites every other state's form.
   * A call without a variant still writes the asset-level seed, which
   * is what assets recorded before per-state recipes carry.
   */
  async updateProductionRecipe(
    accountId: string,
    assetId: string,
    recipe: StoryAssetProductionRecipe,
    variantId?: string,
    renderKey?: string,
  ): Promise<StoryAsset> {
    const asset = await this.requireAsset(accountId, assetId)
    if (renderKey && !variantId) throw this.variantNotFound()
    if (variantId) {
      const variant = asset.variants.find(item => item.id === variantId)
      if (renderKey && (!variant || !assetReferenceRequirements(asset, variant).some(ref => ref.renderKey === renderKey))) throw this.variantNotFound()
      if (!asset.variants.some((variant) => variant.id === variantId)) {
        throw this.variantNotFound()
      }
      const updatedVariant = await this.storyAssets.updateVariant({
        accountId,
        ...(!renderKey || renderKey === assetAnchorRenderKey(asset.assetType) ? { productionRecipe: recipe } : {}),
        ...(renderKey ? { productionContext: mergeProductionContext(variant?.productionContext, { renderRecipes: { [renderKey]: recipe } }) } : {}),
        storyAssetId: assetId,
        timestamp: nowIso(),
        variantId,
      })
      if (!updatedVariant) {
        throw this.variantNotFound()
      }
      return this.requireAsset(accountId, assetId)
    }
    const updated = await this.storyAssets.updateAsset({
      accountId,
      assetId,
      productionRecipe: recipe,
      timestamp: nowIso(),
    })
    if (!updated) {
      throw this.assetNotFound()
    }
    return updated
  }

  async updateAsset(accountId: string, assetId: string, input: UpdateStoryAssetRequest): Promise<StoryAsset> {
    const current = await this.requireAsset(accountId, assetId)
    const name = input.name ?? current.name
    const aliases = uniqueAliases(name, [
      ...(input.aliases ?? current.aliases),
      ...(input.name !== undefined && normalizeIdentity(input.name) !== normalizeIdentity(current.name)
        ? [current.name]
        : []),
    ])
    this.assertAliasCapacity(aliases)
    if (input.name !== undefined || input.aliases !== undefined) {
      await this.assertIdentityAvailable(accountId, current.scope, [name, ...aliases], new Set([assetId]))
    }
    const updated = await this.storyAssets.updateAsset({
      accountId,
      ...(input.aliases !== undefined || input.name !== undefined ? { aliases } : {}),
      ...(input.attributes !== undefined ? { attributes: input.attributes } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      assetId,
      ...(input.name !== undefined ? { name: input.name } : {}),
      timestamp: nowIso(),
    })
    if (!updated) {
      throw this.assetNotFound()
    }
    await this.publishChanged({ accountId, assetId: updated.id, scope: updated.scope })
    return updated
  }

  async linkIdentity(accountId: string, assetId: string, alias: string): Promise<StoryAsset> {
    const asset = await this.requireAsset(accountId, assetId)
    const aliases = uniqueAliases(asset.name, [...asset.aliases, alias])
    this.assertAliasCapacity(aliases)
    await this.assertIdentityAvailable(accountId, asset.scope, [alias], new Set([asset.id]))
    const updated = await this.storyAssets.updateAsset({
      accountId,
      aliases,
      assetId: asset.id,
      timestamp: nowIso(),
    })
    if (!updated) throw this.assetNotFound()
    await this.publishChanged({ accountId, assetId: updated.id, scope: updated.scope })
    return updated
  }

  async mergeAssets(
    accountId: string,
    targetAssetId: string,
    sourceAssetId: string,
  ): Promise<{ item: StoryAsset; refRewrites: StoryAssetRefRewrite[]; sourceAssetId: string }> {
    if (targetAssetId === sourceAssetId) {
      throw new HttpError(422, 'STORY_ASSET_MERGE_SAME_ASSET', {
        fallbackMessage: 'A story asset cannot be merged into itself.',
      })
    }
    const [target, source] = await Promise.all([
      this.requireAsset(accountId, targetAssetId),
      this.requireAsset(accountId, sourceAssetId),
    ])
    if (
      target.assetType !== source.assetType ||
      target.scope.type !== source.scope.type ||
      target.scope.id !== source.scope.id
    ) {
      throw new HttpError(422, 'STORY_ASSET_MERGE_SCOPE_MISMATCH', {
        fallbackMessage: 'Only assets of the same type and scope can be merged.',
      })
    }
    const aliases = uniqueAliases(target.name, [
      ...target.aliases,
      source.name,
      ...source.aliases,
    ])
    this.assertAliasCapacity(aliases)
    await this.assertIdentityAvailable(
      accountId,
      target.scope,
      [target.name, ...aliases],
      new Set([target.id, source.id]),
    )
    const merged = await this.storyAssets.mergeAssetInto({
      accountId,
      aliases,
      sourceAssetId: source.id,
      targetAssetId: target.id,
      timestamp: nowIso(),
    })
    if (!merged) throw this.assetNotFound()
    await this.publishChanged({ accountId, assetId: target.id, scope: target.scope })
    return { item: merged.target, refRewrites: merged.refRewrites, sourceAssetId: source.id }
  }

  /**
   * Applies an agent curation operation list. Operations are applied
   * sequentially; each failure is reported as a rejected summary
   * instead of aborting the batch. Upload ordinals resolve against the
   * provided chat-attachment media objects.
   */
  async applyCurationOperations(input: {
    accountId: string
    operations: AssetCurationOperation[]
    originEpisodeId?: string
    scope: AssetScope
    uploads: Array<{ kind: string; mediaObjectId: string }>
    userId?: string
  }): Promise<{
    applied: AssetOperationSummary[]
    refRewrites: StoryAssetRefRewrite[]
    rejected: AssetOperationSummary[]
  }> {
    const applied: AssetOperationSummary[] = []
    const refRewrites: StoryAssetRefRewrite[] = []
    const rejected: AssetOperationSummary[] = []
    const createdByName = new Map<string, StoryAsset>()
    let identityIndex: Map<string, StoryAssetIdentityRecord> | undefined

    if (input.operations.some((operation) => operation.op === 'create_asset')) {
      await this.requireScope(input.accountId, input.scope)
      const identities = await this.storyAssets.listAssetIdentities({
        accountId: input.accountId,
        scope: input.scope,
      })
      identityIndex = new Map(identities.flatMap((asset) =>
        [asset.name, ...asset.aliases].map((identity) => [normalizeIdentity(identity), asset] as const)))
    }

    const resolveAssetRef = async (assetRef: string): Promise<StoryAsset | undefined> => {
      const existing = await this.storyAssets.findAssetByRefKey({
        accountId: input.accountId,
        refKey: assetRef,
        scope: input.scope,
      })
      if (existing) {
        return existing
      }
      return createdByName.get(assetRef)
        ?? [...createdByName.values()].find((asset) => asset.refKey === assetRef)
    }
    const resolveUpload = (ordinal: number, expectedKind: 'image' | 'audio') => {
      const upload = input.uploads[ordinal - 1]
      if (!upload) {
        throw new Error(`upload_${ordinal} does not exist in this message.`)
      }
      if (expectedKind === 'audio' && !upload.kind.startsWith('audio')) {
        throw new Error(`upload_${ordinal} is not an audio file.`)
      }
      return upload
    }
    const resolveVariantRef = async (variantRef: string) => {
      const assets = await this.storyAssets.listAssets({ accountId: input.accountId, scope: input.scope })
      for (const asset of assets) {
        const variant = asset.variants.find((item) => item.refKey === variantRef)
        if (variant) {
          return { asset, variant }
        }
      }
      return undefined
    }

    for (const operation of input.operations) {
      try {
        if (operation.op === 'create_asset') {
          if (!input.userId) {
            throw new Error('A user id is required to create story assets.')
          }
          const aliases = uniqueAliases(operation.name, operation.aliases ?? [])
          this.assertAliasCapacity(aliases)
          const conflict = [operation.name, ...aliases]
            .map(normalizeIdentity)
            .map((identity) => identityIndex?.get(identity))
            .find((asset): asset is StoryAssetIdentityRecord => Boolean(asset))
          if (conflict) {
            throw new HttpError(409, 'STORY_ASSET_IDENTITY_CONFLICT', {
              fallbackMessage: `This name or alias already belongs to ${conflict.refKey}.`,
            })
          }
          const asset = await this.persistNewAsset(
            input.accountId,
            input.userId,
            input.scope,
            {
              aliases,
              assetType: operation.assetType,
              ...(operation.baseProductionContext ? { baseProductionContext: operation.baseProductionContext } : {}),
              attributes: operation.attributes ?? {},
              ...(operation.description ? { description: operation.description } : {}),
              name: operation.name,
            },
            aliases,
          )
          createdByName.set(operation.name, asset)
          for (const identity of [asset.name, ...asset.aliases]) {
            identityIndex?.set(normalizeIdentity(identity), {
              aliases: asset.aliases,
              id: asset.id,
              name: asset.name,
              refKey: asset.refKey,
            })
          }
          applied.push({ assetRef: asset.refKey, op: operation.op, status: 'applied' })
          continue
        }
        if (operation.op === 'link_identity') {
          const asset = await this.storyAssets.findAssetByRefKey({
            accountId: input.accountId,
            refKey: operation.existingRefKey,
            scope: input.scope,
          })
          if (!asset) throw this.assetNotFound()
          const updated = await this.linkIdentity(input.accountId, asset.id, operation.alias)
          applied.push({
            alias: operation.alias,
            assetRef: updated.refKey,
            op: operation.op,
            reason: operation.reason,
            status: 'applied',
            targetRefKey: updated.refKey,
          })
          continue
        }
        if (operation.op === 'merge_asset') {
          const [source, target] = await Promise.all([
            this.storyAssets.findAssetByRefKey({ accountId: input.accountId, refKey: operation.sourceRefKey, scope: input.scope }),
            this.storyAssets.findAssetByRefKey({ accountId: input.accountId, refKey: operation.targetRefKey, scope: input.scope }),
          ])
          if (!source || !target) throw this.assetNotFound()
          const merged = await this.mergeAssets(input.accountId, target.id, source.id)
          refRewrites.push(...merged.refRewrites)
          applied.push({
            assetRef: merged.item.refKey,
            op: operation.op,
            reason: operation.reason,
            sourceRefKey: operation.sourceRefKey,
            status: 'applied',
            targetRefKey: operation.targetRefKey,
          })
          continue
        }
        if (operation.op === 'delete_variant') {
          const binding = await resolveVariantRef(operation.variantRef)
          if (!binding) {
            rejected.push({ op: operation.op, reason: 'Variant reference not found in this asset scope.', status: 'rejected', variantRef: operation.variantRef })
            continue
          }
          await this.deleteVariant(input.accountId, binding.variant.id)
          applied.push({ assetRef: binding.asset.refKey, op: operation.op, reason: operation.reason, status: 'applied', variantRef: binding.variant.refKey })
          continue
        }
        if (operation.op === 'update_variant') {
          const binding = await resolveVariantRef(operation.variantRef)
          if (!binding) {
            rejected.push({
              op: operation.op,
              reason: 'Variant reference not found in this asset scope.',
              status: 'rejected',
              variantRef: operation.variantRef,
            })
            continue
          }
          await this.updateVariant(input.accountId, binding.variant.id, {
            ...(operation.description !== undefined ? { description: operation.description } : {}),
            ...(operation.productionContext ? { productionContext: operation.productionContext } : {}),
          })
          applied.push({
            assetRef: binding.asset.refKey,
            op: operation.op,
            status: 'applied',
            variantRef: binding.variant.refKey,
          })
          continue
        }
        const asset = await resolveAssetRef(operation.assetRef)
        if (!asset) {
          rejected.push({
            assetRef: operation.assetRef,
            op: operation.op,
            reason: 'Asset reference not found in this asset scope.',
            status: 'rejected',
          })
          continue
        }
        if (operation.op === 'bind_image') {
          const upload = resolveUpload(operation.upload, 'image')
          const defaultVariant = operation.stateKey
            ? asset.variants.find((variant) => variant.stateKey === operation.stateKey)
            : asset.variants.find((variant) => variant.isDefault) ?? asset.variants[0]
          if (!defaultVariant && operation.stateKey) {
            rejected.push({ assetRef: asset.refKey, op: operation.op, reason: `State ${operation.stateKey} is not registered on this asset.`, status: 'rejected' })
            continue
          }
          if (!defaultVariant) {
            throw this.variantNotFound()
          }
          await this.bindImage(input.accountId, asset.id, {
            ...(operation.isPrimary === undefined ? {} : { isPrimary: operation.isPrimary }),
            mediaObjectId: upload.mediaObjectId,
            variantId: defaultVariant.id,
          })
          applied.push({
            assetRef: asset.refKey,
            mediaObjectId: upload.mediaObjectId,
            op: operation.op,
            status: 'applied',
          })
          continue
        }
        if (operation.op === 'create_variant') {
          const inherited = operation.inheritsFrom
            ? asset.variants.find((variant) =>
                variant.id === operation.inheritsFrom ||
                variant.refKey === operation.inheritsFrom ||
                variant.stateKey === operation.inheritsFrom)
            : asset.variants.find((variant) => variant.isDefault)
          if (operation.inheritsFrom && !inherited) {
            throw this.variantNotFound()
          }
          const updated = await this.createVariant(input.accountId, asset.id, {
            description: operation.description,
            ...(operation.productionContext ? { productionContext: operation.productionContext } : {}),
            ...(inherited ? { inheritsFromVariantId: inherited.id } : {}),
            stateKey: operation.stateKey,
            title: operation.title,
          }, input.originEpisodeId ? { originEpisodeId: input.originEpisodeId } : undefined)
          const variant = updated.variants.find((item) => item.stateKey === operation.stateKey)
          if (createdByName.has(asset.name)) createdByName.set(asset.name, updated)
          applied.push({
            assetRef: asset.refKey,
            op: operation.op,
            status: 'applied',
            ...(variant ? { variantRef: variant.refKey } : {}),
          })
          continue
        }
        if (operation.op === 'delete_asset') {
          await this.deleteAsset(input.accountId, asset.id)
          applied.push({ assetRef: asset.refKey, op: operation.op, reason: operation.reason, status: 'applied' })
          continue
        }
        if (operation.op === 'bind_voice') {
          const upload = resolveUpload(operation.upload, 'audio')
          await this.bindVoice(input.accountId, asset.id, {
            ...(operation.isPrimary === undefined ? {} : { isPrimary: operation.isPrimary }),
            mediaObjectId: upload.mediaObjectId,
            ...(operation.note ? { note: operation.note } : {}),
          })
          applied.push({
            assetRef: asset.refKey,
            mediaObjectId: upload.mediaObjectId,
            op: operation.op,
            status: 'applied',
          })
          continue
        }
        await this.updateAsset(input.accountId, asset.id, { description: operation.description })
        applied.push({ assetRef: asset.refKey, op: operation.op, status: 'applied' })
      } catch (error) {
        rejected.push({
          ...('alias' in operation ? { alias: operation.alias } : {}),
          ...('assetRef' in operation ? { assetRef: operation.assetRef } : {}),
          ...('sourceRefKey' in operation ? { sourceRefKey: operation.sourceRefKey } : {}),
          ...('targetRefKey' in operation ? { targetRefKey: operation.targetRefKey } : {}),
          ...('variantRef' in operation ? { variantRef: operation.variantRef } : {}),
          op: operation.op,
          reason: errorText(error).slice(0, 500),
          status: 'rejected',
        })
      }
    }

    return { applied, refRewrites, rejected }
  }

  async updateImage(
    accountId: string,
    assetId: string,
    imageId: string,
    input: UpdateStoryAssetImageRequest,
  ): Promise<StoryAsset> {
    const asset = await this.requireAsset(accountId, assetId)
    const currentImage = asset.images.find((image) => image.id === imageId)
    if (!currentImage) {
      throw this.imageNotFound()
    }
    const targetVariantId = input.variantId ?? currentImage.variantId
    const targetVariant = asset.variants.find((variant) => variant.id === targetVariantId)
    if (!targetVariant) {
      throw this.variantNotFound()
    }
    const movingVariant = targetVariantId !== currentImage.variantId
    let profile = input.profile
    if (movingVariant || input.confirmCurrentReference) {
      const previous = profile ?? currentImage.profile
      const requirements = assetReferenceRequirements(asset, targetVariant)
      const reference = requirements.find(ref => ref.renderKey === previous?.renderKey) ?? requirements[0]!
      // Moving an image is an explicit reassignment. Its old state's fingerprint must not
      // invalidate the new binding; retain image facts unless the user confirms new requirements.
      profile = { ...previous, tags: previous?.tags ?? [], renderKey: reference.renderKey,
        sourceRevision: assetReferenceRevision(asset, targetVariant, reference.renderKey),
        ...(input.confirmCurrentReference ? { population: assetReferencePopulation(asset, targetVariant, reference) ?? previous?.population ?? { mode: 'unknown' as const } } : {}),
      }
    }
    const targetHasOtherPrimary = asset.images.some((image) =>
      image.id !== currentImage.id && image.variantId === targetVariantId && image.isPrimary)
    const demoteBeforeMove = movingVariant && currentImage.isPrimary && targetHasOtherPrimary
    if (
      profile !== undefined ||
      input.sortOrder !== undefined ||
      input.isPrimary === false ||
      input.variantId !== undefined ||
      demoteBeforeMove
    ) {
      const updated = await this.storyAssets.updateImage({
        accountId,
        imageId,
        ...(input.isPrimary === false || demoteBeforeMove ? { isPrimary: false } : {}),
        ...(profile !== undefined ? { profile } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        storyAssetId: asset.id,
        timestamp: nowIso(),
        ...(input.variantId ? { variantId: input.variantId } : {}),
      })
      if (!updated) {
        throw this.imageNotFound()
      }
    }
    if (input.isPrimary === true) {
      const updated = await this.storyAssets.setPrimaryImage({
        accountId,
        imageId,
        storyAssetId: asset.id,
        timestamp: nowIso(),
        variantId: targetVariantId,
      })
      if (!updated) {
        throw this.imageNotFound()
      }
    }
    const updated = await this.requireAsset(accountId, asset.id)
    const image = updated.images.find((item) => item.id === imageId)
    await this.publishChanged({
      accountId,
      assetId: asset.id,
      ...(image?.mediaObjectId ? { mediaObjectId: image.mediaObjectId } : {}),
      scope: updated.scope,
    })
    return updated
  }

  private async publishChanged(input: {
    accountId: string
    assetId?: string | undefined
    mediaObjectId?: string | undefined
    scope: AssetScope
  }): Promise<void> {
    await this.eventPublisher.publishChanged(input)
  }

  private async createImageIdempotently(
    accountId: string,
    assetId: string,
    input: BindStoryAssetImageRequest,
    timestamp: string,
  ) {
    try {
      return await this.storyAssets.createImage({
        accountId,
        id: createId('story_asset_image'),
        isPrimary: false,
        mediaObjectId: input.mediaObjectId,
        ...(input.profile ? { profile: input.profile } : {}),
        refKey: uniqueMediaRefKey('img'),
        sortOrder: currentSortOrder(),
        storyAssetId: assetId,
        timestamp,
        variantId: input.variantId,
      })
    } catch (error) {
      if (!isConstraintError(error, 'story_asset_images_asset_media_uidx')) {
        throw error
      }
      const current = await this.requireAsset(accountId, assetId)
      const existing = current.images.find((image) => image.mediaObjectId === input.mediaObjectId)
      if (!existing) {
        throw error
      }
      return existing
    }
  }

  private async createVoiceIdempotently(
    accountId: string,
    assetId: string,
    input: BindStoryAssetVoiceRequest,
    timestamp: string,
  ) {
    try {
      return await this.storyAssets.createVoice({
        accountId,
        id: createId('story_asset_voice'),
        isPrimary: false,
        mediaObjectId: input.mediaObjectId,
        ...(input.note ? { note: input.note } : {}),
        refKey: uniqueMediaRefKey('voice'),
        storyAssetId: assetId,
        timestamp,
      })
    } catch (error) {
      if (!isConstraintError(error, 'story_asset_voices_asset_media_uidx')) {
        throw error
      }
      const current = await this.requireAsset(accountId, assetId)
      const existing = current.voices.find((voice) => voice.mediaObjectId === input.mediaObjectId)
      if (!existing) {
        throw error
      }
      return existing
    }
  }

  private assertVoiceAssetType(asset: StoryAsset): void {
    if (asset.assetType !== 'character') {
      throw new HttpError(422, 'STORY_ASSET_VOICE_REQUIRES_CHARACTER', {
        fallbackMessage: 'Voice references can only be bound to character story assets.',
        messageKey: 'api_error_story_asset_voice_requires_character',
      })
    }
  }

  private assetNotFound(): HttpError {
    return new HttpError(404, 'STORY_ASSET_NOT_FOUND', {
      fallbackMessage: 'Story asset not found.',
      messageKey: 'api_error_story_asset_not_found',
    })
  }

  private imageNotFound(): HttpError {
    return new HttpError(404, 'STORY_ASSET_IMAGE_NOT_FOUND', {
      fallbackMessage: 'Story asset image not found.',
      messageKey: 'api_error_story_asset_image_not_found',
    })
  }

  private mediaInvalid(expectedKind: MediaObjectKind, actualKind: MediaObjectKind): HttpError {
    return new HttpError(422, 'STORY_ASSET_MEDIA_INVALID', {
      fallbackMessage: 'Media object kind is not valid for this story asset binding.',
      messageKey: 'api_error_story_asset_media_invalid',
      params: {
        actualKind,
        expectedKind,
      },
    })
  }

  private async requireAsset(accountId: string, assetId: string): Promise<StoryAsset> {
    const asset = await this.storyAssets.findAssetById(accountId, assetId)
    if (!asset) {
      throw this.assetNotFound()
    }
    return asset
  }

  private async requireMediaKind(
    accountId: string,
    mediaObjectId: string,
    expectedKind: MediaObjectKind,
  ): Promise<void> {
    const mediaObject = await this.mediaObjectService.getReadyMediaObject(accountId, mediaObjectId)
    if (mediaObject.kind !== expectedKind) {
      throw this.mediaInvalid(expectedKind, mediaObject.kind)
    }
  }

  private async requireAssetForVariant(accountId: string, variantId: string): Promise<StoryAsset> {
    const asset = await this.storyAssets.findAssetByVariantId(accountId, variantId)
    if (asset) {
      return asset
    }
    throw this.variantNotFound()
  }

  private async requireScope(accountId: string, scope: AssetScope): Promise<void> {
    if (scope.type === 'project') {
      const project = await this.projects.findById(accountId, scope.id)
      if (!project) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', {
          fallbackMessage: 'Project not found.',
          messageKey: 'api_error_project_not_found',
        })
      }
      return
    }
    const workflow = await this.workflowDefinitions.findById(scope.id)
    if (!workflow || workflow.accountId !== accountId) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', {
        fallbackMessage: 'Workflow not found.',
        messageKey: 'api_error_workflow_not_found',
      })
    }
  }

  private async assertIdentityAvailable(
    accountId: string,
    scope: AssetScope,
    values: string[],
    excludedAssetIds: ReadonlySet<string> = new Set(),
  ): Promise<void> {
    const requested = new Set(values.map(normalizeIdentity).filter(Boolean))
    if (requested.size === 0) return
    const identities = await this.storyAssets.listAssetIdentities({ accountId, scope })
    const conflict = identities.find((asset) =>
      !excludedAssetIds.has(asset.id) &&
      [asset.name, ...asset.aliases].some((value) => requested.has(normalizeIdentity(value))))
    if (conflict) {
      throw new HttpError(409, 'STORY_ASSET_IDENTITY_CONFLICT', {
        fallbackMessage: `This name or alias already belongs to ${conflict.refKey}.`,
      })
    }
  }

  private assertAliasCapacity(aliases: string[]): void {
    if (aliases.length > MAX_ASSET_ALIASES) {
      throw new HttpError(422, 'STORY_ASSET_ALIAS_LIMIT_EXCEEDED', {
        fallbackMessage: `A story asset can have at most ${MAX_ASSET_ALIASES} identity aliases.`,
      })
    }
  }

  private async rollbackMovedAssets(
    accountId: string,
    scope: AssetScope,
    moved: MovedStoryAsset[],
  ): Promise<void> {
    for (let index = moved.length - 1; index >= 0; index -= 1) {
      const item = moved[index]
      if (!item) {
        continue
      }
      await this.storyAssets.moveAssetScope({
        accountId,
        assetId: item.assetId,
        refKey: item.fromRefKey,
        scope,
        timestamp: nowIso(),
      })
    }
  }

  private async scopeVariantRefKeys(accountId: string, scope: AssetScope): Promise<Set<string>> {
    return new Set((await this.storyAssets.listAssetSummaries({ accountId, scope })).flatMap(summary => summary.variantRefKeys))
  }

  private async uniqueAssetRefKey(
    accountId: string,
    scope: AssetScope,
    assetType: StoryAssetType,
    name: string,
  ): Promise<string> {
    const prefix = assetTypePrefix[assetType]
    const base = slugifyRefSegment(name)
    if (!base) {
      const ordinal = await this.storyAssets.nextNumericRefOrdinal({ accountId, prefix, scope })
      return `${prefix}_${ordinal}`
    }
    for (let index = 0; index < 100; index += 1) {
      const refKey = `${prefix}_${index === 0 ? base : `${base}-${index + 1}`}`
      const existing = await this.storyAssets.findAssetByRefKey({ accountId, refKey, scope })
      if (!existing) {
        return refKey
      }
    }
    return `${prefix}_${base}-${crypto.randomUUID().slice(0, 8)}`
  }

  private async withUniqueRefRetry<T>(operation: (attempt: number) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < MAX_UNIQUE_REF_ATTEMPTS; attempt += 1) {
      try {
        return await operation(attempt)
      } catch (error) {
        if (!isUniqueConstraintError(error)) {
          throw error
        }
        const constraint = databaseConstraintName(error)
        const retryable = constraint === 'story_assets_scope_ref_key_uidx'
        if (!retryable || attempt === MAX_UNIQUE_REF_ATTEMPTS - 1) {
          throw this.uniqueConstraintConflict(constraint)
        }
      }
    }
    throw new Error('Unique story asset ref retry did not complete.')
  }

  private uniqueConstraintConflict(constraint: StoryAssetUniqueConstraint | string | undefined): HttpError {
    if (constraint === 'story_assets_scope_ref_key_uidx') {
      return new HttpError(409, 'STORY_ASSET_REF_CONFLICT', {
        fallbackMessage: 'Story asset reference key conflicts with an existing story asset.',
        messageKey: 'api_error_story_asset_ref_conflict',
      })
    }
    if (constraint === 'story_asset_variants_asset_state_uidx') {
      return new HttpError(409, 'STORY_ASSET_VARIANT_STATE_CONFLICT', {
        fallbackMessage: 'This asset already has a variant with the same state key.',
      })
    }
    if (constraint === 'story_asset_variants_asset_default_uidx') {
      return new HttpError(409, 'STORY_ASSET_DEFAULT_VARIANT_CONFLICT', {
        fallbackMessage: 'This asset already has a default variant.',
      })
    }
    return new HttpError(409, 'STORY_ASSET_UNIQUE_CONFLICT', {
      fallbackMessage: 'Story asset data conflicts with an existing record.',
    })
  }

  private voiceNotFound(): HttpError {
    return new HttpError(404, 'STORY_ASSET_VOICE_NOT_FOUND', {
      fallbackMessage: 'Story asset voice not found.',
      messageKey: 'api_error_story_asset_voice_not_found',
    })
  }

  private variantNotFound(): HttpError {
    return new HttpError(404, 'STORY_ASSET_VARIANT_NOT_FOUND', {
      fallbackMessage: 'Story asset variant not found.',
    })
  }
}
