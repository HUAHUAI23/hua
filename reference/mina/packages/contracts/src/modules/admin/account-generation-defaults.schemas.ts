import { z } from 'zod'
import { GenerationProfileSchema, ImageGenerationDefaultsSchema, VideoGenerationDefaultsSchema } from '../agent/generation-profile.schemas'
import { TaskModelDescriptorSchema } from '../tasks/model-catalog.schemas'

/** Each layer can follow the layer below independently for images and video. */
export const AccountGenerationDefaultsConfigSchema = z.object({
  platformImageDefaults: ImageGenerationDefaultsSchema.nullable().default(null),
  platformVideoDefaults: VideoGenerationDefaultsSchema.nullable().default(null),
  imageDefaults: ImageGenerationDefaultsSchema.nullable().default(null),
  videoDefaults: VideoGenerationDefaultsSchema.nullable().default(null),
})
export const SaveAccountGenerationDefaultsSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  config: AccountGenerationDefaultsConfigSchema,
})
export const AccountGenerationDefaultsViewSchema = z.object({
  config: AccountGenerationDefaultsConfigSchema,
  defaults: GenerationProfileSchema,
  revision: z.number().int().nonnegative(),
  models: z.array(TaskModelDescriptorSchema),
})
export type AccountGenerationDefaultsConfig = z.infer<typeof AccountGenerationDefaultsConfigSchema>
export type SaveAccountGenerationDefaults = z.infer<typeof SaveAccountGenerationDefaultsSchema>
export type AccountGenerationDefaultsView = z.infer<typeof AccountGenerationDefaultsViewSchema>
