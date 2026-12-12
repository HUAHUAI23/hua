import { z } from 'zod'

import {
  foldedFrameSelector,
  frameOptions,
  splitFrameSelector,
  type FrameSelector,
} from './frame-options.schemas'

export const GOOGLE_IMAGE_ASPECT_RATIOS = [
  '1:1',
  '1:4',
  '1:8',
  '2:3',
  '3:2',
  '3:4',
  '4:1',
  '4:3',
  '4:5',
  '5:4',
  '8:1',
  '9:16',
  '16:9',
  '21:9',
] as const

export const GOOGLE_IMAGE_SIZES = ['512', '1K', '2K', '4K'] as const

export const GOOGLE_IMAGE_PRO_ASPECT_RATIOS = [
  '1:1',
  '2:3',
  '3:2',
  '3:4',
  '4:3',
  '4:5',
  '5:4',
  '9:16',
  '16:9',
  '21:9',
] as const

export const GOOGLE_IMAGE_PRO_SIZES = ['1K', '2K', '4K'] as const

export const GOOGLE_IMAGE_FRAME: FrameSelector = splitFrameSelector({
  ratioKey: 'aspectRatio',
  ratios: GOOGLE_IMAGE_ASPECT_RATIOS,
  resolutionKey: 'imageSize',
  resolutions: GOOGLE_IMAGE_SIZES,
})

export const GOOGLE_IMAGE_PRO_FRAME: FrameSelector = splitFrameSelector({
  ratioKey: 'aspectRatio',
  ratios: GOOGLE_IMAGE_PRO_ASPECT_RATIOS,
  resolutionKey: 'imageSize',
  resolutions: GOOGLE_IMAGE_PRO_SIZES,
})

export const GoogleGeminiImageParamsSchema = z.object({
  aspectRatio: z.enum(GOOGLE_IMAGE_ASPECT_RATIOS).default('1:1'),
  count: z.number().int().min(1).max(16).default(1),
  imageSearch: z.boolean().default(false),
  imageSize: z.enum(GOOGLE_IMAGE_SIZES).default('1K'),
  includeThoughts: z.boolean().default(false),
  thinkingLevel: z.enum(['minimal', 'high']).optional(),
  webSearch: z.boolean().default(false),
})

export type GoogleGeminiImageParams = z.infer<typeof GoogleGeminiImageParamsSchema>

export const VOLCENGINE_SEEDREAM_5_PRO_MODEL = 'doubao-seedream-5-0-pro-260628'
export const VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS = ['1K', '1.5K', '2K'] as const
export const VOLCENGINE_SEEDREAM_5_PRO_PIXEL_SIZES = {
  '1K': ['1024x1024', '1152x864', '864x1152', '1424x800', '800x1424', '1248x832', '832x1248', '1568x672'],
  '1.5K': ['1536x1536', '1792x1344', '1344x1792', '2048x1152', '1152x2048', '1872x1248', '1248x1872', '2352x1008'],
  '2K': ['2048x2048', '2368x1776', '1776x2368', '2816x1584', '1584x2816', '2496x1664', '1664x2496', '3136x1344'],
} as const
export const VOLCENGINE_SEEDREAM_5_PRO_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'] as const
export const VOLCENGINE_SEEDREAM_5_PRO_SIZE_OPTIONS = [
  ...VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS.map((size) => ({ label: size, value: size })),
  ...VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS.flatMap((resolution) =>
    VOLCENGINE_SEEDREAM_5_PRO_PIXEL_SIZES[resolution].map((size, index) => ({
      label: `${resolution} · ${VOLCENGINE_SEEDREAM_5_PRO_RATIOS[index]} · ${size}`,
      value: size,
    })),
  ),
]

export const VOLCENGINE_SEEDREAM_5_PRO_SIZE_MATRIX: Record<string, Record<string, string>> =
  Object.fromEntries(VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS.map((resolution) => [
    resolution,
    Object.fromEntries(VOLCENGINE_SEEDREAM_5_PRO_RATIOS.flatMap((ratio, index) => {
      const size = VOLCENGINE_SEEDREAM_5_PRO_PIXEL_SIZES[resolution][index]
      return size ? [[ratio, size]] : []
    })),
  ]))

export const VOLCENGINE_SEEDREAM_5_PRO_FRAME: FrameSelector = foldedFrameSelector({
  resolutionKey: 'size',
  sizes: VOLCENGINE_SEEDREAM_5_PRO_SIZE_MATRIX,
})

