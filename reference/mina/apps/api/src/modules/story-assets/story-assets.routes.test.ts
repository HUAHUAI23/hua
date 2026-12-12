import { describe, expect, test } from 'bun:test'
import { MediaObjectResponseSchema } from '@mina/contracts/modules/media/media-object'
import { ProjectResponseSchema } from '@mina/contracts/modules/projects'
import {
  MergeStoryAssetsResponseSchema,
  StoryAssetListResponseSchema,
  StoryAssetResponseSchema,
} from '@mina/contracts/modules/story-assets'

import { createTestApp } from '../../test/app'

const pngBytes = new Uint8Array([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0x00,
  0x00,
  0x00,
  0x00,
])

const mp3Bytes = new Uint8Array([
  0x49,
  0x44,
  0x33,
  0x04,
  0x00,
  0x00,
  0x00,
  0x00,
])

const readAuthToken = (value: unknown): string => {
  if (
    value &&
    typeof value === 'object' &&
    'session' in value &&
    value.session &&
    typeof value.session === 'object' &&
    'token' in value.session &&
    typeof value.session.token === 'string'
  ) {
    return value.session.token
  }
  throw new Error('Registration response did not include a session token.')
}

const register = async (app: ReturnType<typeof createTestApp>) => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({
      email: `story-assets-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `story_assets_${crypto.randomUUID().slice(0, 8)}`,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return readAuthToken(await response.json())
}

const createProject = async (app: ReturnType<typeof createTestApp>, token: string, name = 'Story project') => {
  const response = await app.request('/api/projects', {
    body: JSON.stringify({ name, workflowIds: [] }),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return ProjectResponseSchema.parse(await response.json()).item
}

const uploadMedia = async (
  app: ReturnType<typeof createTestApp>,
  token: string,
  input: {
    body: Uint8Array
    fileName: string
    kind: 'audio' | 'image' | 'video'
    mimeType: string
  },
) => {
  const form = new FormData()
  form.set('file', new File([input.body], input.fileName, { type: input.mimeType }))
  form.set('kind', input.kind)
  form.set('purpose', 'story_asset')
  form.set('retention', 'library')
  const response = await app.request('/api/media-objects', {
    body: form,
    headers: { Authorization: `Bearer ${token}` },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return MediaObjectResponseSchema.parse(await response.json()).item
}

const createStoryAsset = async (
  app: ReturnType<typeof createTestApp>,
  token: string,
  projectId: string,
  input: {
    aliases?: string[]
    assetType: 'character' | 'prop' | 'scene'
    name: string
  },
) => {
  const response = await app.request(`/api/projects/${projectId}/story-assets`, {
    body: JSON.stringify({
      aliases: input.aliases ?? [],
      assetType: input.assetType,
      description: `${input.name} description`,
      name: input.name,
    }),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return StoryAssetResponseSchema.parse(await response.json()).item
}

describe('story asset routes', () => {
  test('creates a character, binds images and voice, sets primary image, and lists project assets', async () => {
    const app = createTestApp()
    const token = await register(app)
    const project = await createProject(app, token)
    const firstImage = await uploadMedia(app, token, {
      body: pngBytes,
      fileName: 'li-hua-front.png',
      kind: 'image',
      mimeType: 'image/png',
    })
    const secondImage = await uploadMedia(app, token, {
      body: pngBytes,
      fileName: 'li-hua-side.png',
      kind: 'image',
      mimeType: 'image/png',
    })
    const voice = await uploadMedia(app, token, {
      body: mp3Bytes,
      fileName: 'li-hua.mp3',
      kind: 'audio',
      mimeType: 'audio/mpeg',
    })

    const character = await createStoryAsset(app, token, project.id, {
      assetType: 'character',
      name: 'Li Hua',
    })
    expect(character.refKey).toBe('char_li-hua')

    const firstBindResponse = await app.request(`/api/story-assets/${character.id}/images`, {
      body: JSON.stringify({
        mediaObjectId: firstImage.id,
        variantId: character.variants[0]?.id,
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(firstBindResponse.status).toBe(201)
    const withFirstImage = StoryAssetResponseSchema.parse(await firstBindResponse.json()).item
    expect(withFirstImage.images).toHaveLength(1)
    expect(withFirstImage.images[0]?.isPrimary).toBe(true)

    const secondBindResponse = await app.request(`/api/story-assets/${character.id}/images`, {
      body: JSON.stringify({
        isPrimary: true,
        mediaObjectId: secondImage.id,
        profile: {
          faceVisibility: 'clear',
          framing: 'half body',
          tags: ['side'],
          viewAngle: 'side',
        },
        variantId: character.variants[0]?.id,
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(secondBindResponse.status).toBe(201)
    const withSecondImage = StoryAssetResponseSchema.parse(await secondBindResponse.json()).item
    expect(withSecondImage.images).toHaveLength(2)
    expect(withSecondImage.images.filter((image) => image.isPrimary)).toHaveLength(1)
    const newPrimary = withSecondImage.images.find((image) => image.mediaObjectId === secondImage.id)
    expect(newPrimary?.isPrimary).toBe(true)
    expect(newPrimary?.refKey).toMatch(/^img_[a-z0-9-]+$/)
    expect(newPrimary?.variantId).toBe(character.variants[0]?.id)
    expect(newPrimary?.profile).toEqual({
      faceVisibility: 'clear',
      framing: 'half body',
      tags: ['side'],
      viewAngle: 'side',
    })

    const oldPrimaryAgainResponse = await app.request(`/api/story-assets/${character.id}/images/${withFirstImage.images[0]?.id}`, {
      body: JSON.stringify({ isPrimary: true }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'PATCH',
    })
    expect(oldPrimaryAgainResponse.status).toBe(200)
    const restoredPrimary = StoryAssetResponseSchema.parse(await oldPrimaryAgainResponse.json()).item
    expect(restoredPrimary.images.find((image) => image.mediaObjectId === firstImage.id)?.isPrimary).toBe(true)
    expect(restoredPrimary.images.find((image) => image.mediaObjectId === secondImage.id)?.isPrimary).toBe(false)

    const voiceResponse = await app.request(`/api/story-assets/${character.id}/voices`, {
      body: JSON.stringify({
        mediaObjectId: voice.id,
        note: 'Primary Mandarin voice',
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(voiceResponse.status).toBe(201)
    const withVoice = StoryAssetResponseSchema.parse(await voiceResponse.json()).item
    expect(withVoice.voices).toHaveLength(1)
    expect(withVoice.voices[0]?.isPrimary).toBe(true)
    expect(withVoice.voices[0]?.refKey).toMatch(/^voice_[a-z0-9-]+$/)

    const retryVoiceResponse = await app.request(`/api/story-assets/${character.id}/voices`, {
      body: JSON.stringify({
        isPrimary: true,
        mediaObjectId: voice.id,
        note: 'Retry should not duplicate this voice',
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(retryVoiceResponse.status).toBe(201)
    const afterVoiceRetry = StoryAssetResponseSchema.parse(await retryVoiceResponse.json()).item
    expect(afterVoiceRetry.voices).toHaveLength(1)
    expect(afterVoiceRetry.voices[0]?.id).toBe(withVoice.voices[0]?.id)

    const listResponse = await app.request(`/api/projects/${project.id}/story-assets`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(listResponse.status).toBe(200)
    const list = StoryAssetListResponseSchema.parse(await listResponse.json())
    expect(list.items).toHaveLength(1)
    expect(list.items[0]?.id).toBe(character.id)
    expect(list.items[0]?.images).toHaveLength(2)
    expect(list.items[0]?.voices).toHaveLength(1)

    const deletePrimaryResponse = await app.request(`/api/story-assets/${character.id}/images/${withFirstImage.images[0]?.id}`, {
      headers: { Authorization: `Bearer ${token}` },
      method: 'DELETE',
    })
    expect(deletePrimaryResponse.status).toBe(200)

    const detailResponse = await app.request(`/api/story-assets/${character.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(detailResponse.status).toBe(200)
    const afterPrimaryDelete = StoryAssetResponseSchema.parse(await detailResponse.json()).item
    expect(afterPrimaryDelete.images).toHaveLength(1)
    expect(afterPrimaryDelete.images[0]?.mediaObjectId).toBe(secondImage.id)
    expect(afterPrimaryDelete.images[0]?.isPrimary).toBe(true)
  })

  test('creates readable non-Latin refs and merges a split identity through the API', async () => {
    const app = createTestApp()
    const token = await register(app)
    const project = await createProject(app, token)
    const target = await createStoryAsset(app, token, project.id, {
      aliases: ['皇后', '娘娘'],
      assetType: 'character',
      name: '容黛',
    })
    const source = await createStoryAsset(app, token, project.id, {
      aliases: ['温医生'],
      assetType: 'character',
      name: '温清澜',
    })

    expect(target.refKey).toBe('char_1')
    expect(source.refKey).toBe('char_2')
    const response = await app.request(`/api/story-assets/${target.id}/merge`, {
      body: JSON.stringify({ sourceAssetId: source.id }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })

    expect(response.status).toBe(200)
    const merged = MergeStoryAssetsResponseSchema.parse(await response.json())
    expect(merged.item.aliases).toEqual(['皇后', '娘娘', '温清澜', '温医生'])
    expect(merged.refRewrites).toContainEqual({ fromRefKey: 'char_2', toRefKey: 'char_1' })
    const list = StoryAssetListResponseSchema.parse(await (await app.request(
      `/api/projects/${project.id}/story-assets`,
      { headers: { Authorization: `Bearer ${token}` } },
    )).json())
    expect(list.items.map((asset) => asset.id)).toEqual([target.id])
  })

  test('moves an already generated image to another state variant through the API', async () => {
    const app = createTestApp()
    const token = await register(app)
    const project = await createProject(app, token)
    const media = await uploadMedia(app, token, {
      body: pngBytes,
      fileName: 'modern-look.png',
      kind: 'image',
      mimeType: 'image/png',
    })
    const character = await createStoryAsset(app, token, project.id, {
      assetType: 'character',
      name: '容黛',
    })
    const base = character.variants[0]!
    const createVariantResponse = await app.request(`/api/story-assets/${character.id}/variants`, {
      body: JSON.stringify({
        description: '现代都市日常便装。',
        inheritsFromVariantId: base.id,
        stateKey: 'modern',
        title: '现代便装',
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(createVariantResponse.status).toBe(201)
    const withVariant = StoryAssetResponseSchema.parse(await createVariantResponse.json()).item
    const modern = withVariant.variants.find((variant) => variant.stateKey === 'modern')!
    const bindResponse = await app.request(`/api/story-assets/${character.id}/images`, {
      body: JSON.stringify({ mediaObjectId: media.id, variantId: base.id }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(bindResponse.status).toBe(201)
    const bound = StoryAssetResponseSchema.parse(await bindResponse.json()).item
    const image = bound.images[0]!

    const moveResponse = await app.request(`/api/story-assets/${character.id}/images/${image.id}`, {
      body: JSON.stringify({ variantId: modern.id }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'PATCH',
    })

    expect(moveResponse.status).toBe(200)
    const moved = StoryAssetResponseSchema.parse(await moveResponse.json()).item
    expect(moved.images[0]).toMatchObject({
      id: image.id,
      isPrimary: true,
      mediaObjectId: media.id,
      variantId: modern.id,
    })
  })

  test('rejects cross-account project and media access', async () => {
    const app = createTestApp()
    const firstToken = await register(app)
    const secondToken = await register(app)
    const firstProject = await createProject(app, firstToken, 'First account project')
    const firstMedia = await uploadMedia(app, firstToken, {
      body: pngBytes,
      fileName: 'foreign.png',
      kind: 'image',
      mimeType: 'image/png',
    })

    const createInForeignProjectResponse = await app.request(`/api/projects/${firstProject.id}/story-assets`, {
      body: JSON.stringify({
        assetType: 'character',
        name: 'Foreign project asset',
      }),
      headers: {
        Authorization: `Bearer ${secondToken}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(createInForeignProjectResponse.status).toBe(404)
    expect((await createInForeignProjectResponse.json() as { error: { code: string } }).error.code).toBe('PROJECT_NOT_FOUND')

    const secondProject = await createProject(app, secondToken, 'Second account project')
    const secondCharacter = await createStoryAsset(app, secondToken, secondProject.id, {
      assetType: 'character',
      name: 'Second Account Character',
    })

    const bindForeignMediaResponse = await app.request(`/api/story-assets/${secondCharacter.id}/images`, {
      body: JSON.stringify({
        mediaObjectId: firstMedia.id,
        variantId: secondCharacter.variants[0]?.id,
      }),
      headers: {
        Authorization: `Bearer ${secondToken}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(bindForeignMediaResponse.status).toBe(404)
    expect((await bindForeignMediaResponse.json() as { error: { code: string } }).error.code).toBe('MEDIA_OBJECT_NOT_FOUND')
  })

  test('rejects invalid media kind for image binding', async () => {
    const app = createTestApp()
    const token = await register(app)
    const project = await createProject(app, token)
    const character = await createStoryAsset(app, token, project.id, {
      assetType: 'character',
      name: 'Wrong Kind Character',
    })
    const audio = await uploadMedia(app, token, {
      body: mp3Bytes,
      fileName: 'not-image.mp3',
      kind: 'audio',
      mimeType: 'audio/mpeg',
    })

    const response = await app.request(`/api/story-assets/${character.id}/images`, {
      body: JSON.stringify({ mediaObjectId: audio.id, variantId: character.variants[0]?.id }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })

    expect(response.status).toBe(422)
    const payload = await response.json() as { error: { code: string; params?: Record<string, string> } }
    expect(payload.error.code).toBe('STORY_ASSET_MEDIA_INVALID')
    expect(payload.error.params).toEqual({
      actualKind: 'audio',
      expectedKind: 'image',
    })
  })

  test('creates, updates, defaults, and deletes asset variants', async () => {
    const app = createTestApp()
    const token = await register(app)
    const project = await createProject(app, token)
    const character = await createStoryAsset(app, token, project.id, {
      assetType: 'character',
      name: 'Variant Hero',
    })
    const base = character.variants[0]
    expect(base?.isDefault).toBe(true)

    const create = await app.request(`/api/story-assets/${character.id}/variants`, {
      body: JSON.stringify({
        description: 'Rain-soaked coat and hair.',
        inheritsFromVariantId: base?.id,
        stateKey: 'rain-soaked',
        title: 'Rain Soaked',
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(create.status).toBe(201)
    const created = StoryAssetResponseSchema.parse(await create.json()).item
    const rain = created.variants.find((item) => item.stateKey === 'rain-soaked')
    if (!base || !rain) {
      throw new Error('expected base and rain-soaked variants')
    }
    expect(rain).toMatchObject({
      description: 'Rain-soaked coat and hair.',
      inheritsFromVariantId: base.id,
      isDefault: false,
      refKey: 'var_char-variant-hero-rain-soaked',
    })

    const update = await app.request(`/api/story-asset-variants/${rain?.id}`, {
      body: JSON.stringify({ description: 'Drenched after the storm.', isDefault: true }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'PATCH',
    })
    expect(update.status).toBe(200)
    const updated = StoryAssetResponseSchema.parse(await update.json()).item
    expect(updated.variants.find((item) => item.id === rain.id)).toMatchObject({
      description: 'Drenched after the storm.',
      isDefault: true,
    })
    expect(updated.variants.find((item) => item.id === base.id)?.isDefault).toBe(false)

    const restoreDefault = await app.request(`/api/story-asset-variants/${base.id}`, {
      body: JSON.stringify({ isDefault: true }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'PATCH',
    })
    expect(restoreDefault.status).toBe(200)
    const remove = await app.request(`/api/story-asset-variants/${rain.id}`, {
      headers: { Authorization: `Bearer ${token}` },
      method: 'DELETE',
    })
    expect(remove.status).toBe(200)
    const detail = StoryAssetResponseSchema.parse(await (await app.request(`/api/story-assets/${character.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    })).json()).item
    expect(detail.variants.map((item) => item.id)).toEqual([base.id])
  })

  test('rejects voice binding on non-character story assets', async () => {
    const app = createTestApp()
    const token = await register(app)
    const project = await createProject(app, token)
    const prop = await createStoryAsset(app, token, project.id, {
      assetType: 'prop',
      name: 'Broad bean bag',
    })
    const voice = await uploadMedia(app, token, {
      body: mp3Bytes,
      fileName: 'voice.mp3',
      kind: 'audio',
      mimeType: 'audio/mpeg',
    })

    const response = await app.request(`/api/story-assets/${prop.id}/voices`, {
      body: JSON.stringify({ mediaObjectId: voice.id }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })

    expect(response.status).toBe(422)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('STORY_ASSET_VOICE_REQUIRES_CHARACTER')
  })
})
