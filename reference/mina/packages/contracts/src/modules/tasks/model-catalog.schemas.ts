import { z } from 'zod'

import { BillingModeSchema } from '../ai-credentials/credential.schemas'
import { FrameSelectorSchema } from './frame-options.schemas'
import { TaskKindSchema } from './task.schemas'

export const TaskModelFieldSchema = z.object({
  key: z.string().min(1),
  label: z.string().min(1),
  kind: z.enum(['select', 'number', 'integer', 'boolean', 'slider', 'text']),
  section: z.enum(['basic', 'advanced']).default('advanced'),
  defaultValue: z.unknown().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  options: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
})

export const TaskModelDescriptorSchema = z.object({
  billingMode: BillingModeSchema,
  kind: TaskKindSchema,
  provider: z.string().min(1),
  model: z.string().min(1),
  displayName: z.string().min(1),
  capabilities: z.unknown(),
  defaults: z.record(z.string(), z.unknown()).default({}),
  fields: z.array(TaskModelFieldSchema).default([]),
  /**
   * How the model wants its output frame picked, when it offers the usual
   * resolution × aspect-ratio pair. Clients that understand it render one
   * picker for both axes; the matching entries in `fields` stay for the ones
   * that do not.
   */
  frame: FrameSelectorSchema.optional(),
  /**
   * Whether the model is currently selectable for new generations. A model is
   * available only when an active pricing rule exists for it; models without a
   * configured or currently-active price are surfaced with `available: false`
   * so the client can hide them from selection.
   */
  available: z.boolean().default(true),
})

export const TaskModelCatalogResponseSchema = z.object({
  items: z.array(TaskModelDescriptorSchema),
})

export type TaskModelCatalogResponse = z.infer<typeof TaskModelCatalogResponseSchema>
export type TaskModelDescriptor = z.infer<typeof TaskModelDescriptorSchema>
export type TaskModelField = z.infer<typeof TaskModelFieldSchema>