/**
 * Layer decomposition takes a bare resolution label or `auto`, never a pixel
 * size, so its picker offers the resolution row alone.
 */
export const VOLCENGINE_SEEDREAM_5_PRO_LAYER_FRAME: FrameSelector = {
  ratios: [],
  resolutionKey: 'size',
  resolutions: frameOptions(['auto', ...VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS]),
}

/** Pro 的模式组合校验由前后端共用，输入图片数量等媒体约束在 spec 中校验。 */
export const VolcengineSeedreamProParamsSchema = z.object({
  count: z.literal(1).default(1),
  layerDecomposition: z.boolean().default(false),
  background: z.enum(['opaque', 'transparent']).default('opaque'),
  optimizePromptMode: z.enum(['standard', 'fast']).default('standard'),
  outputFormat: z.enum(['png', 'jpeg']).optional(),
  size: z.enum([...VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS, 'auto']).or(z.string().regex(/^\d+x\d+$/)).default('2K'),
  watermark: z.boolean().default(false),
}).strict().superRefine((params, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
  if (params.layerDecomposition) {
    if (/^\d+x\d+$/.test(params.size)) issue('size', 'Layer decomposition requires a resolution label or auto.')
  } else if (params.size === 'auto') {
    issue('size', 'Auto size is only supported for layer decomposition.')
  }
  if (params.background === 'transparent' && params.outputFormat === 'jpeg') {
    issue('outputFormat', 'Transparent image editing requires PNG output.')
  }
  if (/^\d+x\d+$/.test(params.size)) {
    const [width = 0, height = 0] = params.size.split('x').map(Number)
    const pixels = width * height
    if (!Number.isSafeInteger(pixels) || pixels < 921600 || pixels > 4624220 || width / height < 1 / 16 || width / height > 16) {
      issue('size', 'Seedream 5.0 Pro requires 921600–4624220 pixels and an aspect ratio between 1/16 and 16.')
    }
  }
})

export type VolcengineSeedreamProParams = z.infer<typeof VolcengineSeedreamProParamsSchema>

/** Seedream 5.5 supports the same named output sizes as Pro, but its request
 * contract and layer-decomposition controls are independent. Keep its frame
 * selector separate so a future upstream size change cannot affect Pro. */
export const VOLCENGINE_SEEDREAM_5_5_MODEL = 'doubao-seedream-5-5-261028'
export const VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS = ['1K', '1.5K', '2K'] as const
export const VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES = {
  '1K': ['1024x1024', '1152x864', '864x1152', '1424x800', '800x1424', '1248x832', '832x1248', '1568x672'],
  '1.5K': ['1536x1536', '1792x1344', '1344x1792', '2048x1152', '1152x2048', '1872x1248', '1248x1872', '2352x1008'],
  '2K': ['2048x2048', '2368x1776', '1776x2368', '2816x1584', '1584x2816', '2496x1664', '1664x2496', '3136x1344'],
} as const
export const VOLCENGINE_SEEDREAM_5_5_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'] as const
export const VOLCENGINE_SEEDREAM_5_5_SIZE_OPTIONS = [
  ...VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS.map((size) => ({ label: size, value: size })),
  ...VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS.flatMap((resolution) =>
    VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES[resolution].map((size, index) => ({
      label: `${resolution} · ${VOLCENGINE_SEEDREAM_5_5_RATIOS[index]} · ${size}`,
      value: size,
    })),
  ),
]
export const VOLCENGINE_SEEDREAM_5_5_SIZE_MATRIX: Record<string, Record<string, string>> =
  Object.fromEntries(VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS.map((resolution) => [
    resolution,
    Object.fromEntries(VOLCENGINE_SEEDREAM_5_5_RATIOS.flatMap((ratio, index) => {
      const size = VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES[resolution][index]
      return size ? [[ratio, size]] : []
    })),
  ]))
export const VOLCENGINE_SEEDREAM_5_5_FRAME: FrameSelector = foldedFrameSelector({
  resolutionKey: 'size',
  sizes: VOLCENGINE_SEEDREAM_5_5_SIZE_MATRIX,
})
export const VOLCENGINE_SEEDREAM_5_5_LAYER_FRAME: FrameSelector = {
  ratios: [],
  resolutionKey: 'size',
  resolutions: frameOptions(['auto', ...VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS]),
}

