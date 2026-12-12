import { describe, expect, test } from 'bun:test'
import { assetReferenceRevision, assetReferenceRequirements, imageMatchesAssetReference } from '@mina/contracts/modules/story-assets'
import type { StoryAsset } from '@mina/contracts/modules/story-assets'

import { FakeProjectRepository } from '../../test/doubles/projects/fake-project.repository'
import { FakeStoryAssetsRepository } from '../../test/doubles/story-assets/fake-story-assets.repository'
import { FakeWorkflowDefinitionRepository } from '../../test/doubles/workflows/fake-workflow-definition.repository'
import { createMediaObjectTestScenario } from '../../test/scenarios/media-object-scenario'
import type { StoryAssetsRepository } from './story-assets.repository'
import { StoryAssetsService } from './story-assets.service'

const timestamp = '2026-09-01T00:00:00.000Z'

const createServiceScenario = () => {
  const repository = new FakeStoryAssetsRepository()
  const workflowDefinitions = new FakeWorkflowDefinitionRepository()
  const projects = new FakeProjectRepository(workflowDefinitions)
  const mediaScenario = createMediaObjectTestScenario()
  return {
    projects,
    repository,
    service: new StoryAssetsService(repository, mediaScenario.service, projects, workflowDefinitions),
  }
}

const seedAsset = (
  repository: FakeStoryAssetsRepository,
  input: { aliases?: string[]; id: string; name: string; refKey: `char_${string}` },
) => repository.createAsset({
  accountId: 'account_1',
  aliases: input.aliases ?? [],
  assetType: 'character',
  createdByUserId: 'user_1',
  defaultVariant: {
    id: `${input.id}_base`,
    refKey: `var_${input.refKey.slice('char_'.length)}-base`,
    stateKey: 'base',
    title: '默认造型',
  },
  id: input.id,
  name: input.name,
  refKey: input.refKey,
  scope: { id: 'project_1', type: 'project' },
  timestamp,
})

class StaleFirstReadStoryAssetsRepository implements StoryAssetsRepository {
  #findAssetByIdCalls = 0

  constructor(private readonly delegate: FakeStoryAssetsRepository) {}

  createAsset: StoryAssetsRepository['createAsset'] = (input) => this.delegate.createAsset(input)
  createImage: StoryAssetsRepository['createImage'] = (input) => this.delegate.createImage(input)
  createVoice: StoryAssetsRepository['createVoice'] = (input) => this.delegate.createVoice(input)
  createVariant: StoryAssetsRepository['createVariant'] = (input) => this.delegate.createVariant(input)
  findAssetByRefKey: StoryAssetsRepository['findAssetByRefKey'] = (input) => this.delegate.findAssetByRefKey(input)
  findAssetByVariantId: StoryAssetsRepository['findAssetByVariantId'] = (accountId, variantId) =>
    this.delegate.findAssetByVariantId(accountId, variantId)
  hydrateAssets: StoryAssetsRepository['hydrateAssets'] = (input) => this.delegate.hydrateAssets(input)
  listAssetIdentities: StoryAssetsRepository['listAssetIdentities'] = (input) => this.delegate.listAssetIdentities(input)
  listAssetSummaries: StoryAssetsRepository['listAssetSummaries'] = (input) => this.delegate.listAssetSummaries(input)
  listAssets: StoryAssetsRepository['listAssets'] = (input) => this.delegate.listAssets(input)
  mergeAssetInto: StoryAssetsRepository['mergeAssetInto'] = (input) => this.delegate.mergeAssetInto(input)
  moveAssetScope: StoryAssetsRepository['moveAssetScope'] = (input) => this.delegate.moveAssetScope(input)
  nextNumericRefOrdinal: StoryAssetsRepository['nextNumericRefOrdinal'] = (input) => this.delegate.nextNumericRefOrdinal(input)
  setPrimaryImage: StoryAssetsRepository['setPrimaryImage'] = (input) => this.delegate.setPrimaryImage(input)
  setPrimaryVoice: StoryAssetsRepository['setPrimaryVoice'] = (input) => this.delegate.setPrimaryVoice(input)
  softDeleteAsset: StoryAssetsRepository['softDeleteAsset'] = (input) => this.delegate.softDeleteAsset(input)
  softDeleteImage: StoryAssetsRepository['softDeleteImage'] = (input) => this.delegate.softDeleteImage(input)
  softDeleteVoice: StoryAssetsRepository['softDeleteVoice'] = (input) => this.delegate.softDeleteVoice(input)
  softDeleteVariant: StoryAssetsRepository['softDeleteVariant'] = (input) => this.delegate.softDeleteVariant(input)
  updateAsset: StoryAssetsRepository['updateAsset'] = (input) => this.delegate.updateAsset(input)
  updateImage: StoryAssetsRepository['updateImage'] = (input) => this.delegate.updateImage(input)
  updateVoice: StoryAssetsRepository['updateVoice'] = (input) => this.delegate.updateVoice(input)
  updateVariant: StoryAssetsRepository['updateVariant'] = (input) => this.delegate.updateVariant(input)

