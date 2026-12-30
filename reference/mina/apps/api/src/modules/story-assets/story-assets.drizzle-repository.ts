import { mergeEpisodeAssetUsages } from '@mina/contracts/modules/series/episode-asset'
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { AssetScope, StoryAsset } from '@mina/contracts/modules/story-assets'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import {
  episodeAssets,
  storyAssetImages,
  mediaObjects,
  storyAssets,
  storyAssetVariants,
  storyAssetVoices,
} from '../../db/schema'
import {
  storyAssetFromRow,
  storyAssetImageFromRow,
  storyAssetVariantFromRow,
  storyAssetVoiceFromRow,
} from './story-asset-mappers'
import { variantRefKey } from './variant-ref'
import type {
  CreateStoryAssetImageRecordInput,
  CreateStoryAssetRecordInput,
  CreateStoryAssetVoiceRecordInput,
  CreateStoryAssetVariantRecordInput,
  HydrateStoryAssetsInput,
  ListStoryAssetSummariesInput,
  ListStoryAssetsInput,
  MergeStoryAssetsRecordInput,
  MoveStoryAssetScopeInput,
  SetPrimaryStoryAssetImageInput,
  SetPrimaryStoryAssetVoiceInput,
  StoryAssetsRepository,
  StoryAssetIdentityRecord,
  UpdateStoryAssetImageRecordInput,
  UpdateStoryAssetRecordInput,
  UpdateStoryAssetVoiceRecordInput,
  UpdateStoryAssetVariantRecordInput,
} from './story-assets.repository'

type StoryAssetImageRow = typeof storyAssetImages.$inferSelect
type StoryAssetVariantRow = typeof storyAssetVariants.$inferSelect
type StoryAssetVoiceRow = typeof storyAssetVoices.$inferSelect

const toDate = (value: string): Date => new Date(value)

/** Active state refs in one asset scope, the set a state ref must be unique in (see variantRefKey). */
const scopeVariantRefKeys = async (tx: MinaDbTransaction, accountId: string, scope: AssetScope, exceptAssetId?: string): Promise<Set<string>> =>
  new Set((await tx.select({ refKey: storyAssetVariants.refKey, storyAssetId: storyAssetVariants.storyAssetId })
    .from(storyAssetVariants)
    .innerJoin(storyAssets, eq(storyAssets.id, storyAssetVariants.storyAssetId))
    .where(and(
      eq(storyAssetVariants.accountId, accountId),
      eq(storyAssets.scopeType, scope.type),
      eq(storyAssets.scopeId, scope.id),
      isNull(storyAssets.deletedAt),
      isNull(storyAssetVariants.deletedAt),
    )))
    .filter(row => row.storyAssetId !== exceptAssetId)
    .map(row => row.refKey))

export class DrizzleStoryAssetsRepository implements StoryAssetsRepository {
  constructor(private readonly db: MinaDbClient) {}

  async createAsset(input: CreateStoryAssetRecordInput) {
    const timestamp = toDate(input.timestamp)
    const row = await this.db.transaction(async (tx) => {
      const [createdAsset] = await tx.insert(storyAssets).values({
        accountId: input.accountId,
        aliases: input.aliases ?? [],
        assetType: input.assetType,
        attributes: input.attributes ?? {},
        createdAt: timestamp,
        createdByUserId: input.createdByUserId ?? null,
        deletedAt: null,
        description: input.description ?? null,
        id: input.id,
        name: input.name,
        refKey: input.refKey,
        scopeId: input.scope.id,
        scopeType: input.scope.type,
        updatedAt: timestamp,
      }).returning()
      if (!createdAsset) {
        throw new Error('Story asset was not persisted.')
      }
      await tx.insert(storyAssetVariants).values({
        accountId: input.accountId,
        createdAt: timestamp,
        deletedAt: null,
        description: null,
        id: input.defaultVariant.id,
        productionContext: input.defaultVariant.productionContext ?? null,
        inheritsFromVariantId: null,
        isDefault: true,
        originEpisodeId: null,
        refKey: input.defaultVariant.refKey,
        sortOrder: 0,
        stateKey: input.defaultVariant.stateKey,
        storyAssetId: input.id,
        title: input.defaultVariant.title,
        updatedAt: timestamp,
      })
      return createdAsset
    })
    if (!row) {
      throw new Error('Story asset was not persisted.')
    }
    const relations = await this.loadRelations([row.id])
    return storyAssetFromRow(
      row,
      relations.images.get(row.id) ?? [],
      relations.voices.get(row.id) ?? [],
      relations.variants.get(row.id) ?? [],
    )
  }

  async createImage(input: CreateStoryAssetImageRecordInput, tx?: MinaDbTransaction) {
    const timestamp = toDate(input.timestamp)
    const [row] = await (tx ?? this.db).insert(storyAssetImages).values({
      accountId: input.accountId,
      createdAt: timestamp,
      deletedAt: null,
      id: input.id,
      isPrimary: input.isPrimary,
      mediaObjectId: input.mediaObjectId,
      profile: input.profile ?? null,
      refKey: input.refKey,
      sortOrder: input.sortOrder,
      storyAssetId: input.storyAssetId,
      updatedAt: timestamp,
      variantId: input.variantId,
    }).returning()
    if (!row) {
      throw new Error('Story asset image was not persisted.')
    }
    return storyAssetImageFromRow(row)
  }

  async createVariant(input: CreateStoryAssetVariantRecordInput) {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.insert(storyAssetVariants).values({
      accountId: input.accountId,
      createdAt: timestamp,
      deletedAt: null,
      description: input.description ?? null,
      productionContext: input.productionContext ?? null,
      id: input.id,
      inheritsFromVariantId: input.inheritsFromVariantId ?? null,
      isDefault: input.isDefault,
      originEpisodeId: input.originEpisodeId ?? null,
      refKey: input.refKey,
      sortOrder: input.sortOrder,
      stateKey: input.stateKey,
      storyAssetId: input.storyAssetId,
      title: input.title,
      updatedAt: timestamp,
    }).returning()
    if (!row) {
      throw new Error('Story asset variant was not persisted.')
    }
    return storyAssetVariantFromRow(row)
  }

