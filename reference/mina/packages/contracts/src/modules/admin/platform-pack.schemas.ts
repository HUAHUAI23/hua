import { z } from 'zod'

const id = z.string().min(1)
const isoDateTime = z.string().datetime()

/**
 * The two prompt packs a platform ships. Both resolve their system
 * content from compiled sources rather than from stored rows, so a
 * platform default is an overlay on top of that compiled base and never
 * a rewrite of anyone's data.
 */
export const PlatformPackKindSchema = z.enum(['agent_prompt', 'script_method', 'free_chat'])

export const PlatformPackStatusSchema = z.object({
  kind: PlatformPackKindSchema,
  /** False means the compiled sources are still the default. */
  isOverridden: z.boolean(),
  /** Name of the package this default was promoted from, for provenance. */
  sourceName: z.string().trim().min(1).max(200).optional(),
  sourcePackageId: id.optional(),
  promotedAt: isoDateTime.optional(),
  promotedByUserId: id.optional(),
  promotedByName: z.string().trim().min(1).max(200).optional(),
  /**
   * Locales this default actually covers. An agent package spans every
   * locale by construction; a script method is authored in one, so the
   * others keep the compiled default and the console has to say so.
   */
  locales: z.array(z.string().min(1).max(20)).max(20).default([]),
  /** How much the current default carries, for a reviewable summary. */
  moduleCount: z.number().int().nonnegative(),
})

export const PlatformPackListResponseSchema = z.object({
  items: z.array(PlatformPackStatusSchema),
})

export const PlatformPackParamsSchema = z.object({
  kind: PlatformPackKindSchema,
})

/**
 * Promotion takes a whole package in every locale it defines, in one
 * action. Assembling a default locale by locale could ship a platform
 * whose Chinese and English behaviour disagree, and nobody would see it
 * until a run happened in the other language.
 */
export const PromotePlatformPackSchema = z.object({
  sourcePackageId: id,
})

export const PlatformPackResponseSchema = z.object({
  item: PlatformPackStatusSchema,
})

export type PlatformPackKind = z.infer<typeof PlatformPackKindSchema>
export type PlatformPackListResponse = z.infer<typeof PlatformPackListResponseSchema>
export type PlatformPackResponse = z.infer<typeof PlatformPackResponseSchema>
export type PlatformPackStatus = z.infer<typeof PlatformPackStatusSchema>
export type PromotePlatformPackRequest = z.infer<typeof PromotePlatformPackSchema>
