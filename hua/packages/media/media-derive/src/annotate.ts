/** 只将校验过的数字与调色板颜色写进 SVG。文字通过独立的 Pango 图层合成。 */
import { annotationGeometry, ImageMarksSchema } from '@hua/contracts'
import type { OverlayOptions } from 'sharp'

/**
 * @param marks - 按绘制顺序排列的标注。
 * @param width - 定向后的图宽。
 * @param height - 定向后的图高。
 * @param fontfile - 随桌面端分发的中文字体，独立运行时可使用系统字体。
 * @returns 适用于原尺寸图片的透明图层。
 */
export async function annotationLayers(marks: unknown, width: number, height: number, fontfile?: string) {
  const { default: sharp } = await import('sharp')
  const layers: OverlayOptions[] = []
  let paths = ''
  const flush = () => {
    if (!paths) return
    layers.push({ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" fill="none" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`) })
    paths = ''
  }
  for (const mark of ImageMarksSchema.parse(marks)) {
    const { path, stroke, x, y, fontSize } = annotationGeometry(mark, width, height)
    if (mark.text === undefined) {
      paths += `<path stroke="${mark.color}" stroke-width="${stroke}" d="${path}"/>`
      continue
    }
    flush()
    const text = mark.text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    const glyphs = sharp({ text: {
      text: `<span foreground="${mark.color}">${text}</span>`,
      font: `Noto Sans CJK SC ${fontSize}`, ...(fontfile && { fontfile }), rgba: true,
    } })
    const left = Math.min(width - 1, Math.round(x))
    const top = Math.min(height - 1, Math.round(y))
    const size = await glyphs.metadata()
    const input = await glyphs.extract({
      left: 0, top: 0, width: Math.min(size.width, width - left), height: Math.min(size.height, height - top),
    }).png().toBuffer()
    layers.push({ input, left, top })
  }
  flush()
  return layers
}
