import { z } from 'zod'

import { ChainKeySchema } from './chain.schemas'
import { PromptModuleInputSchema, AgentPromptModuleSchema } from './prompt-module.schemas'
import { MarketOriginSchema, MarketShellSchema } from '../market/shell.schemas'

export const AgentPromptPackageSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).default(''),
  isActive: z.boolean(),
  isSystem: z.boolean().optional(),
  moduleCount: z.number().int().nonnegative(),
  /** Present on a package held through the creative market. */
  market: MarketShellSchema.optional(),
  origin: MarketOriginSchema.optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export const PromptPackageCreateModeSchema = z.enum(['copy_active', 'system_default', 'blank'])

export const CreatePromptPackageRequestSchema = z.object({
  description: z.string().trim().max(500).default(''),
  mode: PromptPackageCreateModeSchema.default('copy_active'),
  name: z.string().trim().min(1).max(120),
})

export const UpdatePromptPackageRequestSchema = z.object({
  description: z.string().trim().max(500).optional(),
  name: z.string().trim().min(1).max(120).optional(),
}).refine((value) => value.description !== undefined || value.name !== undefined, {
  message: 'At least one prompt package field must be updated.',
})

export const PromptPackageParamsSchema = z.object({
  packageId: z.string().min(1),
})

export const PromptPackageChainParamsSchema = PromptPackageParamsSchema.extend({
  chainKey: ChainKeySchema,
})

export const PromptPackageListResponseSchema = z.object({
  items: z.array(AgentPromptPackageSchema),
})

export const PromptPackageResponseSchema = z.object({
  item: AgentPromptPackageSchema,
})

export const PromptPackageDeleteResponseSchema = z.object({
  deleted: z.boolean(),
})

export const PromptPackageModuleListResponseSchema = z.object({
  items: z.array(AgentPromptModuleSchema),
  package: AgentPromptPackageSchema,
})

export const PromptPackagePreviewResponseSchema = z.object({
  chainKey: ChainKeySchema,
  packageId: z.string().min(1),
  prompt: z.string(),
})

export const PromptPackageExportModuleSchema = PromptModuleInputSchema.omit({ id: true })

export const PromptPackageExportChainSchema = z.object({
  chainKey: ChainKeySchema,
  locales: z.object({
    en: z.array(PromptPackageExportModuleSchema).max(50),
    'zh-Hans': z.array(PromptPackageExportModuleSchema).max(50),
  }),
})

export const PromptPackageExportSchema = z.object({
  chains: z.array(PromptPackageExportChainSchema),
  package: z.object({
    description: z.string().trim().max(500).default(''),
    name: z.string().trim().min(1).max(120),
  }).passthrough(),
  version: z.literal('mina.prompt-package.v1'),
})

export const ImportPromptPackageRequestSchema = z.object({
  activate: z.boolean().default(false),
  data: PromptPackageExportSchema,
})

export const PromptPackageExportResponseSchema = z.object({
  data: PromptPackageExportSchema,
})

export type AgentPromptPackage = z.infer<typeof AgentPromptPackageSchema>
export type CreatePromptPackageRequest = z.infer<typeof CreatePromptPackageRequestSchema>
export type ImportPromptPackageRequest = z.infer<typeof ImportPromptPackageRequestSchema>
export type PromptPackageCreateMode = z.infer<typeof PromptPackageCreateModeSchema>
export type PromptPackageDeleteResponse = z.infer<typeof PromptPackageDeleteResponseSchema>
export type PromptPackageExport = z.infer<typeof PromptPackageExportSchema>
export type PromptPackageExportResponse = z.infer<typeof PromptPackageExportResponseSchema>
export type PromptPackageListResponse = z.infer<typeof PromptPackageListResponseSchema>
export type PromptPackageModuleListResponse = z.infer<typeof PromptPackageModuleListResponseSchema>
export type PromptPackagePreviewResponse = z.infer<typeof PromptPackagePreviewResponseSchema>
export type PromptPackageResponse = z.infer<typeof PromptPackageResponseSchema>
export type UpdatePromptPackageRequest = z.infer<typeof UpdatePromptPackageRequestSchema>
