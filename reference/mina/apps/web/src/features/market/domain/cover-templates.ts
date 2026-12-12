import type { MarketKind } from '@mina/contracts/modules/market'

/**
 * Cover templates: flat, type-led artwork in the product's restrained manner. Script packages use
 * manuscript motifs, studio packages camera and storyboard motifs. Colours are the fixed artwork
 * palettes declared as `--market-cover-*` tokens.
 */
export type CoverTemplateId = 'manuscript' | 'columns' | 'typewriter' | 'viewfinder' | 'storyboard' | 'filmstrip'
export type CoverPaletteId = 'paper' | 'sage' | 'clay' | 'night' | 'slate' | 'ink'

export const COVER_TEMPLATES: Record<MarketKind, readonly CoverTemplateId[]> = {
  script: ['manuscript', 'columns', 'typewriter'],
  studio: ['viewfinder', 'storyboard', 'filmstrip'],
}
export const COVER_PALETTES: readonly CoverPaletteId[] = ['paper', 'sage', 'clay', 'night', 'slate', 'ink']

export interface CoverPalette { ground: string; ink: string; accent: string }

/** Reads a palette from the stylesheet; the renderer never declares a colour of its own. */
export const readPalette = (palette: CoverPaletteId): CoverPalette => {
  const style = getComputedStyle(document.documentElement)
  const read = (part: string) => style.getPropertyValue(`--market-cover-${palette}-${part}`).trim()
  return { ground: read('ground'), ink: read('ink'), accent: read('accent') }
}

/** Width and height of the two stored renditions (3:2). */
export const COVER_SIZES = { card: { width: 640, height: 427 }, hero: { width: 1500, height: 1000 } } as const

const withAlpha = (hex: string, alpha: number): string => {
  const value = hex.replace('#', '')
  const full = value.length === 3 ? value.split('').map(char => char + char).join('') : value
  const channel = (index: number) => Number.parseInt(full.slice(index, index + 2), 16)
  return `rgba(${channel(0)}, ${channel(2)}, ${channel(4)}, ${alpha})`
}

/** Draws a template at any size; every measure is relative so both renditions match. */
export function drawCover(context: CanvasRenderingContext2D, width: number, height: number, input: { template: CoverTemplateId; palette: CoverPalette; theme: string }) {
  const { palette } = input
  const unit = width / 100
  context.fillStyle = palette.ground
  context.fillRect(0, 0, width, height)
  context.lineWidth = Math.max(1, unit * 0.18)
  context.strokeStyle = withAlpha(palette.ink, 0.18)
  switch (input.template) {
    case 'manuscript': {
      // Ruled paper with a margin line and a few marginal marks.
      for (let y = height * 0.18; y < height * 0.92; y += unit * 3.2) line(context, unit * 6, y, width - unit * 6, y)
      context.strokeStyle = withAlpha(palette.accent, 0.55)
      line(context, unit * 14, height * 0.08, unit * 14, height * 0.94)
      context.fillStyle = withAlpha(palette.accent, 0.7)
      for (const y of [0.28, 0.46, 0.64]) context.fillRect(unit * 8, height * y, unit * 2.2, unit * 0.5)
      break
    }
    case 'columns': {
      // A scene sheet: two columns, scene numbers down the left.
      context.strokeStyle = withAlpha(palette.ink, 0.22)
      line(context, width * 0.5, height * 0.1, width * 0.5, height * 0.9)
      context.fillStyle = withAlpha(palette.ink, 0.35)
      context.font = `600 ${unit * 2.6}px Inter, sans-serif`
      for (let index = 0; index < 5; index += 1) context.fillText(String(index + 1).padStart(2, '0'), unit * 6, height * (0.2 + index * 0.13))
      context.strokeStyle = withAlpha(palette.ink, 0.12)
      for (let index = 0; index < 5; index += 1) line(context, unit * 12, height * (0.19 + index * 0.13), width * 0.46, height * (0.19 + index * 0.13))
      context.fillStyle = withAlpha(palette.accent, 0.8)
      context.fillRect(width * 0.54, height * 0.18, unit * 10, unit * 0.6)
      break
    }
    case 'typewriter': {
      // One oversized type mark and a carriage rule.
      context.fillStyle = withAlpha(palette.ink, 0.08)
      context.font = `600 ${height * 0.9}px Inter, sans-serif`
      context.fillText('A', width * 0.48, height * 0.86)
      context.strokeStyle = withAlpha(palette.accent, 0.7)
      context.lineWidth = unit * 0.5
      line(context, unit * 6, height * 0.2, width * 0.42, height * 0.2)
      break
    }
    case 'viewfinder': {
      // Frame corners and a centre mark.
      context.strokeStyle = withAlpha(palette.ink, 0.6)
      context.lineWidth = unit * 0.45
      const inset = unit * 7, arm = unit * 6
      for (const [x, y, dx, dy] of [[inset, inset, 1, 1], [width - inset, inset, -1, 1], [inset, height - inset, 1, -1], [width - inset, height - inset, -1, -1]] as const) {
        line(context, x, y, x + dx * arm, y)
        line(context, x, y, x, y + dy * arm)
      }
      context.strokeStyle = withAlpha(palette.accent, 0.8)
      line(context, width / 2 - unit * 2, height / 2, width / 2 + unit * 2, height / 2)
      line(context, width / 2, height / 2 - unit * 2, width / 2, height / 2 + unit * 2)
      break
    }
    case 'storyboard': {
      // Three panels, the first one marked.
      const top = height * 0.14, panelHeight = height * 0.36, gap = unit * 2.5
      const panelWidth = (width - unit * 12 - gap * 2) / 3
      context.strokeStyle = withAlpha(palette.ink, 0.4)
      for (let index = 0; index < 3; index += 1) context.strokeRect(unit * 6 + index * (panelWidth + gap), top, panelWidth, panelHeight)
      context.fillStyle = withAlpha(palette.accent, 0.35)
      context.fillRect(unit * 6, top, panelWidth, panelHeight)
      break
    }
    case 'filmstrip': {
      // Perforations along both edges.
      context.fillStyle = withAlpha(palette.ink, 0.85)
      context.fillRect(0, 0, width, unit * 6)
      context.fillRect(0, height - unit * 6, width, unit * 6)
      context.fillStyle = palette.ground
      for (let x = unit * 2; x < width; x += unit * 5) {
        context.fillRect(x, unit * 1.8, unit * 2.4, unit * 2.4)
        context.fillRect(x, height - unit * 4.2, unit * 2.4, unit * 2.4)
      }
      context.fillStyle = withAlpha(palette.accent, 0.9)
      context.fillRect(unit * 6, height * 0.3, unit * 1.2, height * 0.3)
      break
    }
  }
  // The theme word, set large at the bottom left: the cover's one piece of type.
  const theme = input.theme.trim().slice(0, 24)
  if (theme) {
    context.fillStyle = palette.ink
    let size = height * 0.14
    context.font = `600 ${size}px Inter, "PingFang SC", "Noto Sans SC", sans-serif`
    while (context.measureText(theme).width > width - unit * 16 && size > height * 0.06) {
      size -= height * 0.01
      context.font = `600 ${size}px Inter, "PingFang SC", "Noto Sans SC", sans-serif`
    }
    context.fillText(theme, unit * 8, height - unit * 9)
  }
}