export const VolcengineSeedream55ParamsSchema = z.object({
  count: z.literal(1).default(1),
  layerDecomposition: z.boolean().default(false),
  maxImages: z.number().int().min(2).max(100).default(30),
  textRecognition: z.boolean().default(false),
  background: z.enum(['auto', 'transparent', 'opaque']).default('auto'),
  optimizePromptMode: z.literal('standard').default('standard'),
  outputFormat: z.enum(['png', 'jpeg']).default('png'),
  size: z.enum([...VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS, 'auto']).or(z.string().regex(/^\d+x\d+$/)).default('2K'),
  watermark: z.boolean().default(false),
}).strict().superRefine((params, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
  if (params.layerDecomposition) {
    if (/^\d+x\d+$/.test(params.size)) issue('size', 'Layer decomposition requires a resolution label or auto.')
    if (params.background !== 'auto') issue('background', 'Layer decomposition does not support background.')
  } else {
    if (params.size === 'auto') issue('size', 'Auto size is only supported for layer decomposition.')
    if (params.textRecognition) issue('textRecognition', 'Text recognition is only supported for layer decomposition.')
  }
  if (params.background === 'transparent' && params.outputFormat === 'jpeg') {
    issue('outputFormat', 'Transparent output requires PNG.')
  }
  if (/^\d+x\d+$/.test(params.size)) {
    const [width = 0, height = 0] = params.size.split('x').map(Number)
    const pixels = width * height
    if (!Number.isSafeInteger(pixels) || pixels < 921600 || pixels > 4624220 || width / height < 1 / 16 || width / height > 16) {
      issue('size', 'Seedream 5.5 requires 921600–4624220 pixels and an aspect ratio between 1/16 and 16.')
    }
  }
})

export type VolcengineSeedream55Params = z.infer<typeof VolcengineSeedream55ParamsSchema>

/**
 * OpenAI GPT Image, served by the Images API. One request generates when no image is attached and
 * edits (`/images/edits`) when one is, so the canvas node keeps a single model for both modes.
 */
export const OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL = 'gpt-image-2.5-sunburst'
export const OPENAI_GPT_IMAGE_2_5_FLARE_MODEL = 'gpt-image-2.5-flare'
export const OPENAI_IMAGE_MODELS = [
  OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL,
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
] as const

export const OPENAI_IMAGE_QUALITIES = ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export const OPENAI_IMAGE_BACKGROUNDS = ['auto', 'opaque', 'transparent'] as const
export const OPENAI_IMAGE_OUTPUT_FORMATS = ['png', 'jpeg', 'webp'] as const
export const OPENAI_IMAGE_MODERATIONS = ['auto', 'low'] as const
export const OPENAI_IMAGE_MAX_COUNT = 4
export const OPENAI_IMAGE_MAX_INPUT_IMAGES = 16

/**
 * Every cell obeys the documented custom-size rules: both edges divisible by 16, ratio within
 * 1:3–3:1, no edge above 3840 and 655,360–8,294,400 pixels. The 1K row holds the three sizes
 * OpenAI recommends; 4K sits in the range OpenAI still calls experimental.
 */
export const OPENAI_IMAGE_SIZE_MATRIX = {
  '1K': {
    '1:1': '1024x1024',
    '3:2': '1536x1024',
    '2:3': '1024x1536',
    '16:9': '1536x864',
    '9:16': '864x1536',
    '4:3': '1280x960',
    '3:4': '960x1280',
    '21:9': '1680x720',
  },
  '2K': {
    '1:1': '2048x2048',
    '3:2': '2304x1536',
    '2:3': '1536x2304',
    '16:9': '2560x1440',
    '9:16': '1440x2560',
    '4:3': '2304x1728',
    '3:4': '1728x2304',
    '21:9': '2688x1152',
  },
  '4K': {
    '1:1': '2880x2880',
    '3:2': '3456x2304',
    '2:3': '2304x3456',
    '16:9': '3840x2160',
    '9:16': '2160x3840',
    '4:3': '3264x2448',
    '3:4': '2448x3264',
    '21:9': '3808x1632',
  },
} as const

export const OPENAI_IMAGE_FRAME: FrameSelector = foldedFrameSelector({
  resolutionKey: 'size',
  sizes: OPENAI_IMAGE_SIZE_MATRIX,
})

const OPENAI_IMAGE_PIXEL_SIZE = /^(\d+)x(\d+)$/

