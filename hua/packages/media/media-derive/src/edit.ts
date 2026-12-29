/** Non-destructive local image editing and crop geometry shared by Host services. */
import type { ImageMark } from '@hua/contracts'
import { z } from 'zod'
import type { ImageRuntime } from './image.ts'
import { assertLocalPath } from './local-path.ts'

/** Supported crop aspect presets across UI and Agent entrypoints. */
export const CROP_ASPECT_PRESETS = ['free', 'original', '1:1', '16:9', '9:16', '4:3', '3:4'] as const

/** Schema for crop aspect ratio presets. */
export const CropAspectPresetSchema = z.enum(CROP_ASPECT_PRESETS)

/** Crop aspect ratio preset identifier. */
export type CropAspectPreset = z.output<typeof CropAspectPresetSchema>

/** Fixed crop aspect ratios excluding free-form selection. */
export type FixedCropAspectPreset = Exclude<CropAspectPreset, 'free'>

/** Subject anchor positions used when computing an automatic aspect crop rectangle. */
export const CROP_ANCHORS = [
  'center', 'top', 'bottom', 'left', 'right', 'top_left', 'top_right', 'bottom_left', 'bottom_right',
] as const

/** Schema for subject anchor positions. */
export const CropAnchorSchema = z.enum(CROP_ANCHORS)

/** Subject anchor position identifier. */
export type CropAnchor = z.output<typeof CropAnchorSchema>

/** Integer pixel rectangle in auto-oriented image coordinates. */
export const CropRectSchema = z.strictObject({
  x: z.int().nonnegative(),
  y: z.int().nonnegative(),
  width: z.int().positive(),
  height: z.int().positive(),
})

/** Validated integer pixel crop rectangle. */
export type CropRect = Readonly<z.output<typeof CropRectSchema>>

/** Categories of non-destructive local image derivations recorded by Host lineage. */
export const IMAGE_EDIT_KINDS = ['crop', 'annotate', 'collage'] as const

/** Schema for local image derivation operation kinds. */
export const ImageEditKindSchema = z.enum(IMAGE_EDIT_KINDS)

/** Local image derivation operation kind. */
export type ImageEditKind = z.output<typeof ImageEditKindSchema>

/** Crop operation specification accepting an explicit pixel box or a fixed aspect preset. */
export const CropImageSpecSchema = z.strictObject({
  kind: z.literal('crop'),
  rect: CropRectSchema.optional(),
  aspect: CropAspectPresetSchema.optional(),
  anchor: CropAnchorSchema.optional(),
}).refine(spec => spec.rect !== undefined || (spec.aspect !== undefined && spec.aspect !== 'free'), {
  message: 'Crop requires an explicit rectangle or a fixed aspect ratio.',
})

/** Validated crop operation specification. */
export type CropImageSpec = Readonly<z.output<typeof CropImageSpecSchema>>

/** File-level image edit job executed in Node or the isolated image subprocess. */
export type ImageEditFileJob = ({
  readonly kind: 'annotate'
  readonly marks: ImageMark[]
  readonly fontfile?: string
} | CropImageSpec) & {
  readonly inputPath: string
  readonly outputPath: string
  readonly timeoutSeconds: number
}

/** Output measurements and resolved parameters produced by an image edit job. */
export interface EditedImageResult {
  readonly mime: 'image/png' | 'image/jpeg'
  readonly width: number
  readonly height: number
  readonly sourceWidth: number
  readonly sourceHeight: number
  readonly rect: CropRect
}

const ASPECT_PAIRS: Readonly<Record<Exclude<FixedCropAspectPreset, 'original'>, readonly [number, number]>> = {
  '1:1': [1, 1],
  '16:9': [16, 9],
  '9:16': [9, 16],
  '4:3': [4, 3],
  '3:4': [3, 4],
}

function assertPositiveDimensions(dimensions: { readonly width: number; readonly height: number }): void {
  if (
    !Number.isSafeInteger(dimensions.width)
    || dimensions.width <= 0
    || !Number.isSafeInteger(dimensions.height)
    || dimensions.height <= 0
  ) {
    throw new RangeError('Source image dimensions must be positive integers')
  }
}

