/** Web install icons are generated from the canonical Hua brand mark. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  HUA_ICON_SOURCE, ICON_OUTPUT_DIRECTORY, renderAppIcons,
} from '../scripts/render-app-icons.ts'
import { pngSize } from './png-size.ts'

describe('web install icons', () => {
  it('generates every Web icon from the canonical Hua asset at its declared edge', async () => {
    const source = await readFile(HUA_ICON_SOURCE, 'utf8')
    const generated = await renderAppIcons(source)
    for (const { variant, png } of generated) {
      expect(pngSize(png)).toEqual([variant.size, variant.size])
      expect(png).toEqual(await readFile(join(ICON_OUTPUT_DIRECTORY, variant.file)))
    }
    for (const suffix of ['', '-dark']) {
      expect(await readFile(join(ICON_OUTPUT_DIRECTORY, `favicon${suffix}.svg`)))
        .toEqual(await readFile(join(import.meta.dirname, '../../../hua/docs/design/logo', `mark${suffix}.svg`)))
    }
  })
})
