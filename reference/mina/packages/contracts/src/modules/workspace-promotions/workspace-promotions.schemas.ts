import { z } from 'zod'

const Id = z.string().min(1).max(200)
const IsoDateTime = z.string().datetime({ offset: true })

export const WorkspacePromotionDestinationSchema = z.enum(['membership', 'credit_top_up'])
export const WorkspacePromotionCooldownSchema = z.enum(['3h', '6h', '1d'])
export const WorkspacePromotionThemeSchema = z.enum(['light', 'dark'])
export const WorkspacePromotionCropSchema = z.object({
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  width: z.number().positive(),
  height: z.number().positive(),
})

const MediaRefSchema = z.object({ mediaObjectId: Id, ownerAccountId: Id })
export const WorkspacePromotionImageSchema = z.object({
  output: MediaRefSchema,
  source: MediaRefSchema,
  crop: WorkspacePromotionCropSchema,
})
export const WorkspacePromotionImageSetSchema = z.object({
  light: WorkspacePromotionImageSchema.nullable(),
  dark: WorkspacePromotionImageSchema.nullable(),
})

const CopySchema = z.object({
  labelZhHans: z.string().trim().min(1).max(40),
  labelEn: z.string().trim().min(1).max(80),
})

const WorkspacePromotionModalShapeSchema = z.object({
  enabled: z.boolean(),
  destination: WorkspacePromotionDestinationSchema,
  cooldown: WorkspacePromotionCooldownSchema,
  copy: CopySchema,
  images: WorkspacePromotionImageSetSchema,
})

export const WorkspacePromotionModalSchema = WorkspacePromotionModalShapeSchema

export const WorkspacePromotionBannerSchema = z.object({
  enabled: z.boolean(),
  destination: WorkspacePromotionDestinationSchema,
  cooldown: WorkspacePromotionCooldownSchema,
  copy: CopySchema,
})

export const WorkspacePromotionsConfigSchema = z.object({
  modal: WorkspacePromotionModalSchema,
  banner: WorkspacePromotionBannerSchema,
})

const SaveImageSchema = z.object({
  outputMediaObjectId: Id,
  sourceMediaObjectId: Id,
  crop: WorkspacePromotionCropSchema,
})

const SaveImageSetSchema = z.object({
  light: SaveImageSchema.nullable(),
  dark: SaveImageSchema.nullable(),
})

const SaveModalSchema = z.object({
  enabled: z.boolean(),
  destination: WorkspacePromotionDestinationSchema,
  cooldown: WorkspacePromotionCooldownSchema,
  copy: CopySchema,
  images: SaveImageSetSchema,
})

export const SaveWorkspacePromotionsConfigSchema = z.object({
  modal: SaveModalSchema,
  banner: WorkspacePromotionBannerSchema,
  expectedRevision: z.number().int().nonnegative(),
})

export const AdminWorkspacePromotionsViewSchema = z.object({
  config: WorkspacePromotionsConfigSchema,
  revision: z.number().int().nonnegative(),
  updatedAt: IsoDateTime.optional(),
  imageUrls: z.object({ light: z.string().nullable(), dark: z.string().nullable() }),
})
export const AdminWorkspacePromotionsResponseSchema = z.object({ item: AdminWorkspacePromotionsViewSchema })

const PublicCopySchema = z.object({ labelZhHans: z.string(), labelEn: z.string() })
export const PublicWorkspacePromotionsSchema = z.object({
  revision: z.number().int().nonnegative(),
  modal: z.object({
    enabled: z.literal(true),
    destination: WorkspacePromotionDestinationSchema,
    cooldown: WorkspacePromotionCooldownSchema,
    copy: PublicCopySchema,
    imageUrls: z.object({ light: z.string(), dark: z.string() }),
  }).nullable(),
  banner: WorkspacePromotionBannerSchema.pick({ enabled: true, destination: true, cooldown: true }).extend({ copy: PublicCopySchema }).nullable(),
})
export const PublicWorkspacePromotionsResponseSchema = z.object({ item: PublicWorkspacePromotionsSchema })

export type WorkspacePromotionDestination = z.infer<typeof WorkspacePromotionDestinationSchema>
export type WorkspacePromotionCooldown = z.infer<typeof WorkspacePromotionCooldownSchema>
export type WorkspacePromotionTheme = z.infer<typeof WorkspacePromotionThemeSchema>
export type WorkspacePromotionCrop = z.infer<typeof WorkspacePromotionCropSchema>
export type WorkspacePromotionImage = z.infer<typeof WorkspacePromotionImageSchema>
export type WorkspacePromotionImageSet = z.infer<typeof WorkspacePromotionImageSetSchema>
export type WorkspacePromotionModal = z.infer<typeof WorkspacePromotionModalSchema>
export type WorkspacePromotionBanner = z.infer<typeof WorkspacePromotionBannerSchema>
export type WorkspacePromotionsConfig = z.infer<typeof WorkspacePromotionsConfigSchema>
export type SaveWorkspacePromotionsConfig = z.infer<typeof SaveWorkspacePromotionsConfigSchema>
export type AdminWorkspacePromotionsView = z.infer<typeof AdminWorkspacePromotionsViewSchema>
export type PublicWorkspacePromotions = z.infer<typeof PublicWorkspacePromotionsSchema>
