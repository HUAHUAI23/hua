import { z } from 'zod'

import { splitFrameSelector, type FrameSelector } from './frame-options.schemas'

export const GOOGLE_VIDEO_ASPECT_RATIOS = ['16:9', '9:16'] as const
export const GOOGLE_VIDEO_DURATIONS = [4, 6, 8] as const
export const GOOGLE_VIDEO_PERSON_GENERATION = ['allow_all', 'allow_adult'] as const
export const GOOGLE_VIDEO_RESOLUTIONS = ['720p', '1080p', '4k'] as const

export const VOLCENGINE_VIDEO_RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9', 'adaptive'] as const
export const VOLCENGINE_VIDEO_RESOLUTIONS = ['480p', '720p', '1080p'] as const
export const VOLCENGINE_VIDEO_SERVICE_TIERS = ['default', 'flex'] as const

export const VOLCENGINE_VIDEO_FRAME: FrameSelector = splitFrameSelector({
  ratioKey: 'ratio',
  ratios: VOLCENGINE_VIDEO_RATIOS,
  resolutionKey: 'resolution',
  resolutions: VOLCENGINE_VIDEO_RESOLUTIONS,
})

export const GOOGLE_VIDEO_FRAME: FrameSelector = splitFrameSelector({
  ratioKey: 'aspectRatio',
  ratios: GOOGLE_VIDEO_ASPECT_RATIOS,
  resolutionKey: 'resolution',
  resolutions: GOOGLE_VIDEO_RESOLUTIONS,
})

export const VOLCENGINE_SEEDANCE_2_5_MODEL = 'doubao-seedance-2-5-260628'
export const VOLCENGINE_SEEDANCE_2_0_MINI_MODEL = 'doubao-seedance-2-0-mini-260615'
export const VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL = 'doubao-seedance-2-5-flash-261115'
export const VOLCENGINE_SEEDANCE_2_5_TASK_TYPES = ['auto', 'reference', 'edit', 'extend'] as const
export const VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS = ['mp4', 'mov'] as const
export const VOLCENGINE_SEEDANCE_2_5_DURATIONS = [-1, ...Array.from({ length: 27 }, (_, index) => index + 4)]
export const VOLCENGINE_SEEDANCE_2_0_MINI_DURATIONS = [-1, ...Array.from({ length: 12 }, (_, index) => index + 4)]
export const VOLCENGINE_SEEDANCE_2_5_FLASH_DURATIONS = VOLCENGINE_SEEDANCE_2_5_DURATIONS

const VOLCENGINE_SEEDANCE_20_MINI_RESOLUTIONS = ['480p', '720p'] as const
const VOLCENGINE_SEEDANCE_25_FLASH_RESOLUTIONS = ['480p', '720p'] as const

/** Seedance 2.0 mini has the 2.0 async request shape with its own capability limits. */
export const VolcengineSeedance20MiniParamsSchema = z.object({
  durationSeconds: z.union([z.literal(-1), z.number().int().min(4).max(15)]).default(5),
  generateAudio: z.boolean().default(true),
  ratio: z.enum(VOLCENGINE_VIDEO_RATIOS).default('16:9'),
  resolution: z.enum(VOLCENGINE_SEEDANCE_20_MINI_RESOLUTIONS).default('720p'),
  returnLastFrame: z.boolean().default(false),
  watermark: z.boolean().default(false),
  webSearch: z.boolean().default(false),
}).strict()

export type VolcengineSeedance20MiniParams = z.infer<typeof VolcengineSeedance20MiniParamsSchema>

