import { z } from 'zod'

import { ChainKeySchema } from './chain.schemas'
import { SupportedLocaleSchema } from '../../schemas/api-error.schemas'

export const AgentPromptModuleSchema = z.object({
  id: z.string().min(1),
  accountId: z.string().min(1),
  packageId: z.string().min(1),
  chainKey: ChainKeySchema,
  locale: SupportedLocaleSchema,
  name: z.string().trim().min(1).max(160),
  content: z.string().trim().min(1).max(50_000),
  isEnabled: z.boolean(),
  sortOrder: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export const PromptModuleInputSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(160),
  content: z.string().trim().min(1).max(50_000),
  isEnabled: z.boolean().default(true),
})

export const ReplacePromptModulesRequestSchema = z.object({
  items: z.array(PromptModuleInputSchema).max(50),
})

export const PromptModuleListResponseSchema = z.object({
  items: z.array(AgentPromptModuleSchema),
})

export const AppendPromptModuleSuggestionRequestSchema = z.object({
  chainKey: ChainKeySchema,
  content: z.string().trim().min(1).max(50_000),
  name: z.string().trim().min(1).max(160),
})

export const PromptPreviewResponseSchema = z.object({
  chainKey: ChainKeySchema,
  prompt: z.string().min(1),
})

export type AgentPromptModule = z.infer<typeof AgentPromptModuleSchema>
export type AppendPromptModuleSuggestionRequest = z.infer<typeof AppendPromptModuleSuggestionRequestSchema>
export type PromptModuleInput = z.infer<typeof PromptModuleInputSchema>
export type PromptModuleListResponse = z.infer<typeof PromptModuleListResponseSchema>
export type PromptPreviewResponse = z.infer<typeof PromptPreviewResponseSchema>
export type ReplacePromptModulesRequest = z.infer<typeof ReplacePromptModulesRequestSchema>