  async createVoice(input: CreateStoryAssetVoiceRecordInput) {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.insert(storyAssetVoices).values({
      accountId: input.accountId,
      createdAt: timestamp,
      deletedAt: null,
      id: input.id,
      isPrimary: input.isPrimary,
      mediaObjectId: input.mediaObjectId,
      note: input.note ?? null,
      refKey: input.refKey,
      storyAssetId: input.storyAssetId,
      updatedAt: timestamp,
    }).returning()
    if (!row) {
      throw new Error('Story asset voice was not persisted.')
    }
    return storyAssetVoiceFromRow(row)
  }

  async findAssetById(accountId: string, assetId: string) {
    const [row] = await this.db.select()
      .from(storyAssets)
      .where(and(eq(storyAssets.accountId, accountId), eq(storyAssets.id, assetId), isNull(storyAssets.deletedAt)))
      .limit(1)
    if (!row) {
      return undefined
    }
    const relations = await this.loadRelations([row.id])
    return storyAssetFromRow(row, relations.images.get(row.id) ?? [], relations.voices.get(row.id) ?? [], relations.variants.get(row.id) ?? [])
  }

  async findAssetByVariantId(accountId: string, variantId: string) {
    const [row] = await this.db.select({ storyAssetId: storyAssetVariants.storyAssetId })
      .from(storyAssetVariants)
      .where(and(
        eq(storyAssetVariants.accountId, accountId),
        eq(storyAssetVariants.id, variantId),
        isNull(storyAssetVariants.deletedAt),
      ))
      .limit(1)
    return row ? this.findAssetById(accountId, row.storyAssetId) : undefined
  }

  async findAssetByRefKey(input: { accountId: string; refKey: string; scope: AssetScope }) {
    const [row] = await this.db.select()
      .from(storyAssets)
      .where(and(
        eq(storyAssets.accountId, input.accountId),
        eq(storyAssets.scopeType, input.scope.type),
        eq(storyAssets.scopeId, input.scope.id),
        eq(storyAssets.refKey, input.refKey),
        isNull(storyAssets.deletedAt),
      ))
      .limit(1)
    if (!row) {
      return undefined
    }
    const relations = await this.loadRelations([row.id])
    return storyAssetFromRow(row, relations.images.get(row.id) ?? [], relations.voices.get(row.id) ?? [], relations.variants.get(row.id) ?? [])
  }

  async hydrateAssets(input: HydrateStoryAssetsInput) {
    if (input.assetIds.length === 0) {
      return []
    }
    const rows = await this.db.select()
      .from(storyAssets)
      .where(and(
        eq(storyAssets.accountId, input.accountId),
        inArray(storyAssets.id, input.assetIds),
        isNull(storyAssets.deletedAt),
      ))
    const relations = await this.loadRelations(rows.map((row) => row.id))
    const byId = new Map(rows.map((row) => [
      row.id,
      storyAssetFromRow(row, relations.images.get(row.id) ?? [], relations.voices.get(row.id) ?? [], relations.variants.get(row.id) ?? []),
    ]))
    // Preserve the caller's order: it is the selection ranking.
    return input.assetIds.map((id) => byId.get(id)).filter((asset): asset is StoryAsset => Boolean(asset))
  }

  async listAssetSummaries(input: ListStoryAssetSummariesInput) {
    const scope = and(
      eq(storyAssets.accountId, input.accountId),
      eq(storyAssets.scopeType, input.scope.type),
      eq(storyAssets.scopeId, input.scope.id),
      isNull(storyAssets.deletedAt),
    )
    // Identity-card projection: names, aliases, compactable identity
    // descriptions and state labels, but no media ids or image profiles.
    const rows = await this.db.select({
      aliases: storyAssets.aliases,
      assetType: storyAssets.assetType,
      description: storyAssets.description,
      id: storyAssets.id,
      name: storyAssets.name,
      refKey: storyAssets.refKey,
    })
      .from(storyAssets)
      .where(scope)
      .orderBy(asc(storyAssets.assetType), asc(storyAssets.name), asc(storyAssets.id))
    if (rows.length === 0) {
      return []
    }
    const assetIds = rows.map((row) => row.id)
    const [imageRows, voiceRows, variantRows] = await Promise.all([
      this.db.select({
        refKey: storyAssetImages.refKey,
        storyAssetId: storyAssetImages.storyAssetId,
        variantId: storyAssetImages.variantId,
      })
        .from(storyAssetImages)
        .where(and(inArray(storyAssetImages.storyAssetId, assetIds), isNull(storyAssetImages.deletedAt))),
      this.db.select({ refKey: storyAssetVoices.refKey, storyAssetId: storyAssetVoices.storyAssetId })
        .from(storyAssetVoices)
        .where(and(inArray(storyAssetVoices.storyAssetId, assetIds), isNull(storyAssetVoices.deletedAt))),
      this.db.select({
        description: storyAssetVariants.description,
        productionContext: storyAssetVariants.productionContext,
        id: storyAssetVariants.id,
        isDefault: storyAssetVariants.isDefault,
        originEpisodeId: storyAssetVariants.originEpisodeId,
        inheritsFromVariantId: storyAssetVariants.inheritsFromVariantId,
        refKey: storyAssetVariants.refKey,
        sortOrder: storyAssetVariants.sortOrder,
        stateKey: storyAssetVariants.stateKey,
        storyAssetId: storyAssetVariants.storyAssetId,
        title: storyAssetVariants.title,
      })
        .from(storyAssetVariants)
        .where(and(inArray(storyAssetVariants.storyAssetId, assetIds), isNull(storyAssetVariants.deletedAt))),
    ])
    const refKeysByAsset = (entries: { refKey: string; storyAssetId: string }[]): Map<string, string[]> => {
      const grouped = new Map<string, string[]>()
      for (const entry of entries) {
        grouped.set(entry.storyAssetId, [...(grouped.get(entry.storyAssetId) ?? []), entry.refKey])
      }
      return grouped
    }
    const imagesByAsset = refKeysByAsset(imageRows)
    const voicesByAsset = refKeysByAsset(voiceRows)
    const imagedVariantIds = new Set(imageRows.map((image) => image.variantId))
    const variantsByAsset = new Map<string, Array<{
      description: string | null
      productionContext: StoryAssetVariantRow['productionContext']
      id: string
      isDefault: boolean
      originEpisodeId: string | null
      inheritsFromVariantId: string | null
      refKey: string
      sortOrder: number
      stateKey: string
      title: string
    }>>()
    for (const variant of variantRows) {
      variantsByAsset.set(variant.storyAssetId, [...(variantsByAsset.get(variant.storyAssetId) ?? []), variant])
    }
    return rows.map((row) => {
      const variants = (variantsByAsset.get(row.id) ?? [])
        .sort((left, right) => left.sortOrder - right.sortOrder || left.refKey.localeCompare(right.refKey))
      return {
        aliases: row.aliases,
        assetType: row.assetType,
        ...(row.description ? { description: row.description } : {}),
        id: row.id,
        imageRefKeys: imagesByAsset.get(row.id) ?? [],
        name: row.name,
        refKey: row.refKey,
        variantRefKeys: variants.map((variant) => variant.refKey),
        variantStateKeys: variants.map((variant) => variant.stateKey),
        variantSummaries: variants.map((variant) => ({
          ...(variant.productionContext ? { productionContext: variant.productionContext } : {}),
          ...(variant.description ? { description: variant.description } : {}),
          hasImage: imagedVariantIds.has(variant.id),
          id: variant.id,
          isDefault: variant.isDefault,
          ...(variant.originEpisodeId ? { originEpisodeId: variant.originEpisodeId } : {}),
          ...(variant.inheritsFromVariantId ? { inheritsFromVariantId: variant.inheritsFromVariantId } : {}),
          refKey: variant.refKey,
          stateKey: variant.stateKey,
          title: variant.title,
        })),
        voiceRefKeys: voicesByAsset.get(row.id) ?? [],
      }
    })
  }

