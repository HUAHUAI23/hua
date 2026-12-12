import { and, asc, eq, ilike, inArray, ne, or } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { mediaObjects, styleLibraryTags, styleLibraryTemplateMedia, styleLibraryTemplateTags, styleLibraryTemplates } from '../../db/schema'
import type { StyleLibraryAdminInput, StyleLibraryItem, StyleLibraryListQuery, StyleLibraryTag, StyleLibraryTagAdminInput } from '@mina/contracts/modules/style-library'
import { StyleLibraryItemSchema, StyleLibraryTagSchema } from '@mina/contracts/modules/style-library'
import type { StyleLibraryRepository } from './style-library.repository'

const iso = (date: Date): string => date.toISOString()

export class DrizzleStyleLibraryRepository implements StyleLibraryRepository {
  constructor(private readonly db: MinaDbClient) {}

  async list(query: StyleLibraryListQuery, includeUnpublished = false): Promise<StyleLibraryItem[]> {
    const terms = query.q ? or(ilike(styleLibraryTemplates.name, `%${query.q}%`), ilike(styleLibraryTemplates.summary, `%${query.q}%`)) : undefined
    const tagTemplateIds = query.tag ? (await this.db.select({ templateId: styleLibraryTemplateTags.templateId }).from(styleLibraryTemplateTags).innerJoin(styleLibraryTags, eq(styleLibraryTags.id, styleLibraryTemplateTags.tagId)).where(eq(styleLibraryTags.key, query.tag))).map(row => row.templateId) : undefined
    if (query.tag && !tagTemplateIds?.length) return []
    const rows = await this.db.select().from(styleLibraryTemplates).where(and(
      includeUnpublished ? undefined : eq(styleLibraryTemplates.status, 'published'),
      includeUnpublished ? undefined : eq(styleLibraryTemplates.visible, true),
      terms,
      tagTemplateIds ? inArray(styleLibraryTemplates.id, tagTemplateIds) : undefined,
    )).orderBy(asc(styleLibraryTemplates.sortOrder), asc(styleLibraryTemplates.id)).limit(query.limit)
    return this.hydrate(rows)
  }

  async find(id: string, includeUnpublished = false): Promise<StyleLibraryItem | undefined> {
    const [row] = await this.db.select().from(styleLibraryTemplates).where(and(
      eq(styleLibraryTemplates.id, id),
      includeUnpublished ? undefined : eq(styleLibraryTemplates.status, 'published'),
      includeUnpublished ? undefined : eq(styleLibraryTemplates.visible, true),
    )).limit(1)
    return row ? (await this.hydrate([row]))[0] : undefined
  }

  async create(input: StyleLibraryAdminInput & { id: string; actorUserId: string; timestamp: string }): Promise<StyleLibraryItem> {
    const timestamp = new Date(input.timestamp)
    const row = await this.db.transaction(async tx => {
      const [created] = await tx.insert(styleLibraryTemplates).values({
        id: input.id, slug: input.slug!, name: input.name, summary: input.summary,
        imageProfile: { prompt: input.imagePrompt, ...(input.imageNegative ? { negativePrompt: input.imageNegative } : {}) },
        videoProfile: { prompt: input.videoPrompt, ...(input.videoNegative ? { negativePrompt: input.videoNegative } : {}) },
        referenceNotes: input.referenceNotes, status: input.status, visible: input.visible, sortOrder: input.sortOrder,
        coverUrl: input.coverUrl ?? null, previewUrls: input.previewUrls ?? [],
        createdByUserId: input.actorUserId, updatedByUserId: input.actorUserId, createdAt: timestamp, updatedAt: timestamp,
      }).returning()
      if (!created) throw new Error('Style library template was not written.')
      if (input.tagIds.length) await tx.insert(styleLibraryTemplateTags).values(input.tagIds.map(tagId => ({ templateId: created.id, tagId })))
      if (input.media.length) await tx.insert(styleLibraryTemplateMedia).values(input.media.map(media => ({ templateId: created.id, mediaObjectId: media.mediaObjectId, role: media.role, sortOrder: media.sortOrder })))
      return created
    })
    if (!row) throw new Error('Style library template was not written.')
    return (await this.hydrate([row]))[0]!
  }

