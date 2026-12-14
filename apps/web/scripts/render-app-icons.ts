/** Render the Web install icons from the canonical Hua desktop brand mark. */

import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Canonical Hua SVG used by Desktop, the Web mark, and generated install icons. */
export const HUA_ICON_SOURCE = fileURLToPath(new URL('../../../hua/brand/assets/hua-icon.svg', import.meta.url))

/** Directory containing the generated Web install icons. */
export const ICON_OUTPUT_DIRECTORY = fileURLToPath(new URL('../public/', import.meta.url))

/** One Web install icon and its output edge. */
export interface AppIconVariant {
  /** File name inside the Web public directory. */
  readonly file: string
  /** Square edge in pixels. */
  readonly size: number
  /** Back the rounded tile with an opaque square for platform masking. */
  readonly opaque?: true
}

/** Raster icons linked by the Web manifest and the Apple touch icon. */
export const APP_ICON_VARIANTS: readonly AppIconVariant[] = [
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 },
  { file: 'icon-maskable-512.png', size: 512, opaque: true },
  { file: 'apple-touch-icon.png', size: 180, opaque: true },
]

/**
 * Render all install icon sizes from the canonical brand SVG.
 * @param source - Complete Hua icon SVG document.
 * @returns PNG bytes for each manifest variant.
 */
export async function renderAppIcons(source: string): Promise<readonly { variant: AppIconVariant; png: Buffer }[]> {
  const { default: sharp } = await import('sharp')
  return Promise.all(APP_ICON_VARIANTS.map(async (variant) => {
    const image = sharp(Buffer.from(source)).resize(variant.size, variant.size)
    if (variant.opaque) image.flatten({ background: '#171923' })
    return { variant, png: await image.png().toBuffer() }
  }))
}

async function main(): Promise<void> {
  const source = await readFile(HUA_ICON_SOURCE, 'utf8')
  const icons = await renderAppIcons(source)
  await Promise.all(icons.map(({ variant, png }) => writeFile(resolve(ICON_OUTPUT_DIRECTORY, variant.file), png)))
  await Promise.all(['favicon.svg', 'favicon-dark.svg'].map(file => writeFile(resolve(ICON_OUTPUT_DIRECTORY, file), source)))
  console.info(`app icons: wrote ${icons.map(icon => icon.variant.file).join(', ')} and Hua favicons to ${ICON_OUTPUT_DIRECTORY}`)
}

if (process.argv[1] !== undefined && import.meta.filename === resolve(process.argv[1])) await main()