  async listAssetIdentities(input: ListStoryAssetSummariesInput): Promise<StoryAssetIdentityRecord[]> {
    return this.db.select({
      aliases: storyAssets.aliases,
      id: storyAssets.id,
      name: storyAssets.name,
      refKey: storyAssets.refKey,
    })
      .from(storyAssets)
      .where(and(
        eq(storyAssets.accountId, input.accountId),
        eq(storyAssets.scopeType, input.scope.type),
        eq(storyAssets.scopeId, input.scope.id),
        isNull(storyAssets.deletedAt),
      ))
  }

  /**
   * Ordinals are never recycled: deleted rows still count. A merged or
   * deleted `char_3` keeps its number reserved, because storyboard
   * documents and canvas prompts written before the deletion still
   * carry `@char_3`. Handing that key to a different character would
   * make those refs resolve silently to the wrong identity, which is
   * worse than leaving them unresolved.
   */
  async nextNumericRefOrdinal(input: { accountId: string; prefix: string; scope: AssetScope }): Promise<number> {
    const pattern = `^${input.prefix}_[0-9]+$`
    const [row] = await this.db.select({
      maxOrdinal: sql<number>`coalesce(max(case when ${storyAssets.refKey} ~ ${pattern} then substring(${storyAssets.refKey} from '[0-9]+$')::integer end), 0)`,
    })
      .from(storyAssets)
      .where(and(
        eq(storyAssets.accountId, input.accountId),
        eq(storyAssets.scopeType, input.scope.type),
        eq(storyAssets.scopeId, input.scope.id),
      ))
    return Number(row?.maxOrdinal ?? 0) + 1
  }

  async listAssets(input: ListStoryAssetsInput) {
    const conditions = [
      eq(storyAssets.accountId, input.accountId),
      eq(storyAssets.scopeType, input.scope.type),
      eq(storyAssets.scopeId, input.scope.id),
      isNull(storyAssets.deletedAt),
      ...(input.type ? [eq(storyAssets.assetType, input.type)] : []),
    ]
    const rows = input.limit === undefined
      ? await this.db.select()
        .from(storyAssets)
        .where(and(...conditions))
        .orderBy(asc(storyAssets.assetType), asc(storyAssets.name), asc(storyAssets.id))
      : await this.db.select()
        .from(storyAssets)
        .where(and(...conditions))
        .orderBy(desc(storyAssets.updatedAt), asc(storyAssets.id))
        .limit(input.limit)
    const relations = await this.loadRelations(rows.map(row => row.id), input.coversOnly)
    return rows.map(row => ({
      ...storyAssetFromRow(row, relations.images.get(row.id) ?? [], relations.voices.get(row.id) ?? [], relations.variants.get(row.id) ?? []),
      ...(input.coversOnly ? { imageCount: relations.counts.get(row.id) ?? 0 } : {}),
    }))
  }