/**
 * Validate that a crop rectangle stays strictly inside the oriented source image without upscaling.
 * @param source - Oriented source pixel dimensions.
 * @param rect - Candidate crop rectangle.
 * @returns Defensive copy of the validated integer crop rectangle.
 */
export function validateCropRect(
  source: { readonly width: number; readonly height: number },
  rect: CropRect,
): CropRect {
  assertPositiveDimensions(source)
  const parsed = CropRectSchema.parse(rect)
  if (parsed.x + parsed.width > source.width || parsed.y + parsed.height > source.height) {
    throw new RangeError('Crop rectangle exceeds source image bounds')
  }
  return { x: parsed.x, y: parsed.y, width: parsed.width, height: parsed.height }
}

/**
 * Compute the largest integer crop rectangle inside `source` for a fixed aspect ratio and subject anchor.
 * @param source - Oriented source pixel dimensions.
 * @param aspect - Target aspect preset excluding `free`.
 * @param anchor - Subject anchor placement within the available margin (defaults to `center`).
 * @returns Maximal bounded integer crop rectangle.
 */
export function computeAspectCropRect(
  source: { readonly width: number; readonly height: number },
  aspect: FixedCropAspectPreset,
  anchor: CropAnchor = 'center',
): CropRect {
  assertPositiveDimensions(source)
  const parsedAnchor = CropAnchorSchema.parse(anchor)
  if (aspect === 'original') {
    return { x: 0, y: 0, width: source.width, height: source.height }
  }
  const [rw, rh] = ASPECT_PAIRS[aspect]
  let width: number
  let height: number
  if (source.width * rh <= source.height * rw) {
    width = source.width
    height = Math.max(1, Math.min(source.height, Math.round((source.width * rh) / rw)))
  } else {
    height = source.height
    width = Math.max(1, Math.min(source.width, Math.round((source.height * rw) / rh)))
  }
  const leftAligned = parsedAnchor === 'left' || parsedAnchor === 'top_left' || parsedAnchor === 'bottom_left'
  const rightAligned = parsedAnchor === 'right' || parsedAnchor === 'top_right' || parsedAnchor === 'bottom_right'
  const topAligned = parsedAnchor === 'top' || parsedAnchor === 'top_left' || parsedAnchor === 'top_right'
  const bottomAligned = parsedAnchor === 'bottom' || parsedAnchor === 'bottom_left' || parsedAnchor === 'bottom_right'

  const x = leftAligned ? 0 : rightAligned ? source.width - width : Math.floor((source.width - width) / 2)
  const y = topAligned ? 0 : bottomAligned ? source.height - height : Math.floor((source.height - height) / 2)
  return { x, y, width, height }
}

const editedResultSchema = z.strictObject({
  mime: z.enum(['image/png', 'image/jpeg']),
  width: z.int().positive(),
  height: z.int().positive(),
  sourceWidth: z.int().positive(),
  sourceHeight: z.int().positive(),
  rect: CropRectSchema,
})

const files = {
  inputPath: z.string().min(1),
  outputPath: z.string().min(1),
  timeoutSeconds: z.int().positive(),
}
const editJobSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...files, ...CropImageSpecSchema.shape }),
  z.strictObject({ ...files, kind: z.literal('annotate'), marks: z.unknown(), fontfile: z.string().optional() }),
])

/**
 * Execute an image edit directly with `sharp` in ordinary Node or inside the isolated child worker.
 * Applies EXIF auto-orientation before extraction, never enlarges pixels, preserves PNG/WebP/GIF transparency,
 * and encodes opaque JPEG photographs at high quality without chroma subsampling loss.
 * @param rawJob - Validated file paths, crop specification, and timeout.
 * @returns Written image dimensions, MIME type, oriented source size, and resolved crop rectangle.
 */
