import type { ApplyStyleLibraryRequest, StyleLibraryAdminInput, StyleLibraryItem, StyleLibraryListQuery, StyleLibraryTag, StyleLibraryTagAdminInput } from '@mina/contracts/modules/style-library'
import { HttpError } from '../../lib/http/http-error'
import { PRIVATE_CONTENT_CACHE_CONTROL, PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS } from '../../lib/http/private-content-redirect'
import { assertOperator } from '../accounts/authorization'
import type { AuthActor } from '../accounts/auth-context'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import type { MediaObjectService } from '../media/media-object.service'
import type { StyleProfileService } from '../agent/services/style-profile.service'
import type { StyleLibraryRepository } from './style-library.repository'

const id = (prefix: string) => `${prefix}_${crypto.randomUUID()}`
const now = () => new Date().toISOString()
const identifier = (value: string, fallback: string) => {
  const normalized = value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return `${normalized || fallback}-${crypto.randomUUID().slice(0, 8)}`
}

export class StyleLibraryService {
  constructor(private readonly repository: StyleLibraryRepository, private readonly styleProfiles: StyleProfileService, private readonly access: AccessAuthorizer, private readonly media: MediaObjectService) {}

  list(query: StyleLibraryListQuery): Promise<StyleLibraryItem[]> { return this.repository.list(query) }
  async listPublicTags(): Promise<StyleLibraryTag[]> { return this.repository.listTags() }
  async find(id: string): Promise<StyleLibraryItem> { const item = await this.repository.find(id); if (!item) throw new HttpError(404, 'STYLE_LIBRARY_NOT_FOUND', { fallbackMessage: 'Style template not found.' }); return item }
  async apply(actor: AuthActor, templateId: string, projectId: string, input: ApplyStyleLibraryRequest): Promise<unknown> {
    const grant = await this.access.requireProjectRole(actor.userId, projectId, 'editor')
    const template = await this.find(templateId)
    return this.styleProfiles.upsert(grant.ownerAccountId, { type: 'project', id: projectId }, {
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      summary: template.summary, image: template.image, video: template.video, referenceNotes: template.referenceNotes,
      sourceText: `style-library-template:${template.name}`,
    })
  }
  async listAdmin(actor: AuthActor): Promise<StyleLibraryItem[]> { assertOperator(actor); return this.repository.list({ limit: 60 }, true) }
  async listTags(actor: AuthActor): Promise<StyleLibraryTag[]> { assertOperator(actor); return this.repository.listTags() }
  async createTag(actor: AuthActor, input: StyleLibraryTagAdminInput): Promise<StyleLibraryTag> { assertOperator(actor); return this.repository.createTag({ ...input, key: identifier(input.label, 'category'), id: id('style_tag'), timestamp: now() }) }
  async updateTag(actor: AuthActor, tagId: string, input: StyleLibraryTagAdminInput): Promise<StyleLibraryTag> {
    assertOperator(actor)
    const existing = (await this.repository.listTags()).find(tag => tag.id === tagId)
    const tag = await this.repository.updateTag(tagId, { ...input, key: existing?.key ?? input.key ?? identifier(input.label, 'category'), timestamp: now() })
    if (!tag) throw new HttpError(404, 'STYLE_LIBRARY_TAG_NOT_FOUND', { fallbackMessage: 'Style category not found.' })
    return tag
  }
  async removeTag(actor: AuthActor, tagId: string): Promise<void> { assertOperator(actor); if (!(await this.repository.removeTag(tagId))) throw new HttpError(404, 'STYLE_LIBRARY_TAG_NOT_FOUND', { fallbackMessage: 'Style category not found.' }) }
  async create(actor: AuthActor, input: StyleLibraryAdminInput): Promise<StyleLibraryItem> { assertOperator(actor); await this.validateMedia(actor, input); return this.repository.create({ ...input, slug: identifier(input.name, 'style'), id: id('style_template'), actorUserId: actor.userId, timestamp: now() }) }
  async update(actor: AuthActor, templateId: string, input: StyleLibraryAdminInput): Promise<StyleLibraryItem> {
    assertOperator(actor)
    await this.validateMedia(actor, input, templateId)
    const existing = await this.repository.find(templateId, true)
    const item = await this.repository.update(templateId, { ...input, slug: existing?.slug ?? input.slug ?? identifier(input.name, 'style'), actorUserId: actor.userId, timestamp: now() })
    if (!item) throw new HttpError(404, 'STYLE_LIBRARY_NOT_FOUND', { fallbackMessage: 'Style template not found.' })
    return item
  }
  async remove(actor: AuthActor, templateId: string): Promise<void> { assertOperator(actor); if (!(await this.repository.remove(templateId, now()))) throw new HttpError(404, 'STYLE_LIBRARY_NOT_FOUND', { fallbackMessage: 'Style template not found.' }) }
  async permanentlyRemove(actor: AuthActor, templateId: string): Promise<void> {
    assertOperator(actor)
    const media = await this.repository.permanentRemovalMedia(templateId)
    if (!media) {
      const item = await this.repository.find(templateId, true)
      if (!item) throw new HttpError(404, 'STYLE_LIBRARY_NOT_FOUND', { fallbackMessage: 'Style template not found.' })
      throw new HttpError(409, 'STYLE_LIBRARY_PERMANENT_DELETE_PUBLISHED', { fallbackMessage: 'Unpublish or archive this style before permanently deleting it.' })
    }
    await Promise.all(media.map(item => this.media.discardPublicLibraryImage(item.accountId, item.id)))
    if (!(await this.repository.permanentlyRemove(templateId))) throw new HttpError(409, 'STYLE_LIBRARY_PERMANENT_DELETE_PUBLISHED', { fallbackMessage: 'The style changed while it was being deleted. Reload and try again.' })
  }
  async mediaUrl(actor: AuthActor, templateId: string, mediaId: string): Promise<string> {
    void actor
    await requirePublished(this.repository, templateId, mediaId)
    const ownerAccountId = await this.repository.mediaOwner(templateId, mediaId)
    if (!ownerAccountId) throw new HttpError(404, 'MEDIA_OBJECT_NOT_FOUND', { fallbackMessage: 'Media object not found.' })
    const media = await this.media.getMediaObject(ownerAccountId, mediaId)
    return this.media.createReadUrl(media.accountId, media.id, {
      expiresInSeconds: PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
      responseCacheControl: PRIVATE_CONTENT_CACHE_CONTROL,
    })
  }