/** Why a `WIDTHxHEIGHT` size breaks the GPT Image rules, or undefined when it is valid. */
export const openAiImageSizeIssue = (size: string): string | undefined => {
  const match = OPENAI_IMAGE_PIXEL_SIZE.exec(size)
  if (!match) return 'Size must be auto or WIDTHxHEIGHT.'
  const width = Number(match[1])
  const height = Number(match[2])
  if (width % 16 !== 0 || height % 16 !== 0) return 'Width and height must be multiples of 16.'
  if (Math.max(width, height) > 3840) return 'No edge may exceed 3840 pixels.'
  if (width / height > 3 || height / width > 3) return 'The aspect ratio must be between 1:3 and 3:1.'
  const pixels = width * height
  if (pixels < 655_360 || pixels > 8_294_400) return 'The image must have 655,360–8,294,400 pixels.'
  return undefined
}

/** Model-independent rules; per-model limits (quality tiers, transparency) live in the API spec. */
export const OpenAiImageParamsSchema = z.object({
  background: z.enum(OPENAI_IMAGE_BACKGROUNDS).default('auto'),
  count: z.number().int().min(1).max(OPENAI_IMAGE_MAX_COUNT).default(1),
  moderation: z.enum(OPENAI_IMAGE_MODERATIONS).default('auto'),
  /** JPEG and WebP only; kept but not sent when the format is PNG, so switching formats loses nothing. */
  outputCompression: z.number().int().min(0).max(100).optional(),
  outputFormat: z.enum(OPENAI_IMAGE_OUTPUT_FORMATS).default('png'),
  quality: z.enum(OPENAI_IMAGE_QUALITIES).default('medium'),
  size: z.literal('auto').or(z.string().regex(OPENAI_IMAGE_PIXEL_SIZE)).default('1024x1024'),
}).strict().superRefine((params, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
  if (params.size !== 'auto') {
    const sizeIssue = openAiImageSizeIssue(params.size)
    if (sizeIssue) issue('size', sizeIssue)
  }
  if (params.background === 'transparent' && params.outputFormat === 'jpeg') {
    issue('outputFormat', 'Transparent backgrounds require PNG or WebP output.')
  }
})

export type OpenAiImageParams = z.infer<typeof OpenAiImageParamsSchema>

/** GPT Image 2.6 uses a separate contract so legacy models and relay callers keep their limits.
 * This synchronous integration supports raster generation/edits. GIF, SVG, markup and streaming
 * require their own media/event and pricing support before they can be accepted here. */
export const OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL = 'gpt-image-2.6-sunburst'
export const OPENAI_GPT_IMAGE_2_6_FLARE_MODEL = 'gpt-image-2.6-flare'
export const OPENAI_GPT_IMAGE_2_6_MODELS = [
  OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
  OPENAI_GPT_IMAGE_2_6_FLARE_MODEL,
] as const
export const OPENAI_GPT_IMAGE_2_6_COMPLEXITIES = ['low', 'medium', 'high'] as const
export const OPENAI_GPT_IMAGE_2_6_MAX_COUNT = 10

export const GptImage26ParamsSchema = z.object({
  background: z.enum(OPENAI_IMAGE_BACKGROUNDS).default('auto'),
  complexity: z.enum(OPENAI_GPT_IMAGE_2_6_COMPLEXITIES).default('high'),
  count: z.number().int().min(1).max(OPENAI_GPT_IMAGE_2_6_MAX_COUNT).default(1),
  moderation: z.enum(OPENAI_IMAGE_MODERATIONS).default('auto'),
  outputCompression: z.number().int().min(0).max(100).optional(),
  outputFormat: z.enum(OPENAI_IMAGE_OUTPUT_FORMATS).default('png'),
  quality: z.enum(OPENAI_IMAGE_QUALITIES).default('auto'),
  size: z.literal('auto').or(z.string().regex(OPENAI_IMAGE_PIXEL_SIZE)).default('auto'),
}).strict().superRefine((params, ctx) => {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
  if (params.size !== 'auto') {
    const sizeIssue = openAiImageSizeIssue(params.size)
    if (sizeIssue) issue('size', sizeIssue)
  }
  if (params.background === 'transparent' && params.outputFormat === 'jpeg') {
    issue('outputFormat', 'Transparent output requires PNG or WebP.')
  }
  if (params.outputCompression !== undefined && params.outputFormat === 'png') {
    issue('outputCompression', 'Compression is supported only for JPEG and WebP.')
  }
})

export type GptImage26Params = z.infer<typeof GptImage26ParamsSchema>
