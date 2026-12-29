/** 原图按 EXIF 方向显示后，以左上为原点，横纵坐标分别除以图宽和图高。 */
import { z } from 'zod'
import { MediaObjectIdSchema } from './ids.ts'

export const annotationColors = ['#ef3038', '#ffca14', '#13b96e', '#2884ff', '#ffffff', '#171717'] as const
const coordinate = z.number().min(0).max(1)
const point = z.strictObject({ x: coordinate, y: coordinate })
const mark = z.strictObject({
  kind: z.enum(['pen', 'ellipse', 'box', 'arrow', 'text']),
  color: z.enum(annotationColors),
  size: z.int().min(1).max(3),
  points: z.array(point).min(1).max(4096),
  text: z.string().max(200).regex(/^[^\p{Cc}]*$/u).optional(),
}).refine(({ kind, points, text }) => {
  if (kind === 'text') return points.length === 1 && Boolean(text?.trim())
  if (text !== undefined || points.length < 2) return false
  if (kind === 'pen') return true
  if (points.length !== 2) return false
  const [a, b] = points
  if (!a || !b) return false
  return kind === 'arrow' ? a.x !== b.x || a.y !== b.y : a.x !== b.x && a.y !== b.y
}, 'Invalid annotation geometry or text')

export const ImageMarksSchema = z.array(mark).min(1).max(128)
  .refine(marks => marks.reduce((sum, item) => sum + item.points.length, 0) <= 16384)
export const ImageAnnotationSchema = z.strictObject({
  original: MediaObjectIdSchema,
  marks: ImageMarksSchema,
})

export type ImageMark = z.infer<typeof mark>
export type ImageAnnotation = z.infer<typeof ImageAnnotationSchema>

/**
 * 将相对坐标转换为同一套预览和输出图元。文字原点是左上角。
 * @param item - 一条标注。
 * @param width - 定向后的像素宽度。
 * @param height - 定向后的像素高度。
 * @returns 像素位置、线宽、文字大小和不含用户文字的 SVG 路径。
 */
export function annotationGeometry(item: ImageMark, width: number, height: number) {
  const points = item.points.map(p => [p.x * width, p.y * height] as const)
  const [x, y] = points[0] ?? [0, 0]
  const [u, v] = points[1] ?? [x, y]
  const unit = Math.min(width, height) / 360
  const stroke = Math.max(0.5, unit) * (item.size + 1)
  const fontSize = Math.max(1, Math.round(unit * (10 + item.size * 5)))
  let path = ''
  switch (item.kind) {
    case 'pen': path = 'M' + points.join(' L'); break
    case 'ellipse': {
      const rx = Math.abs(x - u) / 2
      const ry = Math.abs(y - v) / 2
      path = `M${x} ${(y + v) / 2}a${rx} ${ry} 0 1 0 ${u - x} 0a${rx} ${ry} 0 1 0 ${x - u} 0Z`
      break
    }
    case 'box': path = `M${x} ${y}H${u}V${v}H${x}Z`; break
    case 'arrow': {
      const angle = Math.atan2(v - y, u - x)
      const length = Math.min(stroke * 5, Math.hypot(u - x, v - y) * 0.6)
      const wing = (a: number) => `${u - length * Math.cos(a)} ${v - length * Math.sin(a)}`
      path = `M${x} ${y}L${u} ${v}M${wing(angle - 0.5)}L${u} ${v} ${wing(angle + 0.5)}`
      break
    }
    case 'text': break
  }
  return { x, y, stroke, fontSize, path }
}