  async update(id: string, input: StyleLibraryAdminInput & { actorUserId: string; timestamp: string }): Promise<StyleLibraryItem | undefined> {
    const row = await this.db.transaction(async tx => {
      const [updated] = await tx.update(styleLibraryTemplates).set({
        slug: input.slug, name: input.name, summary: input.summary,
        imageProfile: { prompt: input.imagePrompt, ...(input.imageNegative ? { negativePrompt: input.imageNegative } : {}) },
        videoProfile: { prompt: input.videoPrompt, ...(input.videoNegative ? { negativePrompt: input.videoNegative } : {}) },
        referenceNotes: input.referenceNotes, status: input.status, visible: input.visible, sortOrder: input.sortOrder,
        coverUrl: input.coverUrl ?? null, previewUrls: input.previewUrls ?? [],
        updatedByUserId: input.actorUserId, updatedAt: new Date(input.timestamp),
      }).where(eq(styleLibraryTemplates.id, id)).returning()
      if (!updated) return undefined
      await tx.delete(styleLibraryTemplateTags).where(eq(styleLibraryTemplateTags.templateId, id))
      await tx.delete(styleLibraryTemplateMedia).where(eq(styleLibraryTemplateMedia.templateId, id))
      if (input.tagIds.length) await tx.insert(styleLibraryTemplateTags).values(input.tagIds.map(tagId => ({ templateId: id, tagId })))
      if (input.media.length) await tx.insert(styleLibraryTemplateMedia).values(input.media.map(media => ({ templateId: id, mediaObjectId: media.mediaObjectId, role: media.role, sortOrder: media.sortOrder })))
      return updated
    })
    if (!row) return undefined
    return (await this.hydrate([row]))[0]!
  }

  async remove(id: string, timestamp: string): Promise<boolean> {
    const rows = await this.db.update(styleLibraryTemplates).set({ status: 'archived', visible: false, updatedAt: new Date(timestamp) }).where(eq(styleLibraryTemplates.id, id)).returning({ id: styleLibraryTemplates.id })
    return rows.length > 0
  }

  async permanentRemovalMedia(id: string): Promise<Array<{ id: string; accountId: string }> | undefined> {
    const [template] = await this.db.select({ id: styleLibraryTemplates.id }).from(styleLibraryTemplates)
        .where(and(eq(styleLibraryTemplates.id, id), or(ne(styleLibraryTemplates.status, 'published'), eq(styleLibraryTemplates.visible, false)))).limit(1)
    if (!template) return undefined
    const linked = await this.db.select({ id: styleLibraryTemplateMedia.mediaObjectId, accountId: mediaObjects.accountId })
      .from(styleLibraryTemplateMedia).innerJoin(mediaObjects, eq(mediaObjects.id, styleLibraryTemplateMedia.mediaObjectId))
      .where(eq(styleLibraryTemplateMedia.templateId, id))
    if (!linked.length) return []
    const stillLinked = await this.db.select({ id: styleLibraryTemplateMedia.mediaObjectId }).from(styleLibraryTemplateMedia)
      .where(and(inArray(styleLibraryTemplateMedia.mediaObjectId, linked.map(item => item.id)), ne(styleLibraryTemplateMedia.templateId, id)))
    const retained = new Set(stillLinked.map(item => item.id))
    return linked.filter(item => !retained.has(item.id))
  }

  async permanentlyRemove(id: string): Promise<boolean> {
    const rows = await this.db.delete(styleLibraryTemplates).where(and(eq(styleLibraryTemplates.id, id), or(ne(styleLibraryTemplates.status, 'published'), eq(styleLibraryTemplates.visible, false)))).returning({ id: styleLibraryTemplates.id })
    return rows.length > 0
  }

  async mediaOwner(templateId: string, mediaObjectId: string): Promise<string | undefined> {
    const [row] = await this.db.select({ accountId: mediaObjects.accountId }).from(styleLibraryTemplateMedia)
      .innerJoin(mediaObjects, eq(mediaObjects.id, styleLibraryTemplateMedia.mediaObjectId))
      .where(and(eq(styleLibraryTemplateMedia.templateId, templateId), eq(styleLibraryTemplateMedia.mediaObjectId, mediaObjectId))).limit(1)
    return row?.accountId
  }

