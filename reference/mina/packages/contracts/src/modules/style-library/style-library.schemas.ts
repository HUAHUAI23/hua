import { z } from 'zod'

import { StylePromptProfileSchema } from '../agent/style-profile.schemas'

export const StyleLibraryStatusSchema = z.enum(['draft', 'published', 'archived'])
export const StyleLibraryMediaRoleSchema = z.enum(['cover', 'preview'])

const ImageUrlSchema = z.string().trim().max(2_048).pipe(z.url({ protocol: /^https?$/ }))
  .refine(value => { try { const url = new URL(value); return !url.username && !url.password } catch { return false } }, 'Image URLs must not contain credentials.')
const OptionalImageUrlSchema = z.preprocess(value => value === null || (typeof value === 'string' && !value.trim()) ? undefined : value, ImageUrlSchema.optional())
const PreviewUrlsSchema = z.array(z.string().trim()).transform(values => [...new Set(values.filter(Boolean))])
  .pipe(z.array(ImageUrlSchema).max(8)).optional()

export const StyleLibraryTagSchema = z.object({
  id: z.string().min(1),
  key: z.string().min(1).max(80),
  label: z.string().min(1).max(120),
})

export const StyleLibraryTagAdminInputSchema = z.object({
  label: z.string().trim().min(1).max(120),
  /** Generated from the label by the API. Kept optional for backwards-compatible clients. */
  key: z.string().trim().min(1).max(80).regex(/^[a-z0-9][a-z0-9_-]*$/).optional(),
  sortOrder: z.number().int().default(0),
})

export const StyleLibraryMediaSchema = z.object({
  id: z.string().min(1),
  role: StyleLibraryMediaRoleSchema,
  url: z.string().min(1),
  source: z.literal('external').optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
})

export const StyleLibraryItemSchema = z.object({
  id: z.string().min(1),
  slug: z.string().min(1),
  name: z.string().min(1),
  summary: z.string().min(1),
  image: StylePromptProfileSchema,
  video: StylePromptProfileSchema,
  referenceNotes: z.array(z.string()).max(12),
  status: StyleLibraryStatusSchema,
  visible: z.boolean(),
  sortOrder: z.number().int(),
  tags: z.array(StyleLibraryTagSchema),
  media: z.array(StyleLibraryMediaSchema),
  coverUrl: z.string().optional(),
  previewUrls: z.array(z.string()).optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export const StyleLibraryListQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  tag: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(60).default(24),
})

export const StyleLibraryListResponseSchema = z.object({
  items: z.array(StyleLibraryItemSchema),
})

export const StyleLibraryResponseSchema = z.object({ item: StyleLibraryItemSchema })

export const ApplyStyleLibraryRequestSchema = z.object({
  expectedVersion: z.number().int().nonnegative().optional(),
})

export const StyleLibraryAdminInputSchema = z.object({
  /** Generated from the name by the API. It is never user-facing. */
  slug: z.string().trim().min(1).max(120).optional(),
  name: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(2_000),
  imagePrompt: z.string().trim().min(1).max(4_000),
  imageNegative: z.string().trim().max(2_000).optional(),
  videoPrompt: z.string().trim().min(1).max(4_000),
  videoNegative: z.string().trim().max(2_000).optional(),
  referenceNotes: z.array(z.string().trim().min(1).max(500)).max(12).default([]),
  tagIds: z.array(z.string().min(1)).max(12).default([]),
  media: z.array(z.object({ mediaObjectId: z.string().min(1), role: StyleLibraryMediaRoleSchema, sortOrder: z.number().int().nonnegative() })).max(9).default([]),
  coverUrl: OptionalImageUrlSchema,
  previewUrls: PreviewUrlsSchema,
  status: StyleLibraryStatusSchema.default('draft'),
  visible: z.boolean().default(false),
  sortOrder: z.number().int().default(0),
})

/** Portable single-template JSON. Publishing and internal IDs are chosen in the editor. */
export const StyleLibraryImportSchema = StyleLibraryAdminInputSchema.pick({
  name: true, summary: true, imagePrompt: true, imageNegative: true,
  videoPrompt: true, videoNegative: true, referenceNotes: true, coverUrl: true, previewUrls: true,
}).strict()
export type StyleLibraryImport = z.infer<typeof StyleLibraryImportSchema>

export const StyleLibraryAdminListResponseSchema = z.object({ items: z.array(StyleLibraryItemSchema) })
export const StyleLibraryTagsResponseSchema = z.object({ items: z.array(StyleLibraryTagSchema) })
export const StyleLibraryTagResponseSchema = z.object({ item: StyleLibraryTagSchema })
export const StyleLibraryDeleteResponseSchema = z.object({ success: z.literal(true) })

export type StyleLibraryItem = z.infer<typeof StyleLibraryItemSchema>
export type StyleLibraryStatus = z.infer<typeof StyleLibraryStatusSchema>
export type StyleLibraryMediaRole = z.infer<typeof StyleLibraryMediaRoleSchema>
export type StyleLibraryTag = z.infer<typeof StyleLibraryTagSchema>
export type StyleLibraryTagAdminInput = z.infer<typeof StyleLibraryTagAdminInputSchema>
export type StyleLibraryMedia = z.infer<typeof StyleLibraryMediaSchema>
export type StyleLibraryListQuery = z.infer<typeof StyleLibraryListQuerySchema>
export type ApplyStyleLibraryRequest = z.infer<typeof ApplyStyleLibraryRequestSchema>
export type StyleLibraryAdminInput = z.infer<typeof StyleLibraryAdminInputSchema>
export type StyleLibraryListResponse = z.infer<typeof StyleLibraryListResponseSchema>
export type StyleLibraryResponse = z.infer<typeof StyleLibraryResponseSchema>
export type StyleLibraryAdminListResponse = z.infer<typeof StyleLibraryAdminListResponseSchema>
export type StyleLibraryTagResponse = z.infer<typeof StyleLibraryTagResponseSchema>
export type StyleLibraryTagsResponse = z.infer<typeof StyleLibraryTagsResponseSchema>
export type StyleLibraryDeleteResponse = z.infer<typeof StyleLibraryDeleteResponseSchema>