  async findAssetById(accountId: string, assetId: string): Promise<StoryAsset | undefined> {
    this.#findAssetByIdCalls += 1
    const asset = await this.delegate.findAssetById(accountId, assetId)
    return asset && this.#findAssetByIdCalls === 1
      ? { ...asset, voices: [] }
      : asset
  }
}

class CountingStoryAssetsRepository extends FakeStoryAssetsRepository {
  findAssetByRefKeyCalls = 0
  listAssetIdentitiesCalls = 0
  nextNumericRefOrdinalCalls = 0

  override async findAssetByRefKey(input: Parameters<StoryAssetsRepository['findAssetByRefKey']>[0]) {
    this.findAssetByRefKeyCalls += 1
    return super.findAssetByRefKey(input)
  }

  override async listAssetIdentities(input: Parameters<StoryAssetsRepository['listAssetIdentities']>[0]) {
    this.listAssetIdentitiesCalls += 1
    return super.listAssetIdentities(input)
  }

  override async nextNumericRefOrdinal(input: Parameters<StoryAssetsRepository['nextNumericRefOrdinal']>[0]) {
    this.nextNumericRefOrdinalCalls += 1
    return super.nextNumericRefOrdinal(input)
  }
}

class ConstraintFailureRepository extends FakeStoryAssetsRepository {
  attempts = 0

  constructor(private readonly constraint: string) {
    super()
  }

  override async createAsset(): Promise<never> {
    this.attempts += 1
    throw Object.assign(new Error(`duplicate key violates ${this.constraint}`), {
      code: '23505',
      constraint: this.constraint,
    })
  }
}