  async mergeAssetInto(input: MergeStoryAssetsRecordInput) {
    const timestamp = toDate(input.timestamp)
    const result = await this.db.transaction(async (tx) => {
      const assetRows = await tx.select()
        .from(storyAssets)
        .where(and(
          eq(storyAssets.accountId, input.accountId),
          inArray(storyAssets.id, [input.sourceAssetId, input.targetAssetId]),
          isNull(storyAssets.deletedAt),
        )).orderBy(asc(storyAssets.id)).for('update')
      const source = assetRows.find((row) => row.id === input.sourceAssetId)
      const target = assetRows.find((row) => row.id === input.targetAssetId)
      if (!source || !target) return undefined

      const variants = await tx.select()
        .from(storyAssetVariants)
        .where(and(
          eq(storyAssetVariants.accountId, input.accountId),
          inArray(storyAssetVariants.storyAssetId, [source.id, target.id]),
          isNull(storyAssetVariants.deletedAt),
        )).orderBy(asc(storyAssetVariants.id)).for('update')
      const targetByState = new Map(variants
        .filter((variant) => variant.storyAssetId === target.id)
        .map((variant) => [variant.stateKey, variant]))
      const activeVariantRefs = await scopeVariantRefKeys(tx, input.accountId, { id: target.scopeId, type: target.scopeType })
      const images = await tx.select()
        .from(storyAssetImages)
        .where(and(
          eq(storyAssetImages.accountId, input.accountId),
          inArray(storyAssetImages.storyAssetId, [source.id, target.id]),
          isNull(storyAssetImages.deletedAt),
        ))
      const sourceImagesByVariant = new Set(images
        .filter((image) => image.storyAssetId === source.id)
        .map((image) => image.variantId))
      const variantIdMap = new Map<string, string>()
      const inheritsOverrideByVariantId = new Map<string, string>()
      const mergedVariantIds: string[] = []
      const refRewrites: Array<{ fromRefKey: string; toRefKey: string }> = [
        { fromRefKey: source.refKey, toRefKey: target.refKey },
      ]
      const sourceSlug = source.refKey.slice(source.refKey.indexOf('_') + 1)

      for (const variant of variants.filter((item) => item.storyAssetId === source.id)) {
        const existing = targetByState.get(variant.stateKey)
        // A duplicate identity's own default state is not the target's
        // default state — it is how this source looked, usually another
        // episode's costume. Collapsing the two would file two
        // conflicting looks under one state, where the selection ladder
        // and the manifest can no longer tell them apart, so a default
        // that carries imagery lands as a state of its own. Every other
        // same-named state (two `bloodied`s, say) still collapses.
        const keepAsOwnState = Boolean(existing) && ((variant.isDefault && sourceImagesByVariant.has(variant.id)) ||
          Boolean(variant.productionContext && JSON.stringify(variant.productionContext) !== JSON.stringify(existing?.productionContext)))
        if (existing && !keepAsOwnState) {
          variantIdMap.set(variant.id, existing.id)
          mergedVariantIds.push(variant.id)
          refRewrites.push({ fromRefKey: variant.refKey, toRefKey: existing.refKey })
          continue
        }
        let stateKey = variant.stateKey
        if (existing) {
          const preferredStateKey = `merged-${sourceSlug}`
          stateKey = preferredStateKey
          for (let suffix = 2; targetByState.has(stateKey); suffix += 1) {
            stateKey = `${preferredStateKey}-${suffix}`
          }
          inheritsOverrideByVariantId.set(variant.id, existing.id)
        }
        variantIdMap.set(variant.id, variant.id)
        const refKey = variantRefKey(target.refKey, stateKey, activeVariantRefs)
        activeVariantRefs.add(refKey)
        refRewrites.push({ fromRefKey: variant.refKey, toRefKey: refKey })
        // The source's display name is what makes the new state
        // readable ("容黛 · 温清澜"); its own "default look" title would
        // read as a second default on the target.
        const title = existing ? source.name : variant.title
        await tx.update(storyAssetVariants)
          .set({
            isDefault: false,
            refKey,
            stateKey,
            storyAssetId: target.id,
            title,
            updatedAt: timestamp,
          })
          .where(eq(storyAssetVariants.id, variant.id))
        targetByState.set(stateKey, { ...variant, isDefault: false, refKey, stateKey, storyAssetId: target.id, title })
      }

      const targetImagesByMedia = new Map(images
        .filter((image) => image.storyAssetId === target.id)
        .map((image) => [image.mediaObjectId, image]))
      const targetPrimaryVariantIds = new Set(images
        .filter((image) => image.storyAssetId === target.id && image.isPrimary)
        .map((image) => image.variantId))
      for (const image of images.filter((item) => item.storyAssetId === source.id)) {
        const duplicate = targetImagesByMedia.get(image.mediaObjectId)
        if (duplicate) {
          refRewrites.push({ fromRefKey: image.refKey, toRefKey: duplicate.refKey })
          await tx.update(storyAssetImages)
            .set({ deletedAt: timestamp, updatedAt: timestamp })
            .where(eq(storyAssetImages.id, image.id))
          continue
        }
        const variantId = variantIdMap.get(image.variantId)
        if (!variantId) continue
        const isPrimary = image.isPrimary && !targetPrimaryVariantIds.has(variantId)
        if (isPrimary) targetPrimaryVariantIds.add(variantId)
        await tx.update(storyAssetImages)
          .set({ isPrimary, isAutoManaged: false, storyAssetId: target.id, updatedAt: timestamp, variantId })
          .where(eq(storyAssetImages.id, image.id))
      }

      const voices = await tx.select()
        .from(storyAssetVoices)
        .where(and(
          eq(storyAssetVoices.accountId, input.accountId),
          inArray(storyAssetVoices.storyAssetId, [source.id, target.id]),
          isNull(storyAssetVoices.deletedAt),
        ))
      const targetVoicesByMedia = new Map(voices
        .filter((voice) => voice.storyAssetId === target.id)
        .map((voice) => [voice.mediaObjectId, voice]))
      let targetHasPrimaryVoice = voices.some((voice) => voice.storyAssetId === target.id && voice.isPrimary)
      for (const voice of voices.filter((item) => item.storyAssetId === source.id)) {
        const duplicate = targetVoicesByMedia.get(voice.mediaObjectId)
        if (duplicate) {
          refRewrites.push({ fromRefKey: voice.refKey, toRefKey: duplicate.refKey })
          await tx.update(storyAssetVoices)
            .set({ deletedAt: timestamp, updatedAt: timestamp })
            .where(eq(storyAssetVoices.id, voice.id))
          continue
        }
        const isPrimary = voice.isPrimary && !targetHasPrimaryVoice
        if (isPrimary) targetHasPrimaryVoice = true
        await tx.update(storyAssetVoices)
          .set({ isPrimary, storyAssetId: target.id, updatedAt: timestamp })
          .where(eq(storyAssetVoices.id, voice.id))
      }

      for (const variant of variants.filter((item) => item.storyAssetId === source.id)) {
        const inheritsFromVariantId = inheritsOverrideByVariantId.get(variant.id)
          ?? (variant.inheritsFromVariantId
            ? variantIdMap.get(variant.inheritsFromVariantId) ?? null
            : null)
        if (!mergedVariantIds.includes(variant.id)) {
          await tx.update(storyAssetVariants)
            .set({ inheritsFromVariantId, updatedAt: timestamp })
            .where(eq(storyAssetVariants.id, variant.id))
        }
      }
      if (mergedVariantIds.length > 0) {
        await tx.update(storyAssetVariants)
          .set({ deletedAt: timestamp, updatedAt: timestamp })
          .where(inArray(storyAssetVariants.id, mergedVariantIds))
      }

      const sourceLinks = await tx.select()
        .from(episodeAssets)
        .where(and(
          eq(episodeAssets.accountId, input.accountId),
          eq(episodeAssets.storyAssetId, source.id),
        ))
      const targetLinks = await tx.select()
        .from(episodeAssets)
        .where(and(
          eq(episodeAssets.accountId, input.accountId),
          eq(episodeAssets.storyAssetId, target.id),
        ))
      const targetLinkByEpisode = new Map(targetLinks.map((link) => [link.episodeId, link]))
      for (const link of sourceLinks) {
        const mappedUsages = (link.usages ?? []).map(usage => ({ ...usage, variantId: variantIdMap.get(usage.variantId) ?? usage.variantId }))
        const existing = targetLinkByEpisode.get(link.episodeId)
        if (existing) {
          await tx.update(episodeAssets)
            .set({ usages: mergeEpisodeAssetUsages(existing.usages ?? [], mappedUsages), updatedAt: timestamp })
            .where(and(
              eq(episodeAssets.episodeId, link.episodeId),
              eq(episodeAssets.storyAssetId, target.id),
            ))
        } else {
          await tx.insert(episodeAssets).values({
            accountId: link.accountId,
            createdAt: link.createdAt,
            episodeId: link.episodeId,
            source: link.source,
            storyAssetId: target.id,
            updatedAt: timestamp,
            usages: mappedUsages,
          })
        }
      }
      await tx.delete(episodeAssets)
        .where(and(
          eq(episodeAssets.accountId, input.accountId),
          eq(episodeAssets.storyAssetId, source.id),
        ))

      await tx.update(storyAssets)
        .set({ aliases: input.aliases, updatedAt: timestamp })
        .where(eq(storyAssets.id, target.id))
      await tx.update(storyAssets)
        .set({ deletedAt: timestamp, updatedAt: timestamp })
        .where(eq(storyAssets.id, source.id))
      return { refRewrites, targetId: target.id }
    })
    if (!result) return undefined
    const target = await this.findAssetById(input.accountId, result.targetId)
    return target ? { refRewrites: result.refRewrites, target } : undefined
  }

