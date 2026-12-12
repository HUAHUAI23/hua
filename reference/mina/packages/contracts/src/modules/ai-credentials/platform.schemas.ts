/** Defines public and administrator-facing platform AI credential settings. */
import { z } from 'zod'

import { AiCapabilitySchema, AiCapabilitySettingSchema, AiCredentialSchema } from './credential.schemas'

export const PublicAiPlatformSettingsSchema = z.object({
  byokEnabled: z.boolean(),
  systemCredentialsEnabled: z.boolean(),
  creditBillingEnabled: z.boolean(),
  revision: z.number().int().nonnegative(),
  source: z.enum(['env', 'database']),
  updatedAt: z.string().datetime().optional(),
  /** The growth master switch, so the workspace shows membership pages only while it is on. */
  growthEnabled: z.boolean().optional(),
  /** The creative market switch: its entries show only while it is on. */
  marketEnabled: z.boolean().optional(),
  /**
   * Whether this account sees credits: platform AI on, the market on, or credits left to spend.
   * Falls back to `creditBillingEnabled` when absent.
   */
  creditsVisible: z.boolean().optional(),
  /** Whether the community page has a code to show: the sidebar offers it only then. */
  communityVisible: z.boolean().optional(),
})

export const AiCredentialOverviewResponseSchema = z.object({
  items: z.array(AiCredentialSchema),
  settings: z.array(AiCapabilitySettingSchema).length(AiCapabilitySchema.options.length),
  platform: PublicAiPlatformSettingsSchema,
})

const capabilityCounts = z.object({
  image: z.number().int().nonnegative(),
  video: z.number().int().nonnegative(),
  llm: z.number().int().nonnegative(),
})

export const PlatformAiReadinessSchema = z.object({
  settings: PublicAiPlatformSettingsSchema,
  missingByCapability: capabilityCounts,
  invalidByCapability: capabilityCounts,
  activeSystemTaskCount: z.number().int().nonnegative(),
})

export const UpdatePlatformAiSettingsSchema = z.object({
  systemCredentialsEnabled: z.boolean(),
  expectedRevision: z.number().int().nonnegative(),
  force: z.boolean().default(false),
})

export const PublicAiPlatformSettingsResponseSchema = z.object({ item: PublicAiPlatformSettingsSchema })
export const PlatformAiReadinessResponseSchema = z.object({ item: PlatformAiReadinessSchema })

export type PublicAiPlatformSettings = z.infer<typeof PublicAiPlatformSettingsSchema>
export type PlatformAiReadiness = z.infer<typeof PlatformAiReadinessSchema>
export type UpdatePlatformAiSettings = z.infer<typeof UpdatePlatformAiSettingsSchema>
export type AiCredentialOverviewResponse = z.infer<typeof AiCredentialOverviewResponseSchema>
export type PublicAiPlatformSettingsResponse = z.infer<typeof PublicAiPlatformSettingsResponseSchema>
export type PlatformAiReadinessResponse = z.infer<typeof PlatformAiReadinessResponseSchema>