/** Seedance 2.5 Flash keeps the 2.5 request shape but does not expose 1080p. */
export const VolcengineSeedance25FlashParamsSchema = z.object({
  durationSeconds: z.union([z.literal(-1), z.number().int().min(4).max(30)]).default(-1),
  generateAudio: z.boolean().default(true),
  omniReferenceTaskType: z.enum(VOLCENGINE_SEEDANCE_2_5_TASK_TYPES).default('auto'),
  outputFormat: z.enum(VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS).default('mp4'),
  ratio: z.enum(VOLCENGINE_VIDEO_RATIOS).default('adaptive'),
  resolution: z.enum(VOLCENGINE_SEEDANCE_25_FLASH_RESOLUTIONS).default('720p'),
  returnLastFrame: z.boolean().default(false),
  watermark: z.boolean().default(false),
  webSearch: z.boolean().default(false),
}).strict().superRefine((params, context) => {
  if ((params.omniReferenceTaskType === 'edit' || params.omniReferenceTaskType === 'extend') && params.ratio !== 'adaptive') {
    context.addIssue({ code: 'custom', path: ['ratio'], message: 'Seedance 2.5 Flash edit/extend requires adaptive ratio.' })
  }
  if (params.omniReferenceTaskType === 'edit' && params.durationSeconds !== -1) {
    context.addIssue({ code: 'custom', path: ['durationSeconds'], message: 'Seedance 2.5 Flash edit requires automatic duration (-1).' })
  }
})

export type VolcengineSeedance25FlashParams = z.infer<typeof VolcengineSeedance25FlashParamsSchema>

/** 2.5 不继承旧型号的固定镜头、离线推理及样片参数。 */
export const VolcengineSeedance25ParamsSchema = z.object({
  durationSeconds: z.union([z.literal(-1), z.number().int().min(4).max(30)]).default(-1),
  generateAudio: z.boolean().default(true),
  omniReferenceTaskType: z.enum(VOLCENGINE_SEEDANCE_2_5_TASK_TYPES).default('auto'),
  outputFormat: z.enum(VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS).default('mp4'),
  ratio: z.enum(VOLCENGINE_VIDEO_RATIOS).default('adaptive'),
  resolution: z.enum(VOLCENGINE_VIDEO_RESOLUTIONS).default('720p'),
  returnLastFrame: z.boolean().default(false),
  watermark: z.boolean().default(false),
  webSearch: z.boolean().default(false),
}).strict().superRefine((params, context) => {
  if ((params.omniReferenceTaskType === 'edit' || params.omniReferenceTaskType === 'extend') && params.ratio !== 'adaptive') {
    context.addIssue({ code: 'custom', path: ['ratio'], message: 'Seedance 2.5 edit/extend requires adaptive ratio.' })
  }
  if (params.omniReferenceTaskType === 'edit' && params.durationSeconds !== -1) {
    context.addIssue({ code: 'custom', path: ['durationSeconds'], message: 'Seedance 2.5 edit requires automatic duration (-1).' })
  }
})

export type VolcengineSeedance25Params = z.infer<typeof VolcengineSeedance25ParamsSchema>

export const GoogleVeoParamsSchema = z.object({
  aspectRatio: z.enum(GOOGLE_VIDEO_ASPECT_RATIOS).default('16:9'),
  durationSeconds: z.union([z.literal(4), z.literal(6), z.literal(8)]).default(8),
  personGeneration: z.enum(GOOGLE_VIDEO_PERSON_GENERATION).default('allow_all'),
  resolution: z.enum(GOOGLE_VIDEO_RESOLUTIONS).default('720p'),
})

export const VolcengineSeedanceParamsSchema = z.object({
  cameraFixed: z.boolean().optional(),
  durationSeconds: z.union([z.literal(-1), z.number().int().min(1)]).default(5),
  generateAudio: z.boolean().default(true),
  ratio: z.enum(VOLCENGINE_VIDEO_RATIOS).default('16:9'),
  resolution: z.enum(VOLCENGINE_VIDEO_RESOLUTIONS).default('720p'),
  returnLastFrame: z.boolean().default(false),
  serviceTier: z.enum(VOLCENGINE_VIDEO_SERVICE_TIERS).optional(),
  webSearch: z.boolean().default(false),
})

export type GoogleVeoParams = z.infer<typeof GoogleVeoParamsSchema>
export type VolcengineSeedanceParams = z.infer<typeof VolcengineSeedanceParamsSchema>