  async moveAssetScope(input: MoveStoryAssetScopeInput) {
    const timestamp = toDate(input.timestamp)
    const row = await this.db.transaction(async (tx) => {
      const [updated] = await tx.update(storyAssets)
        .set({
          refKey: input.refKey,
          scopeId: input.scope.id,
          scopeType: input.scope.type,
          updatedAt: timestamp,
        })
        .where(and(eq(storyAssets.accountId, input.accountId), eq(storyAssets.id, input.assetId), isNull(storyAssets.deletedAt)))
        .returning()
      if (!updated) return undefined
      const takenRefKeys = await scopeVariantRefKeys(tx, input.accountId, input.scope, input.assetId)
      const variants = await tx.select({ id: storyAssetVariants.id, stateKey: storyAssetVariants.stateKey })
        .from(storyAssetVariants)
        .where(and(
          eq(storyAssetVariants.accountId, input.accountId),
          eq(storyAssetVariants.storyAssetId, input.assetId),
          isNull(storyAssetVariants.deletedAt),
        ))
      for (const variant of variants) {
        const refKey = variantRefKey(input.refKey, variant.stateKey, takenRefKeys)
        takenRefKeys.add(refKey)
        await tx.update(storyAssetVariants)
          .set({ refKey, updatedAt: timestamp })
          .where(eq(storyAssetVariants.id, variant.id))
      }
      return updated
    })
    if (!row) {
      return undefined
    }
    const relations = await this.loadRelations([row.id])
    return storyAssetFromRow(row, relations.images.get(row.id) ?? [], relations.voices.get(row.id) ?? [], relations.variants.get(row.id) ?? [])
  }

  async setPrimaryImage(input: SetPrimaryStoryAssetImageInput) {
    const timestamp = toDate(input.timestamp)
    const write = async (tx: MinaDbTransaction) => {
      const [asset] = await tx.select({ id: storyAssets.id, updated: storyAssets.updatedAt }).from(storyAssets)
        .where(and(eq(storyAssets.id, input.storyAssetId), eq(storyAssets.accountId, input.accountId), isNull(storyAssets.deletedAt))).for('update')
      if (!asset) return undefined
      const [variant] = await tx.select({ id: storyAssetVariants.id, updated: storyAssetVariants.updatedAt }).from(storyAssetVariants)
        .where(and(eq(storyAssetVariants.id, input.variantId), eq(storyAssetVariants.storyAssetId, input.storyAssetId),
          eq(storyAssetVariants.accountId, input.accountId), isNull(storyAssetVariants.deletedAt))).for('update')
      if (!variant) return undefined
      if (input.guarded) {
        const { assetVersion, variantVersion, previous, create } = input.guarded
        const [primary] = await tx.select({ id: storyAssetImages.id, updated: storyAssetImages.updatedAt }).from(storyAssetImages)
          .where(and(eq(storyAssetImages.variantId, input.variantId), eq(storyAssetImages.accountId, input.accountId),
            eq(storyAssetImages.isPrimary, true), isNull(storyAssetImages.deletedAt))).limit(1).for('update')
        if (create && primary && !input.guarded.commit) {
          const [same] = await tx.select().from(storyAssetImages).where(and(eq(storyAssetImages.id, primary.id),
            eq(storyAssetImages.mediaObjectId, create.mediaObjectId), eq(storyAssetImages.isAutoManaged, false)))
          if (same) return storyAssetImageFromRow(same)
        }
        if (asset.updated.toISOString() !== assetVersion || variant.updated.toISOString() !== variantVersion
          || primary?.id !== previous?.id || primary?.updated.toISOString() !== previous?.updatedAt) return undefined
        if (create) {
          const [duplicate] = await tx.select({ id: storyAssetImages.id }).from(storyAssetImages).where(and(
            eq(storyAssetImages.storyAssetId, input.storyAssetId), eq(storyAssetImages.mediaObjectId, create.mediaObjectId),
            isNull(storyAssetImages.deletedAt)))
          if (duplicate) return undefined
          await this.createImage(create, tx)
        }
      }
      const [selected] = await tx.select({ id: storyAssetImages.id }).from(storyAssetImages)
        .where(and(eq(storyAssetImages.id, input.imageId), eq(storyAssetImages.variantId, input.variantId),
          eq(storyAssetImages.storyAssetId, input.storyAssetId), eq(storyAssetImages.accountId, input.accountId), isNull(storyAssetImages.deletedAt)))
      if (!selected) return undefined
      await tx.update(storyAssetVariants).set({ primarySelectionMode: 'manual',
        primarySelectionVersion: sql`${storyAssetVariants.primarySelectionVersion} + 1` }).where(eq(storyAssetVariants.id, input.variantId))

      await tx.update(storyAssetImages)
        .set({ isPrimary: false, updatedAt: timestamp })
        .where(and(
          eq(storyAssetImages.accountId, input.accountId),
          eq(storyAssetImages.storyAssetId, input.storyAssetId),
          eq(storyAssetImages.variantId, input.variantId),
          eq(storyAssetImages.isPrimary, true),
          isNull(storyAssetImages.deletedAt),
        ))
      const [row] = await tx.update(storyAssetImages)
        .set({ isPrimary: true, isAutoManaged: false, updatedAt: timestamp })
        .where(and(
          eq(storyAssetImages.accountId, input.accountId),
          eq(storyAssetImages.storyAssetId, input.storyAssetId),
          eq(storyAssetImages.variantId, input.variantId),
          eq(storyAssetImages.id, input.imageId),
          isNull(storyAssetImages.deletedAt),
        ))
        .returning()
      return row ? storyAssetImageFromRow(row) : undefined
    }
    return input.guarded?.commit ? input.guarded.commit(write) : this.db.transaction(write)
  }