  async adminMediaUrl(actor: AuthActor, templateId: string, mediaId: string): Promise<string> {
    assertOperator(actor)
    const ownerAccountId = await this.repository.mediaOwner(templateId, mediaId) ?? actor.accountId
    const media = await this.media.getMediaObject(ownerAccountId, mediaId)
    if (media.kind !== 'image' || media.status !== 'ready' || media.purpose !== 'public_library') throw new HttpError(404, 'MEDIA_OBJECT_NOT_FOUND', { fallbackMessage: 'Media object not found.' })
    return this.media.createReadUrl(media.accountId, media.id, {
      expiresInSeconds: PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS,
      responseCacheControl: PRIVATE_CONTENT_CACHE_CONTROL,
    })
  }

  private async validateMedia(actor: AuthActor, input: StyleLibraryAdminInput, templateId?: string): Promise<void> {
    const externalUrls = new Set([input.coverUrl, ...(input.previewUrls ?? [])].filter(Boolean))
    if (input.media.length + externalUrls.size > 9) throw new HttpError(422, 'STYLE_LIBRARY_MEDIA_LIMIT', { messageKey: 'api_error_style_library_media_limit', fallbackMessage: 'Use at most nine cover and preview images in total.' })
    if (input.media.filter(media => media.role === 'cover').length + Number(Boolean(input.coverUrl)) > 1) throw new HttpError(422, 'STYLE_LIBRARY_COVER_REQUIRED', { fallbackMessage: 'Choose at most one cover image.' })
    for (const entry of input.media) {
      const ownerAccountId = (templateId ? await this.repository.mediaOwner(templateId, entry.mediaObjectId) : undefined) ?? actor.accountId
      const item = await this.media.getMediaObject(ownerAccountId, entry.mediaObjectId)
      if (item.kind !== 'image' || item.status !== 'ready' || item.purpose !== 'public_library') throw new HttpError(422, 'STYLE_LIBRARY_MEDIA_INVALID', { fallbackMessage: 'Style previews must be ready images uploaded to the public library.' })
    }
  }
}

async function requirePublished(repository: StyleLibraryRepository, templateId: string, mediaId: string): Promise<void> {
  const item = await repository.find(templateId)
  if (!item || !item.media.some(media => media.id === mediaId)) throw new HttpError(404, 'STYLE_LIBRARY_NOT_FOUND', { fallbackMessage: 'Style template not found.' })
}
