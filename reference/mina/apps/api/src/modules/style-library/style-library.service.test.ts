import { describe, expect, test } from 'bun:test'
import type { StyleLibraryItem } from '@mina/contracts/modules/style-library'
import { StyleLibraryAdminInputSchema } from '@mina/contracts/modules/style-library'
import type { AuthActor } from '../accounts/auth-context'
import { StyleLibraryService } from './style-library.service'
import type { StyleLibraryRepository } from './style-library.repository'

const template = {
  id: 'style_template_1',
  slug: 'ink-drama',
  name: 'Ink drama',
  summary: 'Restrained ink wash and hard contrast.',
  image: { prompt: 'Monochrome ink wash', negativePrompt: 'glossy' },
  video: { prompt: 'Slow measured dolly', negativePrompt: 'shaky camera' },
  referenceNotes: ['Keep faces readable.'],
  status: 'published',
  visible: true,
  sortOrder: 0,
  tags: [],
  media: [],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
} as StyleLibraryItem

const actor = (role: AuthActor['role']): AuthActor => ({ accountId: 'account_1', role, userId: 'user_1' })

describe('StyleLibraryService', () => {
  const input = StyleLibraryAdminInputSchema.parse({ name: 'Ink', summary: 'Ink wash.', imagePrompt: 'Ink textures.', videoPrompt: 'Slow camera.', status: 'published', visible: true })

  test.each(['operator', 'admin'] as const)('%s may publish styles without images', async role => {
    let saved: unknown
    const repository = { create: async (value: unknown) => { saved = value; return template } } as unknown as StyleLibraryRepository
    const service = new StyleLibraryService(repository, {} as never, {} as never, {} as never)
    await service.create(actor(role), input)
    expect(saved).toMatchObject({ media: [], status: 'published', visible: true })
  })

  test('URL previews do not require uploaded objects or fetch external resources', async () => {
    let saved: unknown
    const repository = { create: async (value: unknown) => { saved = value; return template } } as unknown as StyleLibraryRepository
    const service = new StyleLibraryService(repository, {} as never, {} as never, {} as never)
    await service.create(actor('operator'), { ...input, previewUrls: ['https://images.example/preview.jpg'] })
    expect(saved).toMatchObject({ previewUrls: ['https://images.example/preview.jpg'], media: [] })
    await expect(service.create(actor('user'), input)).rejects.toMatchObject({ status: 403 })
  })

  test('limits images across uploads and unique external links and rejects competing covers', async () => {
    const service = new StyleLibraryService({} as never, {} as never, {} as never, {} as never)
    await expect(service.create(actor('operator'), {
      ...input, media: [{ mediaObjectId: 'a', role: 'preview', sortOrder: 0 }, { mediaObjectId: 'b', role: 'preview', sortOrder: 1 }],
      previewUrls: Array.from({ length: 8 }, (_, i) => `https://images.example/${i}.jpg`),
    })).rejects.toMatchObject({ status: 422, code: 'STYLE_LIBRARY_MEDIA_LIMIT' })
    await expect(service.create(actor('operator'), { ...input, coverUrl: 'https://images.example/cover.jpg', media: [{ mediaObjectId: 'a', role: 'cover', sortOrder: 0 }] }))
      .rejects.toMatchObject({ status: 422, code: 'STYLE_LIBRARY_COVER_REQUIRED' })
  })

  test('style categories are managed by operators and administrators, not users', async () => {
    const service = new StyleLibraryService({ listTags: async () => [] } as unknown as StyleLibraryRepository, {} as never, {} as never, {} as never)

    await expect(service.listTags(actor('user'))).rejects.toMatchObject({ status: 403, code: 'OPERATOR_REQUIRED' })
    expect(await service.listTags(actor('operator'))).toEqual([])
  })

  test('applies all style fields only after project editor authorization', async () => {
    let appliedInput: Record<string, unknown> | undefined
    const repository = { find: async () => template } as unknown as StyleLibraryRepository
    const access = { requireProjectRole: async () => ({ ownerAccountId: 'project_owner' }) } as never
    const profiles = { upsert: async (_accountId: string, _scope: unknown, input: Record<string, unknown>) => { appliedInput = input; return { id: 'profile_1' } } } as never
    const service = new StyleLibraryService(repository, profiles, access, {} as never)

    await service.apply(actor('user'), template.id, 'project_1', { expectedVersion: 3 })

    expect(appliedInput).toMatchObject({
      expectedVersion: 3,
      summary: template.summary,
      image: template.image,
      video: template.video,
      referenceNotes: template.referenceNotes,
      sourceText: `style-library-template:${template.name}`,
    })
  })

  test('does not write a style profile when the project role check fails', async () => {
    let writes = 0
    const repository = { find: async () => template } as unknown as StyleLibraryRepository
    const access = { requireProjectRole: async () => { throw new Error('Project editor role required.') } } as never
    const profiles = { upsert: async () => { writes += 1 } } as never
    const service = new StyleLibraryService(repository, profiles, access, {} as never)

    await expect(service.apply(actor('user'), template.id, 'project_1', {})).rejects.toThrow('Project editor role required.')
    expect(writes).toBe(0)
  })

  test('permanently removes unpublished templates and discards their unshared media', async () => {
    const discarded: string[] = []
    const repository = { permanentRemovalMedia: async () => [{ id: 'media_1', accountId: 'account_1' }], permanentlyRemove: async () => true } as unknown as StyleLibraryRepository
    const media = { discardPublicLibraryImage: async (_accountId: string, mediaId: string) => { discarded.push(mediaId) } } as never
    const service = new StyleLibraryService(repository, {} as never, {} as never, media)

    await service.permanentlyRemove(actor('admin'), template.id)

    expect(discarded).toEqual(['media_1'])
  })

  test('rejects permanent deletion while a template is publicly available', async () => {
    const repository = {
      permanentRemovalMedia: async () => undefined,
      find: async () => template,
    } as unknown as StyleLibraryRepository
    const service = new StyleLibraryService(repository, {} as never, {} as never, {} as never)

    await expect(service.permanentlyRemove(actor('admin'), template.id)).rejects.toMatchObject({ status: 409, code: 'STYLE_LIBRARY_PERMANENT_DELETE_PUBLISHED' })
  })
})