export async function executeImageEdit(rawJob: ImageEditFileJob): Promise<EditedImageResult> {
  const job = editJobSchema.parse(rawJob)
  assertLocalPath(job.inputPath, 'Input path')
  assertLocalPath(job.outputPath, 'Output path')
  const spec = job.kind === 'annotate' ? job : CropImageSpecSchema.parse({
    kind: job.kind,
    ...(job.rect !== undefined ? { rect: job.rect } : {}),
    ...(job.aspect !== undefined ? { aspect: job.aspect } : {}),
    ...(job.anchor !== undefined ? { anchor: job.anchor } : {}),
  })

  const { default: sharp } = await import('sharp')
  const info = await sharp(job.inputPath, { failOn: 'error' }).metadata()
  const format = info.format
  if (format !== 'png' && format !== 'jpeg' && format !== 'webp' && format !== 'gif') {
    throw new Error('Unsupported raster image format')
  }
  const rawWidth = info.width
  const rawHeight = info.pageHeight ?? info.height
  if (!rawWidth || !rawHeight || rawWidth <= 0 || rawHeight <= 0) {
    throw new Error('Missing raster image dimensions')
  }
  const swapped = info.orientation !== undefined && info.orientation >= 5 && info.orientation <= 8
  const sourceWidth = swapped ? rawHeight : rawWidth
  const sourceHeight = swapped ? rawWidth : rawHeight
  const rect = spec.kind === 'annotate'
    ? { x: 0, y: 0, width: sourceWidth, height: sourceHeight }
    : spec.rect !== undefined
    ? validateCropRect({ width: sourceWidth, height: sourceHeight }, spec.rect)
    : computeAspectCropRect(
      { width: sourceWidth, height: sourceHeight },
      spec.aspect as FixedCropAspectPreset,
      spec.anchor ?? 'center',
    )

  const base = sharp(job.inputPath, { failOn: 'error', page: 0 })
    .autoOrient()
    .extract({ left: rect.x, top: rect.y, width: rect.width, height: rect.height })
    .timeout({ seconds: job.timeoutSeconds })

  if (spec.kind === 'annotate') {
    if (spec.fontfile) assertLocalPath(spec.fontfile, 'Font path')
    const { annotationLayers } = await import('./annotate.ts')
    base.composite(await annotationLayers(spec.marks, sourceWidth, sourceHeight, spec.fontfile))
  }
  const keepJpeg = spec.kind === 'crop' && format === 'jpeg' && !info.hasAlpha
  const mime = keepJpeg ? 'image/jpeg' as const : 'image/png' as const
  const encoded = keepJpeg
    ? base.jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
    : base.png({ compressionLevel: 9 })

  const output = await encoded.toFile(job.outputPath)
  return editedResultSchema.parse({
    mime,
    width: output.width,
    height: output.height,
    sourceWidth,
    sourceHeight,
    rect,
  })
}

const editWorker = `
  import { readFileSync } from 'node:fs'
  const { executeImageEdit } = await import(process.argv[1])
  const job = JSON.parse(readFileSync(0, 'utf8'))
  const result = await executeImageEdit(job)
  process.stdout.write(JSON.stringify(result))
`

/**
 * Run a non-destructive image edit in ordinary Node or via the isolated desktop `ImageRuntime` child process.
 * @param runtime - Desktop subprocess queue, or `undefined` in non-Electron Node hosts.
 * @param job - Local input/output paths, crop parameters, and deadline.
 * @param signal - Caller cancellation signal.
 * @returns Output dimensions, MIME type, oriented source dimensions, and applied crop rectangle.
 */
export async function runImageEdit(
  runtime: ImageRuntime | undefined,
  job: ImageEditFileJob,
  signal: AbortSignal,
): Promise<EditedImageResult> {
  signal.throwIfAborted()
  if (!runtime) {
    if (process.versions.electron) throw new Error('Image subprocess unavailable')
    return executeImageEdit(job)
  }
  const output = await runtime.run({
    worker: editWorker,
    moduleUrl: import.meta.url,
    input: job,
    maxBytes: 64 * 1024,
  }, signal)
  return editedResultSchema.parse(JSON.parse(output))
}