  async setPrimaryVoice(input: SetPrimaryStoryAssetVoiceInput) {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      await tx.update(storyAssetVoices)
        .set({ isPrimary: false, updatedAt: timestamp })
        .where(and(
          eq(storyAssetVoices.accountId, input.accountId),
          eq(storyAssetVoices.storyAssetId, input.storyAssetId),
          eq(storyAssetVoices.isPrimary, true),
          isNull(storyAssetVoices.deletedAt),
        ))
      const [row] = await tx.update(storyAssetVoices)
        .set({ isPrimary: true, updatedAt: timestamp })
        .where(and(
          eq(storyAssetVoices.accountId, input.accountId),
          eq(storyAssetVoices.storyAssetId, input.storyAssetId),
          eq(storyAssetVoices.id, input.voiceId),
          isNull(storyAssetVoices.deletedAt),
        ))
        .returning()
      return row ? storyAssetVoiceFromRow(row) : undefined
    })
  }

  async softDeleteAsset(input: { accountId: string; assetId: string; timestamp: string }) {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      const rows = await tx.update(storyAssets)
        .set({ deletedAt: timestamp, updatedAt: timestamp })
        .where(and(eq(storyAssets.accountId, input.accountId), eq(storyAssets.id, input.assetId), isNull(storyAssets.deletedAt)))
        .returning({ id: storyAssets.id })
      if (rows.length === 0) {
        return false
      }
      await tx.update(storyAssetVariants)
        .set({ deletedAt: timestamp, updatedAt: timestamp })
        .where(and(
          eq(storyAssetVariants.accountId, input.accountId),
          eq(storyAssetVariants.storyAssetId, input.assetId),
          isNull(storyAssetVariants.deletedAt),
        ))
      return true
    })
  }

  /** Called only while holding the asset and variant locks, after the old main image left. */
  private async chooseReplacement(tx: MinaDbTransaction, variantId: string, timestamp: Date) {
    const [replacement] = await tx.select({ id: storyAssetImages.id }).from(storyAssetImages).where(and(
      eq(storyAssetImages.variantId, variantId), isNull(storyAssetImages.deletedAt)))
      .orderBy(asc(storyAssetImages.sortOrder), asc(storyAssetImages.id)).limit(1)
    if (replacement) await tx.update(storyAssetImages).set({ isPrimary: true, isAutoManaged: false, updatedAt: timestamp })
      .where(eq(storyAssetImages.id, replacement.id))
  }

  async softDeleteImage(input: { accountId: string; imageId: string; storyAssetId: string; timestamp: string }) {
    return this.db.transaction(async tx => {
      const [asset] = await tx.select({ id: storyAssets.id }).from(storyAssets).where(and(eq(storyAssets.id, input.storyAssetId),
        eq(storyAssets.accountId, input.accountId), isNull(storyAssets.deletedAt))).for('update')
      if (!asset) return false
      const [image] = await tx.select().from(storyAssetImages).where(and(eq(storyAssetImages.id, input.imageId),
        eq(storyAssetImages.storyAssetId, input.storyAssetId), eq(storyAssetImages.accountId, input.accountId), isNull(storyAssetImages.deletedAt)))
      if (!image) return false
      if (image.isPrimary) await tx.update(storyAssetVariants).set({ primarySelectionMode: 'manual',
        primarySelectionVersion: sql`${storyAssetVariants.primarySelectionVersion} + 1` }).where(and(
        eq(storyAssetVariants.id, image.variantId), eq(storyAssetVariants.accountId, input.accountId)))
      await tx.update(storyAssetImages).set({ deletedAt: toDate(input.timestamp), updatedAt: toDate(input.timestamp) }).where(eq(storyAssetImages.id, image.id))
      if (image.isPrimary) await this.chooseReplacement(tx, image.variantId, toDate(input.timestamp))
      return true
    })
  }

  async softDeleteVoice(input: { accountId: string; storyAssetId: string; timestamp: string; voiceId: string }) {
    const timestamp = toDate(input.timestamp)
    const rows = await this.db.update(storyAssetVoices)
      .set({ deletedAt: timestamp, updatedAt: timestamp })
      .where(and(
        eq(storyAssetVoices.accountId, input.accountId),
        eq(storyAssetVoices.storyAssetId, input.storyAssetId),
        eq(storyAssetVoices.id, input.voiceId),
        isNull(storyAssetVoices.deletedAt),
      ))
      .returning({ id: storyAssetVoices.id })
    return rows.length > 0
  }

  async updateAsset(input: UpdateStoryAssetRecordInput) {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.update(storyAssets)
      .set({
        ...(input.aliases !== undefined ? { aliases: input.aliases } : {}),
        ...(input.attributes ? { attributes: input.attributes } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.name ? { name: input.name } : {}),
        ...(input.productionRecipe !== undefined ? { productionRecipe: input.productionRecipe } : {}),
        updatedAt: timestamp,
      })
      .where(and(eq(storyAssets.accountId, input.accountId), eq(storyAssets.id, input.assetId), isNull(storyAssets.deletedAt)))
      .returning()
    if (!row) {
      return undefined
    }
    const relations = await this.loadRelations([row.id])
    return storyAssetFromRow(row, relations.images.get(row.id) ?? [], relations.voices.get(row.id) ?? [], relations.variants.get(row.id) ?? [])
  }

  async updateImage(input: UpdateStoryAssetImageRecordInput) {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async tx => {
      const [asset] = await tx.select({ id: storyAssets.id }).from(storyAssets).where(and(
        eq(storyAssets.id, input.storyAssetId), eq(storyAssets.accountId, input.accountId), isNull(storyAssets.deletedAt))).for('update')
      if (!asset) return undefined
      const [image] = await tx.select().from(storyAssetImages).where(and(eq(storyAssetImages.id, input.imageId),
        eq(storyAssetImages.accountId, input.accountId), eq(storyAssetImages.storyAssetId, input.storyAssetId), isNull(storyAssetImages.deletedAt)))
      if (!image) return undefined
      if (input.expectedVariantId && input.expectedVariantId !== image.variantId) return undefined
      const targetId = input.variantId ?? image.variantId
      const moving = targetId !== image.variantId
      if (moving) {
        const [target] = await tx.select({ id: storyAssetVariants.id }).from(storyAssetVariants).where(and(
          eq(storyAssetVariants.id, targetId), eq(storyAssetVariants.storyAssetId, input.storyAssetId),
          isNull(storyAssetVariants.deletedAt))).for('update')
        if (!target) return undefined
      }
      let primary = input.isPrimary ?? image.isPrimary
      if (moving && image.isPrimary && input.isPrimary === undefined) {
        const [other] = await tx.select({ id: storyAssetImages.id }).from(storyAssetImages).where(and(
          eq(storyAssetImages.variantId, targetId), eq(storyAssetImages.isPrimary, true), isNull(storyAssetImages.deletedAt)))
        primary = !other
      }
      const changed = new Set<string>()
      if (image.isPrimary && (moving || !primary || input.profile !== undefined)) changed.add(image.variantId)
      if (primary && (moving || input.isPrimary === true)) changed.add(targetId)
      if (changed.size) await tx.update(storyAssetVariants).set({ primarySelectionMode: 'manual',
        primarySelectionVersion: sql`${storyAssetVariants.primarySelectionVersion} + 1` })
        .where(inArray(storyAssetVariants.id, [...changed]))
      if (primary && (moving || !image.isPrimary)) await tx.update(storyAssetImages).set({ isPrimary: false, updatedAt: timestamp })
        .where(and(eq(storyAssetImages.variantId, targetId), eq(storyAssetImages.isPrimary, true), isNull(storyAssetImages.deletedAt)))
      const [row] = await tx.update(storyAssetImages).set({
        isAutoManaged: false, isPrimary: primary,
        ...(input.profile !== undefined ? { profile: input.profile } : {}),
        ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
        ...(input.variantId ? { variantId: input.variantId } : {}), updatedAt: timestamp,
      }).where(eq(storyAssetImages.id, image.id)).returning()
      if (moving && image.isPrimary) await this.chooseReplacement(tx, image.variantId, timestamp)
      return row ? storyAssetImageFromRow(row) : undefined
    })
  }

  async updateVoice(input: UpdateStoryAssetVoiceRecordInput) {
    const timestamp = toDate(input.timestamp)
    const [row] = await this.db.update(storyAssetVoices)
      .set({
        ...(input.isPrimary !== undefined ? { isPrimary: input.isPrimary } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        updatedAt: timestamp,
      })
      .where(and(
        eq(storyAssetVoices.accountId, input.accountId),
        eq(storyAssetVoices.storyAssetId, input.storyAssetId),
        eq(storyAssetVoices.id, input.voiceId),
        isNull(storyAssetVoices.deletedAt),
      ))
      .returning()
    return row ? storyAssetVoiceFromRow(row) : undefined
  }

  async softDeleteVariant(input: { accountId: string; storyAssetId: string; timestamp: string; variantId: string }) {
    const timestamp = toDate(input.timestamp)
    const rows = await this.db.transaction(async (tx) => {
      const [variant] = await tx.select({ inheritsFromVariantId: storyAssetVariants.inheritsFromVariantId })
        .from(storyAssetVariants)
        .where(and(
          eq(storyAssetVariants.accountId, input.accountId),
          eq(storyAssetVariants.storyAssetId, input.storyAssetId),
          eq(storyAssetVariants.id, input.variantId),
          isNull(storyAssetVariants.deletedAt),
        ))
        .limit(1)
      if (!variant) return []
      await tx.update(episodeAssets)
        .set({
          // A state deletion removes its usages, not the other states used by this episode.
          usages: sql`(select coalesce(jsonb_agg(entry order by ordinal), '[]'::jsonb)
            from jsonb_array_elements(coalesce(${episodeAssets.usages}, '[]'::jsonb)) with ordinality as entries(entry, ordinal)
            where entry->>'variantId' is distinct from ${input.variantId})`,
          updatedAt: timestamp,
        })
        .where(and(
          eq(episodeAssets.accountId, input.accountId),
          eq(episodeAssets.storyAssetId, input.storyAssetId),
          sql`${episodeAssets.usages} @> ${JSON.stringify([{ variantId: input.variantId }])}::jsonb`,
        ))
      await tx.update(storyAssetVariants)
        .set({ inheritsFromVariantId: variant.inheritsFromVariantId, updatedAt: timestamp })
        .where(and(
          eq(storyAssetVariants.accountId, input.accountId),
          eq(storyAssetVariants.storyAssetId, input.storyAssetId),
          eq(storyAssetVariants.inheritsFromVariantId, input.variantId),
          isNull(storyAssetVariants.deletedAt),
        ))
      await tx.update(storyAssetImages)
        .set({ deletedAt: timestamp, updatedAt: timestamp })
        .where(and(
          eq(storyAssetImages.accountId, input.accountId),
          eq(storyAssetImages.storyAssetId, input.storyAssetId),
          eq(storyAssetImages.variantId, input.variantId),
          isNull(storyAssetImages.deletedAt),
        ))
      return tx.update(storyAssetVariants)
        .set({ deletedAt: timestamp, updatedAt: timestamp })
        .where(and(
          eq(storyAssetVariants.accountId, input.accountId),
          eq(storyAssetVariants.storyAssetId, input.storyAssetId),
          eq(storyAssetVariants.id, input.variantId),
          isNull(storyAssetVariants.deletedAt),
        ))
        .returning({ id: storyAssetVariants.id })
    })
    return rows.length > 0
  }

  async updateVariant(input: UpdateStoryAssetVariantRecordInput) {
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      if (input.isDefault === true) {
        await tx.update(storyAssetVariants)
          .set({ isDefault: false, updatedAt: timestamp })
          .where(and(
            eq(storyAssetVariants.accountId, input.accountId),
            eq(storyAssetVariants.storyAssetId, input.storyAssetId),
            eq(storyAssetVariants.isDefault, true),
            isNull(storyAssetVariants.deletedAt),
          ))
      }
      const [row] = await tx.update(storyAssetVariants)
        .set({
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.inheritsFromVariantId !== undefined
            ? { inheritsFromVariantId: input.inheritsFromVariantId }
            : {}),
          ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
          ...(input.productionRecipe !== undefined ? { productionRecipe: input.productionRecipe } : {}),
          ...(input.productionContext !== undefined ? { productionContext: input.productionContext } : {}),
          ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
          ...(input.title !== undefined ? { title: input.title } : {}),
          updatedAt: timestamp,
        })
        .where(and(
          eq(storyAssetVariants.accountId, input.accountId),
          eq(storyAssetVariants.storyAssetId, input.storyAssetId),
          eq(storyAssetVariants.id, input.variantId),
          isNull(storyAssetVariants.deletedAt),
        ))
        .returning()
      return row ? storyAssetVariantFromRow(row) : undefined
    })
  }

  private async loadRelations(assetIds: string[], coversOnly = false): Promise<{
    counts: Map<string, number>
    images: Map<string, ReturnType<typeof storyAssetImageFromRow>[]>
    variants: Map<string, ReturnType<typeof storyAssetVariantFromRow>[]>
    voices: Map<string, ReturnType<typeof storyAssetVoiceFromRow>[]>
  }> {
    if (assetIds.length === 0) {
      return { counts: new Map(), images: new Map(), variants: new Map(), voices: new Map() }
    }
    // Match the cards' fallback (primary, then first by sort order). Keep full
    // libraries for editing, explicit image references and shot compilation.
    const i = storyAssetImages
    const active = and(inArray(i.storyAssetId, assetIds), isNull(i.deletedAt))
    const covers = this.db.selectDistinctOn([i.storyAssetId, i.variantId], { id: i.id }).from(i)
      .where(active).orderBy(i.storyAssetId, i.variantId, desc(i.isPrimary), i.sortOrder, i.id)
    const [imageRows, variantRows, voiceRows, counts] = await Promise.all([
      // The file's origin says whether a picture is the person's own upload (see StoryAssetImage.supplied).
      this.db.select({ image: storyAssetImages, origin: mediaObjects.origin })
        .from(storyAssetImages)
        .leftJoin(mediaObjects, eq(mediaObjects.id, storyAssetImages.mediaObjectId))
        .where(coversOnly ? inArray(i.id, covers) : active)
        .orderBy(asc(storyAssetImages.storyAssetId), asc(storyAssetImages.sortOrder), asc(storyAssetImages.id)),
      this.db.select()
        .from(storyAssetVariants)
        .where(and(inArray(storyAssetVariants.storyAssetId, assetIds), isNull(storyAssetVariants.deletedAt)))
        .orderBy(asc(storyAssetVariants.storyAssetId), asc(storyAssetVariants.sortOrder), asc(storyAssetVariants.id)),
      this.db.select()
        .from(storyAssetVoices)
        .where(and(inArray(storyAssetVoices.storyAssetId, assetIds), isNull(storyAssetVoices.deletedAt)))
        .orderBy(asc(storyAssetVoices.storyAssetId), asc(storyAssetVoices.id)),
      coversOnly ? this.db.select({ id: i.storyAssetId, count: sql<number>`count(*)::int` }).from(i)
        .where(active).groupBy(i.storyAssetId) : [],
    ])
    return {
      counts: new Map(counts.map(row => [row.id, row.count])),
      images: this.groupImages(imageRows),
      variants: this.groupVariants(variantRows),
      voices: this.groupVoices(voiceRows),
    }
  }

  private groupVariants(rows: StoryAssetVariantRow[]) {
    const grouped = new Map<string, ReturnType<typeof storyAssetVariantFromRow>[]>()
    for (const row of rows) {
      const current = grouped.get(row.storyAssetId) ?? []
      current.push(storyAssetVariantFromRow(row))
      grouped.set(row.storyAssetId, current)
    }
    return grouped
  }

  private groupImages(rows: Array<{ image: StoryAssetImageRow; origin: string | null }>) {
    const grouped = new Map<string, ReturnType<typeof storyAssetImageFromRow>[]>()
    for (const { image, origin } of rows) {
      const current = grouped.get(image.storyAssetId) ?? []
      current.push(storyAssetImageFromRow(image, origin))
      grouped.set(image.storyAssetId, current)
    }
    return grouped
  }

  private groupVoices(rows: StoryAssetVoiceRow[]) {
    const grouped = new Map<string, ReturnType<typeof storyAssetVoiceFromRow>[]>()
    for (const row of rows) {
      const current = grouped.get(row.storyAssetId) ?? []
      current.push(storyAssetVoiceFromRow(row))
      grouped.set(row.storyAssetId, current)
    }
    return grouped
  }
}