function line(context: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  context.beginPath()
  context.moveTo(x1, y1)
  context.lineTo(x2, y2)
  context.stroke()
}

const toBlob = (canvas: HTMLCanvasElement, quality: number) => new Promise<Blob>((resolve, reject) => {
  canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Cover export failed.')), 'image/webp', quality)
})

/** Renders a template into the two stored renditions. */
export async function renderTemplateCover(input: { template: CoverTemplateId; palette: CoverPaletteId; theme: string }): Promise<{ card: Blob; hero: Blob }> {
  const palette = readPalette(input.palette)
  const render = async (size: { width: number; height: number }, quality: number) => {
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    drawCover(canvas.getContext('2d')!, size.width, size.height, { template: input.template, palette, theme: input.theme })
    return toBlob(canvas, quality)
  }
  return { card: await render(COVER_SIZES.card, 0.82), hero: await render(COVER_SIZES.hero, 0.86) }
}

/** Crops an uploaded image to 3:2 around the chosen centre and exports both renditions. */
export async function renderUploadedCover(file: Blob, focus: { x: number; y: number } = { x: 0.5, y: 0.5 }): Promise<{ card: Blob; hero: Blob }> {
  const bitmap = await createImageBitmap(file)
  const ratio = 3 / 2
  const sourceWidth = Math.min(bitmap.width, bitmap.height * ratio)
  const sourceHeight = sourceWidth / ratio
  const sx = Math.max(0, Math.min(bitmap.width - sourceWidth, focus.x * bitmap.width - sourceWidth / 2))
  const sy = Math.max(0, Math.min(bitmap.height - sourceHeight, focus.y * bitmap.height - sourceHeight / 2))
  const render = async (size: { width: number; height: number }, quality: number) => {
    const canvas = document.createElement('canvas')
    canvas.width = size.width
    canvas.height = size.height
    canvas.getContext('2d')!.drawImage(bitmap, sx, sy, sourceWidth, sourceHeight, 0, 0, size.width, size.height)
    return toBlob(canvas, quality)
  }
  const result = { card: await render(COVER_SIZES.card, 0.82), hero: await render(COVER_SIZES.hero, 0.86) }
  bitmap.close()
  return result
}