describe('StoryAssetsService', () => {
  test('treats duplicate voice media inserts as idempotent after a concurrent unique conflict', async () => {
    const baseRepository = new FakeStoryAssetsRepository()
    const repository = new StaleFirstReadStoryAssetsRepository(baseRepository)
    const workflowDefinitions = new FakeWorkflowDefinitionRepository()
    const projects = new FakeProjectRepository(workflowDefinitions)
    const mediaScenario = createMediaObjectTestScenario()
    const service = new StoryAssetsService(repository, mediaScenario.service, projects, workflowDefinitions)
    const timestamp = new Date().toISOString()
    const asset = await baseRepository.createAsset({
      accountId: 'account_1',
      assetType: 'character',
      createdByUserId: 'user_1',
      defaultVariant: {
        id: 'story_asset_variant_1',
        refKey: 'var_li-hua-base',
        stateKey: 'base',
        title: '默认造型',
      },
      id: 'story_asset_1',
      name: 'Li Hua',
      refKey: 'char_li-hua',
      scope: { id: 'project_1', type: 'project' },
      timestamp,
    })
    const media = await mediaScenario.service.createFromBuffer({
      accountId: 'account_1',
      body: new TextEncoder().encode('voice-bytes'),
      kind: 'audio',
      mimeType: 'audio/mpeg',
      origin: 'user_upload',
      purpose: 'story_asset',
      retention: 'library',
    })
    const existingVoice = await baseRepository.createVoice({
      accountId: 'account_1',
      id: 'story_asset_voice_existing',
      isPrimary: true,
      mediaObjectId: media.id,
      note: 'Existing voice',
      refKey: 'voice_existing',
      storyAssetId: asset.id,
      timestamp,
    })

    const result = await service.bindVoice('account_1', asset.id, {
      isPrimary: true,
      mediaObjectId: media.id,
      note: 'Concurrent retry',
    })

    expect(result.voices).toHaveLength(1)
    expect(result.voices[0]?.id).toBe(existingVoice.id)
  })

  test('allocates stable numeric refs for non-Latin names and reserves aliases as identity keys', async () => {
    const { projects, service } = createServiceScenario()
    await projects.create({
      accountId: 'account_1',
      id: 'project_1',
      name: '宫廷故事',
      timestamp,
      workflowIds: [],
    })

    const queen = await service.createAsset('account_1', 'user_1', { id: 'project_1', type: 'project' }, {
      aliases: ['皇后', '娘娘'],
      assetType: 'character',
      attributes: {},
      description: '清瘦成年女性，凤眼，左眉尾小痣。',
      name: '容黛',
    })
    const doctor = await service.createAsset('account_1', 'user_1', { id: 'project_1', type: 'project' }, {
      aliases: [],
      assetType: 'character',
      attributes: {},
      name: '医生',
    })

    expect(queen.refKey).toBe('char_1')
    expect(queen.variants[0]?.refKey).toBe('var_char-1-base')
    expect(doctor.refKey).toBe('char_2')
    const renamed = await service.updateAsset('account_1', queen.id, { name: '温清澜' })
    expect(renamed.refKey).toBe('char_1')
    expect(renamed.aliases).toEqual(['皇后', '娘娘', '容黛'])
    await expect(service.createAsset('account_1', 'user_1', { id: 'project_1', type: 'project' }, {
      aliases: [],
      assetType: 'character',
      attributes: {},
      name: '娘娘',
    })).rejects.toMatchObject({ code: 'STORY_ASSET_IDENTITY_CONFLICT', status: 409 })
  })

  test('a look the author rewrites is no longer marked as assumed by the extraction', async () => {
    const { projects, service } = createServiceScenario()
    await projects.create({ accountId: 'account_1', id: 'project_1', name: 'project_1', timestamp, workflowIds: [] })
    const created = await service.createAsset('account_1', 'user_1', { id: 'project_1', type: 'project' }, { aliases: [], assetType: 'character', attributes: {}, name: '小王子' })
    const variantId = created.variants[0]!.id
    const marked = await service.updateVariant('account_1', variantId, { description: '米白亚麻衬衫', productionContext: { assumed: '年龄与服装为推断' } })
    expect(marked.variants[0]?.productionContext?.assumed).toBe('年龄与服装为推断')
    // Saving the same words changes nothing; other fields keep the mark too.
    expect((await service.updateVariant('account_1', variantId, { description: '米白亚麻衬衫' })).variants[0]?.productionContext?.assumed).toBe('年龄与服装为推断')
    expect((await service.updateVariant('account_1', variantId, { title: '默认' })).variants[0]?.productionContext?.assumed).toBe('年龄与服装为推断')
    const rewritten = await service.updateVariant('account_1', variantId, { description: '披风与黄色围巾' })
    expect(rewritten.variants[0]?.productionContext?.assumed).toBe('')
  })

  test('state refs are short, readable and unique within each asset scope', async () => {
    const { projects, service } = createServiceScenario()
    for (const projectId of ['project_1', 'project_2']) {
      await projects.create({
        accountId: 'account_1',
        id: projectId,
        name: projectId,
        timestamp,
        workflowIds: [],
      })
    }

    const assets = []
    for (const projectId of ['project_1', 'project_2']) {
      for (const [assetType, name] of [
        ['character', '角色'],
        ['scene', '场景'],
        ['prop', '道具'],
      ] as const) {
        assets.push(await service.createAsset('account_1', 'user_1', { id: projectId, type: 'project' }, {
          aliases: [],
          assetType,
          attributes: {},
          name,
        }))
      }
    }

    const refs = assets.map((asset) => asset.variants[0]?.refKey)
    // Each project resolves refs among its own assets only, so both may say var_char-1-base.
    expect(refs).toEqual(['var_char-1-base', 'var_scene-1-base', 'var_prop-1-base', 'var_char-1-base', 'var_scene-1-base', 'var_prop-1-base'])
    expect(assets.filter((asset) => asset.assetType === 'character').map((asset) => asset.refKey))
      .toEqual(['char_1', 'char_1'])
    const character = await service.createVariant('account_1', assets[0]!.id, { stateKey: 'storm-soaked', title: '湿透' })
    expect(character.variants.map(variant => variant.refKey)).toEqual(['var_char-1-base', 'var_char-1-storm-soaked'])
  })

  test('a spelling collision between two assets of one scope gets a suffix', async () => {
    const { projects, service } = createServiceScenario()
    await projects.create({ accountId: 'account_1', id: 'project_1', name: 'project_1', timestamp, workflowIds: [] })
    const scope = { id: 'project_1', type: 'project' } as const
    const li = await service.createAsset('account_1', 'user_1', scope, { aliases: [], assetType: 'character', attributes: {}, name: 'li' })
    const liHua = await service.createAsset('account_1', 'user_1', scope, { aliases: [], assetType: 'character', attributes: {}, name: 'li hua' })
    expect(liHua.variants[0]?.refKey).toBe('var_char-li-hua-base')
    const collided = await service.createVariant('account_1', li.id, { stateKey: 'hua-base', title: '另一状态' })
    expect(collided.variants.map(variant => variant.refKey)).toEqual(['var_char-li-base', 'var_char-li-hua-base-2'])
  })

  test('maps the actual unique constraint instead of collapsing every conflict to the asset ref error', async () => {
    const createFailureService = async (constraint: string) => {
      const repository = new ConstraintFailureRepository(constraint)
      const workflowDefinitions = new FakeWorkflowDefinitionRepository()
      const projects = new FakeProjectRepository(workflowDefinitions)
      const mediaScenario = createMediaObjectTestScenario()
      await projects.create({
        accountId: 'account_1',
        id: 'project_1',
        name: 'Project',
        timestamp,
        workflowIds: [],
      })
      const service = new StoryAssetsService(repository, mediaScenario.service, projects, workflowDefinitions)
      const result = service.createAsset('account_1', 'user_1', { id: 'project_1', type: 'project' }, {
        aliases: [],
        assetType: 'character',
        attributes: {},
        name: '角色',
      })
      return { repository, result }
    }

    const assetRef = await createFailureService('story_assets_scope_ref_key_uidx')
    await expect(assetRef.result).rejects.toMatchObject({ code: 'STORY_ASSET_REF_CONFLICT' })
    expect(assetRef.repository.attempts).toBe(5)

    const state = await createFailureService('story_asset_variants_asset_state_uidx')
    await expect(state.result).rejects.toMatchObject({ code: 'STORY_ASSET_VARIANT_STATE_CONFLICT' })
    expect(state.repository.attempts).toBe(1)

    const defaultVariant = await createFailureService('story_asset_variants_asset_default_uidx')
    await expect(defaultVariant.result).rejects.toMatchObject({ code: 'STORY_ASSET_DEFAULT_VARIANT_CONFLICT' })
    expect(defaultVariant.repository.attempts).toBe(1)

    const unknown = await createFailureService('story_asset_links_source_target_uidx')
    await expect(unknown.result).rejects.toMatchObject({ code: 'STORY_ASSET_UNIQUE_CONFLICT' })
    expect(unknown.repository.attempts).toBe(1)
  })

  test('allocates a batch of non-Latin refs without probing every prior ref or reloading identities', async () => {
    const repository = new CountingStoryAssetsRepository()
    const workflowDefinitions = new FakeWorkflowDefinitionRepository()
    const projects = new FakeProjectRepository(workflowDefinitions)
    const mediaScenario = createMediaObjectTestScenario()
    const service = new StoryAssetsService(repository, mediaScenario.service, projects, workflowDefinitions)
    await projects.create({
      accountId: 'account_1',
      id: 'project_1',
      name: '大项目',
      timestamp,
      workflowIds: [],
    })
    await seedAsset(repository, { id: 'asset_1', name: '已有角色一', refKey: 'char_1' })
    await seedAsset(repository, { id: 'asset_400', name: '已有角色四百', refKey: 'char_400' })

    const outcome = await service.applyCurationOperations({
      accountId: 'account_1',
      operations: [
        { assetType: 'character', name: '容黛', op: 'create_asset' },
        { assetType: 'character', name: '温清澜', op: 'create_asset' },
        { assetType: 'character', name: '霍美嫁', op: 'create_asset' },
      ],
      scope: { id: 'project_1', type: 'project' },
      uploads: [],
      userId: 'user_1',
    })

    expect(outcome.rejected).toEqual([])
    expect(outcome.applied.map((item) => item.assetRef)).toEqual(['char_401', 'char_402', 'char_403'])
    expect(repository.listAssetIdentitiesCalls).toBe(1)
    expect(repository.nextNumericRefOrdinalCalls).toBe(3)
    expect(repository.findAssetByRefKeyCalls).toBe(0)
  })

  test('merges a split identity with variants, images, voices, aliases, and ref rewrites', async () => {
    const { projects, repository, service } = createServiceScenario()
    await projects.create({
      accountId: 'account_1',
      id: 'project_1',
      name: '宫廷故事',
      timestamp,
      workflowIds: [],
    })
    const target = await seedAsset(repository, {
      aliases: ['皇后'],
      id: 'asset_rongdai',
      name: '容黛',
      refKey: 'char_1',
    })
    const source = await seedAsset(repository, {
      aliases: ['温医生'],
      id: 'asset_wenqinglan',
      name: '温清澜',
      refKey: 'char_2',
    })
    const modern = await repository.createVariant({
      accountId: 'account_1',
      description: '现代都市日常便装。',
      id: 'variant_modern',
      inheritsFromVariantId: source.variants[0]!.id,
      isDefault: false,
      refKey: 'var_2-modern',
      sortOrder: 1,
      stateKey: 'modern',
      storyAssetId: source.id,
      timestamp,
      title: '现代便装',
    })
    await repository.createImage({
      accountId: 'account_1',
      id: 'image_modern',
      isPrimary: true,
      mediaObjectId: 'media_modern',
      refKey: 'img_modern',
      sortOrder: 0,
      storyAssetId: source.id,
      timestamp,
      variantId: modern.id,
    })
    await repository.createVoice({
      accountId: 'account_1',
      id: 'voice_modern',
      isPrimary: true,
      mediaObjectId: 'media_voice',
      refKey: 'voice_modern',
      storyAssetId: source.id,
      timestamp,
    })

    const merged = await service.mergeAssets('account_1', target.id, source.id)

    expect(merged.item.aliases).toEqual(['皇后', '温清澜', '温医生'])
    expect(merged.item.variants.map((variant) => variant.stateKey)).toEqual(['base', 'modern'])
    expect(merged.item.variants.find((variant) => variant.stateKey === 'modern')?.refKey).toBe('var_1-modern')
    expect(merged.item.images).toHaveLength(1)
    expect(merged.item.images[0]).toMatchObject({ storyAssetId: target.id, variantId: modern.id })
    expect(merged.item.voices[0]).toMatchObject({ storyAssetId: target.id })
    expect(merged.refRewrites).toContainEqual({ fromRefKey: 'char_2', toRefKey: 'char_1' })
    expect(merged.refRewrites).toContainEqual({ fromRefKey: 'var_2-modern', toRefKey: 'var_1-modern' })
    expect(await repository.findAssetById('account_1', source.id)).toBeUndefined()

    // The merged-away key stays retired: storyboards written before the
    // merge still say @char_2, and handing that key to somebody else
    // would make those refs resolve to the wrong character.
    const next = await service.createAsset('account_1', 'user_1', { id: 'project_1', type: 'project' }, {
      aliases: [],
      assetType: 'character',
      attributes: {},
      name: '御医',
    })
    expect(next.refKey).toBe('char_3')
  })

  test('keeps a merged identity own default look as its own state instead of folding two costumes together', async () => {
    const { repository, service } = createServiceScenario()
    const target = await seedAsset(repository, { id: 'asset_rongdai', name: '容黛', refKey: 'char_1' })
    const source = await seedAsset(repository, { id: 'asset_wenqinglan', name: '温清澜', refKey: 'char_2' })
    await repository.createImage({
      accountId: 'account_1',
      id: 'image_ancient',
      isPrimary: true,
      mediaObjectId: 'media_ancient',
      refKey: 'img_ancient',
      sortOrder: 0,
      storyAssetId: target.id,
      timestamp,
      variantId: target.variants[0]!.id,
    })
    await repository.createImage({
      accountId: 'account_1',
      id: 'image_modern',
      isPrimary: true,
      mediaObjectId: 'media_modern',
      refKey: 'img_modern',
      sortOrder: 0,
      storyAssetId: source.id,
      timestamp,
      variantId: source.variants[0]!.id,
    })

    const merged = await service.mergeAssets('account_1', target.id, source.id)

    const migrated = merged.item.variants.find((variant) => variant.stateKey === 'merged-2')
    expect(merged.item.variants.map((variant) => variant.stateKey)).toEqual(['base', 'merged-2'])
    expect(migrated).toMatchObject({
      inheritsFromVariantId: target.variants[0]!.id,
      isDefault: false,
      refKey: 'var_1-merged-2',
      title: '温清澜',
    })
    expect(merged.refRewrites).toContainEqual({ fromRefKey: 'var_2-base', toRefKey: 'var_1-merged-2' })
    // Each look keeps its own primary, which is what the selection
    // ladder reads: the episode bound to this state gets this costume.
    expect(merged.item.images.filter((image) => image.variantId === migrated?.id))
      .toMatchObject([{ isPrimary: true, mediaObjectId: 'media_modern' }])
    expect(merged.item.images.filter((image) => image.variantId === target.variants[0]!.id))
      .toMatchObject([{ isPrimary: true, mediaObjectId: 'media_ancient' }])
  })

  test('deleting a non-default variant clears its images and reparents inheritors', async () => {
    const { repository, service } = createServiceScenario()
    const storyAsset = await seedAsset(repository, { id: 'asset_hero', name: 'Hero', refKey: 'char_hero' })
    const wet = await repository.createVariant({
      accountId: 'account_1',
      id: 'variant_wet',
      inheritsFromVariantId: storyAsset.variants[0]!.id,
      isDefault: false,
      refKey: 'var_hero-wet',
      sortOrder: 1,
      stateKey: 'wet',
      storyAssetId: storyAsset.id,
      timestamp,
      title: 'Wet',
    })
    const storm = await repository.createVariant({
      accountId: 'account_1',
      id: 'variant_storm',
      inheritsFromVariantId: wet.id,
      isDefault: false,
      refKey: 'var_hero-storm',
      sortOrder: 2,
      stateKey: 'storm',
      storyAssetId: storyAsset.id,
      timestamp,
      title: 'Storm',
    })
    await repository.createImage({
      accountId: 'account_1',
      id: 'image_wet',
      isPrimary: true,
      mediaObjectId: 'media_wet',
      refKey: 'img_wet',
      sortOrder: 0,
      storyAssetId: storyAsset.id,
      timestamp,
      variantId: wet.id,
    })

    await service.deleteVariant('account_1', wet.id)
    const updated = await service.getAsset('account_1', storyAsset.id)

    expect(updated.variants.map((variant) => variant.id)).toEqual([storyAsset.variants[0]!.id, storm.id])
    expect(updated.variants.find((variant) => variant.id === storm.id)?.inheritsFromVariantId)
      .toBe(storyAsset.variants[0]!.id)
    expect(updated.images).toEqual([])
  })

  test('moves an existing image between state variants without regenerating it', async () => {
    const { repository, service } = createServiceScenario()
    const asset = await seedAsset(repository, { id: 'asset_hero', name: '容黛', refKey: 'char_1' })
    const base = asset.variants[0]!
    const modern = await repository.createVariant({
      accountId: 'account_1',
      description: '现代都市日常便装。',
      id: 'variant_modern',
      inheritsFromVariantId: base.id,
      isDefault: false,
      refKey: 'var_1-modern',
      sortOrder: 1,
      stateKey: 'modern',
      storyAssetId: asset.id,
      timestamp,
      title: '现代便装',
    })
    const misplaced = await repository.createImage({
      accountId: 'account_1',
      id: 'image_misplaced',
      profile: { renderKey: 'identity_anchor', sourceRevision: assetReferenceRevision(asset, base, 'identity_anchor'), description: '侧身全景', tags: [] },
      isPrimary: true,
      mediaObjectId: 'media_modern',
      refKey: 'img_misplaced',
      sortOrder: 0,
      storyAssetId: asset.id,
      timestamp,
      variantId: base.id,
    })
    const existingModern = await repository.createImage({
      accountId: 'account_1',
      id: 'image_existing_modern',
      isPrimary: false,
      mediaObjectId: 'media_existing_modern',
      refKey: 'img_existing_modern',
      sortOrder: 1,
      storyAssetId: asset.id,
      timestamp,
      variantId: modern.id,
    })
    await repository.setPrimaryImage({
      accountId: 'account_1',
      imageId: existingModern.id,
      storyAssetId: asset.id,
      timestamp,
      variantId: modern.id,
    })

    const updated = await service.updateImage('account_1', asset.id, misplaced.id, {
      variantId: modern.id,
    })

    expect(updated.images.find((image) => image.id === misplaced.id)).toMatchObject({
      isPrimary: false,
      mediaObjectId: 'media_modern',
      variantId: modern.id,
    })
    expect(updated.images.find((image) => image.id === existingModern.id)?.isPrimary).toBe(true)
    expect(updated.images.some((image) => image.variantId === base.id)).toBe(false)
    const moved = updated.images.find(image => image.id === misplaced.id)!
    expect(moved.profile?.description).toBe('侧身全景')
    expect(moved.profile?.sourceRevision).toBe(assetReferenceRevision(updated, modern, 'identity_anchor'))
    expect(imageMatchesAssetReference(updated, modern, assetReferenceRequirements(updated, modern)[0]!, moved)).toBe(true)
  })

  test('keeps each state production recipe on its own state', async () => {
    const { repository, service } = createServiceScenario()
    const asset = await seedAsset(repository, { id: 'asset_hero', name: '容黛', refKey: 'char_1' })
    const base = asset.variants[0]!
    const hospital = await repository.createVariant({
      accountId: 'account_1',
      description: '脱去宫装，换浅色现代病号服。',
      id: 'variant_hospital',
      inheritsFromVariantId: base.id,
      isDefault: false,
      refKey: 'var_1-hospital',
      sortOrder: 1,
      stateKey: 'hospital-gown',
      storyAssetId: asset.id,
      timestamp,
      title: '现代病号服',
    })
    const draft = {
      kind: 'image_generation' as const,
      model: 'dev-image',
      params: {},
      prompt: '',
      provider: 'dev',
    }

    await service.updateProductionRecipe('account_1', asset.id, {
      referenceMediaObjectIds: [],
      taskDraft: { ...draft, prompt: '容黛宫装转面设定图。' },
    }, base.id)
    const updated = await service.updateProductionRecipe('account_1', asset.id, {
      referenceMediaObjectIds: ['media_base'],
      taskDraft: { ...draft, prompt: '容黛换浅色病号服，保留同一张脸。' },
    }, hospital.id)

    // A second state must not overwrite the first state's form; the
    // workbench card remakes whichever state is selected.
    expect(updated.variants.find((variant) => variant.id === base.id)?.productionRecipe).toMatchObject({
      referenceMediaObjectIds: [],
      taskDraft: { prompt: '容黛宫装转面设定图。' },
    })
    expect(updated.variants.find((variant) => variant.id === hospital.id)?.productionRecipe).toMatchObject({
      referenceMediaObjectIds: ['media_base'],
      taskDraft: { prompt: '容黛换浅色病号服，保留同一张脸。' },
    })
    expect(updated.productionRecipe).toBeUndefined()
  })

  test('rejects a production recipe aimed at a state of another asset', async () => {
    const { repository, service } = createServiceScenario()
    const asset = await seedAsset(repository, { id: 'asset_hero', name: '容黛', refKey: 'char_1' })
    const other = await seedAsset(repository, { id: 'asset_other', name: '霍少霆', refKey: 'char_2' })

    await expect(service.updateProductionRecipe('account_1', asset.id, {
      referenceMediaObjectIds: [],
      taskDraft: {
        kind: 'image_generation',
        model: 'dev-image',
        params: {},
        prompt: 'x',
        provider: 'dev',
      },
    }, other.variants[0]!.id)).rejects.toThrow()
  })

  test('accepts model-driven identity descriptions without keyword-based state rejection', async () => {
    const { repository, service } = createServiceScenario()
    const storyAsset = await seedAsset(repository, { id: 'asset_hero', name: '容黛', refKey: 'char_1' })

    const outcome = await service.applyCurationOperations({
      accountId: 'account_1',
      operations: [{ assetRef: storyAsset.refKey, description: '她换上现代都市日常便装。', op: 'update_description' }],
      scope: storyAsset.scope,
      uploads: [],
    })

    expect(outcome.applied).toHaveLength(1)
    expect(outcome.rejected).toEqual([])
    expect((await service.getAsset('account_1', storyAsset.id)).description).toBe('她换上现代都市日常便装。')
  })

  test('allows damage and dirt terms in prop and scene identity descriptions', async () => {
    const { repository, service } = createServiceScenario()
    const prop = await repository.createAsset({
      accountId: 'account_1',
      assetType: 'prop',
      createdByUserId: 'user_1',
      defaultVariant: { id: 'prop_base', refKey: 'var_broken-sign-base', stateKey: 'base', title: '默认状态' },
      id: 'asset_prop',
      name: '断裂木牌',
      refKey: 'prop_broken-sign',
      scope: { id: 'project_1', type: 'project' },
      timestamp,
    })
    const scene = await repository.createAsset({
      accountId: 'account_1',
      assetType: 'scene',
      createdByUserId: 'user_1',
      defaultVariant: { id: 'scene_base', refKey: 'var_ruined-palace-base', stateKey: 'base', title: '默认状态' },
      id: 'asset_scene',
      name: '坍塌偏殿',
      refKey: 'scene_ruined-palace',
      scope: { id: 'project_1', type: 'project' },
      timestamp,
    })

    const outcome = await service.applyCurationOperations({
      accountId: 'account_1',
      operations: [
        { assetRef: prop.refKey, description: '一块破损、撕裂且沾满泥污的旧木牌。', op: 'update_description' },
        { assetRef: scene.refKey, description: '偏殿长期坍塌破损，墙面覆盖泥污。', op: 'update_description' },
      ],
      scope: prop.scope,
      uploads: [],
    })

    expect(outcome.rejected).toEqual([])
    expect(outcome.applied).toHaveLength(2)
    expect((await service.getAsset('account_1', prop.id)).description).toContain('破损')
    expect((await service.getAsset('account_1', scene.id)).description).toContain('坍塌')
  })

  test('curation deletes an asset or a non-default state; the default state stays', async () => {
    const { repository, service } = createServiceScenario()
    const crowd = await seedAsset(repository, { id: 'asset_crowd', name: '矿工群', refKey: 'char_2' })
    const hero = await seedAsset(repository, { id: 'asset_hero', name: '女主', refKey: 'char_1' })
    const withState = await service.createVariant('account_1', hero.id, { description: '雨夜湿透。', stateKey: 'rain', title: '雨夜' })
    const rain = withState.variants.find(variant => variant.stateKey === 'rain')!

    const outcome = await service.applyCurationOperations({
      accountId: 'account_1',
      operations: [
        { op: 'delete_asset', assetRef: crowd.refKey, reason: '群像只在镜头里描述' },
        { op: 'delete_variant', variantRef: rain.refKey, reason: '不再需要' },
        { op: 'delete_variant', variantRef: hero.variants[0]!.refKey, reason: '默认状态' },
      ],
      scope: crowd.scope,
      uploads: [],
    })

    expect(outcome.applied.map(item => item.op)).toEqual(['delete_asset', 'delete_variant'])
    expect(outcome.rejected).toEqual([expect.objectContaining({ op: 'delete_variant', variantRef: hero.variants[0]!.refKey })])
    const left = await repository.listAssets({ accountId: 'account_1', scope: crowd.scope })
    expect(left.map(asset => asset.refKey)).toEqual(['char_1'])
    expect(left[0]!.variants.map(variant => variant.stateKey)).toEqual([hero.variants[0]!.stateKey])
  })
})


test('editing image notes does not silently approve an outdated image; explicit confirmation reuses it', async () => {
  const { repository, service } = createServiceScenario()
  const asset = await seedAsset(repository, { id: 'hero', name: '主角', refKey: 'char_hero' })
  const variant = asset.variants[0]!
  const image = await repository.createImage({ accountId: 'account_1', storyAssetId: asset.id, variantId: variant.id,
    id: 'existing', mediaObjectId: 'media_existing', refKey: 'img_existing', isPrimary: true, sortOrder: 0,
    profile: { sourceRevision: 'old', tags: [] }, timestamp })
  const edited = await service.updateImage('account_1', asset.id, image.id, { profile: { sourceRevision: 'old', description: '正面近景', tags: [] } })
  expect(edited.images[0]!.profile?.sourceRevision).toBe('old')
  const reviewed = await service.updateImage('account_1', asset.id, image.id, { confirmCurrentReference: true })
  expect(reviewed.images[0]!.profile?.sourceRevision).toBe(assetReferenceRevision(reviewed, variant, 'identity_anchor'))
  expect(reviewed.images[0]!.profile?.description).toBe('正面近景')
  expect(reviewed.images[0]!.mediaObjectId).toBe('media_existing')
})
