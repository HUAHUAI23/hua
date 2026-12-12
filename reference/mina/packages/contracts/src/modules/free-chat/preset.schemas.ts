import { z } from 'zod'

import { FREE_CHAT_LIMITS as L } from './limits'

const isoDateTime = z.string().datetime()
const id = z.string().min(1)

export const FreeChatPresetSummarySchema = z.object({
  id,
  packId: id,
  name: z.string(),
  summary: z.string(),
  revision: z.number().int().positive(),
  sortOrder: z.number().int(),
  /** Protected preset content: usable, but unreadable without permission. */
  hidden: z.boolean(),
  updatedAt: isoDateTime,
})

export const FreeChatPresetSchema = FreeChatPresetSummarySchema.extend({
  systemPrompt: z.string(),
  /** Lanes still running an earlier revision of this preset. */
  lanesOnOlderRevision: z.number().int().nonnegative(),
})

export const FreeChatPackSchema = z.object({
  id,
  name: z.string(),
  description: z.string(),
  isDefault: z.boolean(),
  sortOrder: z.number().int(),
  /** `user`: personal; `system`: shared platform default; `market`: a licence shell (reserved). */
  source: z.enum(['user', 'market', 'system']),
  exportable: z.boolean(),
  presets: z.array(FreeChatPresetSummarySchema),
  updatedAt: isoDateTime,
})

const name = (max: number) => z.string().trim().min(1).max(max)

export const CreateFreeChatPackSchema = z.object({ name: name(L.packNameChars), description: z.string().trim().max(500).default('') })
export const UpdateFreeChatPackSchema = z.object({ name: name(L.packNameChars).optional(), description: z.string().trim().max(500).optional() })
  .refine(value => value.name !== undefined || value.description !== undefined, { message: 'Nothing to update.' })

export const PresetContentSchema = z.object({
  name: name(L.presetNameChars),
  summary: z.string().trim().max(L.presetSummaryChars).default(''),
  systemPrompt: z.string().max(L.systemPromptChars).default(''),
})
export const CreateFreeChatPresetSchema = PresetContentSchema
export const UpdateFreeChatPresetSchema = PresetContentSchema.partial().extend({ packId: id.optional() })
export const DuplicateFreeChatPresetSchema = z.object({ packId: id.optional() })
export const ReorderSchema = z.object({ ids: z.array(id).min(1).max(L.packsPerAccount * L.presetsPerPack) })

export const FREE_CHAT_PACK_EXPORT_VERSION = 'mina.free-chat-pack.v1' as const
export const FreeChatPackExportSchema = z.object({
  version: z.literal(FREE_CHAT_PACK_EXPORT_VERSION),
  // An unnamed pack (the account's default) exports with an empty name; the importer names it.
  pack: z.object({ name: z.string().trim().max(L.packNameChars).default(''), description: z.string().trim().max(500).default('') }).passthrough(),
  presets: z.array(z.object({
    name: name(L.presetNameChars),
    summary: z.string().trim().max(L.presetSummaryChars).default(''),
    systemPrompt: z.string().max(L.systemPromptChars).default(''),
  }).passthrough()).max(L.presetsPerPack),
}).passthrough()

export const ImportFreeChatPackSchema = z.object({ data: FreeChatPackExportSchema })
export const FreeChatPackImportPreviewSchema = z.object({
  name: z.string(),
  /** The name the imported pack will get when it collides with an existing one. */
  finalName: z.string(),
  presets: z.array(z.object({ name: z.string(), systemChars: z.number().int() })),
})

export const FreeChatPackListResponseSchema = z.object({ items: z.array(FreeChatPackSchema) })
export const FreeChatPackResponseSchema = z.object({ item: FreeChatPackSchema })
export const FreeChatPresetResponseSchema = z.object({ item: FreeChatPresetSchema })
export const FreeChatPackExportResponseSchema = z.object({ data: FreeChatPackExportSchema })
export const FreeChatPackImportPreviewResponseSchema = z.object({ item: FreeChatPackImportPreviewSchema })
export const FreeChatPackParamsSchema = z.object({ packId: id })
export const FreeChatPresetParamsSchema = z.object({ presetId: id })

export type FreeChatPack = z.infer<typeof FreeChatPackSchema>
export type FreeChatPreset = z.infer<typeof FreeChatPresetSchema>
export type FreeChatPresetSummary = z.infer<typeof FreeChatPresetSummarySchema>
export type FreeChatPackExport = z.infer<typeof FreeChatPackExportSchema>
export type FreeChatPackImportPreview = z.infer<typeof FreeChatPackImportPreviewSchema>
export type CreateFreeChatPresetInput = z.infer<typeof CreateFreeChatPresetSchema>
export type UpdateFreeChatPresetInput = z.infer<typeof UpdateFreeChatPresetSchema>