  async listTags(): Promise<StyleLibraryTag[]> {
    const rows = await this.db.select().from(styleLibraryTags).orderBy(asc(styleLibraryTags.sortOrder), asc(styleLibraryTags.label))
    return rows.map(row => StyleLibraryTagSchema.parse(row))
  }

  async createTag(input: StyleLibraryTagAdminInput & { id: string; timestamp: string }): Promise<StyleLibraryTag> {
    const [row] = await this.db.insert(styleLibraryTags).values({ id: input.id, key: input.key!, label: input.label, sortOrder: input.sortOrder, createdAt: new Date(input.timestamp), updatedAt: new Date(input.timestamp) }).returning()
    if (!row) throw new Error('Style library tag was not written.')
    return StyleLibraryTagSchema.parse(row)
  }

  async updateTag(id: string, input: StyleLibraryTagAdminInput & { timestamp: string }): Promise<StyleLibraryTag | undefined> {
    const [row] = await this.db.update(styleLibraryTags).set({ key: input.key, label: input.label, sortOrder: input.sortOrder, updatedAt: new Date(input.timestamp) }).where(eq(styleLibraryTags.id, id)).returning()
    return row ? StyleLibraryTagSchema.parse(row) : undefined
  }

  async removeTag(id: string): Promise<boolean> {
    const rows = await this.db.delete(styleLibraryTags).where(eq(styleLibraryTags.id, id)).returning({ id: styleLibraryTags.id })
    return rows.length > 0
  }

  private async hydrate(rows: (typeof styleLibraryTemplates.$inferSelect)[]): Promise<StyleLibraryItem[]> {
    if (!rows.length) return []
    const ids = rows.map(row => row.id)
    const [tags, media] = await Promise.all([
      this.db.select({ templateId: styleLibraryTemplateTags.templateId, id: styleLibraryTags.id, key: styleLibraryTags.key, label: styleLibraryTags.label }).from(styleLibraryTemplateTags).innerJoin(styleLibraryTags, eq(styleLibraryTags.id, styleLibraryTemplateTags.tagId)).where(inArray(styleLibraryTemplateTags.templateId, ids)),
      this.db.select({ templateId: styleLibraryTemplateMedia.templateId, id: styleLibraryTemplateMedia.mediaObjectId, role: styleLibraryTemplateMedia.role, sortOrder: styleLibraryTemplateMedia.sortOrder, url: mediaObjects.url, width: mediaObjects.width, height: mediaObjects.height }).from(styleLibraryTemplateMedia).innerJoin(mediaObjects, eq(mediaObjects.id, styleLibraryTemplateMedia.mediaObjectId)).where(inArray(styleLibraryTemplateMedia.templateId, ids)).orderBy(asc(styleLibraryTemplateMedia.sortOrder)),
    ])
    return rows.map(row => {
      const previews = [
        ...media.filter(item => item.templateId === row.id).map(item => ({ id: item.id, role: item.role, url: `/api/style-library/${row.id}/media/${item.id}`, ...(item.width ? { width: item.width } : {}), ...(item.height ? { height: item.height } : {}) })),
        ...(row.coverUrl ? [{ id: 'external-cover', role: 'cover' as const, url: row.coverUrl, source: 'external' as const }] : []),
        ...row.previewUrls.map((url, index) => ({ id: `external-preview-${index}`, role: 'preview' as const, url, source: 'external' as const })),
      ].sort((a, b) => Number(b.role === 'cover') - Number(a.role === 'cover'))
      const seen = new Set<string>()
      return StyleLibraryItemSchema.parse({
        id: row.id, slug: row.slug, name: row.name, summary: row.summary, image: row.imageProfile, video: row.videoProfile,
        referenceNotes: row.referenceNotes, status: row.status, visible: row.visible, sortOrder: row.sortOrder,
        tags: tags.filter(tag => tag.templateId === row.id).map(({ templateId: _templateId, ...tag }) => tag),
        media: previews.filter(item => { if (seen.has(item.url)) return false; seen.add(item.url); return true }),
        ...(row.coverUrl ? { coverUrl: row.coverUrl } : {}), previewUrls: row.previewUrls,
        createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt),
      })
    })
  }
}
