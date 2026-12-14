import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { chromium } from 'playwright'
import { APP_ICON_VARIANTS, HUA_ICON_SOURCE } from '../scripts/render-app-icons.ts'

const DIST_ROOT = fileURLToPath(new URL('../dist', import.meta.url))

it('ships install metadata with the built web application', async () => {
  const index = await readFile(join(DIST_ROOT, 'index.html'), 'utf8')
  expect(index).toContain('<meta name="viewport" content="width=device-width, initial-scale=1" />')
  expect(index).toContain('<link rel="manifest" href="./manifest.webmanifest" />')
  expect(index).toContain('<link rel="apple-touch-icon" href="./apple-touch-icon.png" />')
  expect(index).toContain('<meta name="mobile-web-app-capable" content="yes" />')
  expect(index).toContain('<meta name="apple-mobile-web-app-title" content="Hua" />')
  // No `theme-color` here: `ThemePresenter` owns the single metadata node and
  // follows the resolved in-application theme, which a static media query
  // cannot. The manifest's `theme_color` covers the surrounding chrome before
  // the presenter runs, and `settings-chrome.e2e.ts` pins the live contract.

  const manifest: unknown = JSON.parse(await readFile(join(DIST_ROOT, 'manifest.webmanifest'), 'utf8'))
  // No `id`: a browser resolves an explicit `id` against the start URL's origin,
  // so only an absent `id`, which defaults to the resolved `start_url`, gives
  // each mount its own identity. `public-mount.e2e.ts` reads the resolved form.
  expect(manifest).toEqual({
    name: 'Hua',
    short_name: 'Hua',
    start_url: './',
    scope: './',
    // `standalone` keeps the phone's status bar; `fullscreen` hides it and the
    // navigation bar, which strands a chat surface with no clock or battery.
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    icons: [
      { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  })
})

it('ships decodable Hua icons with the intended corner treatment', async () => {
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage()
    for (const variant of APP_ICON_VARIANTS) {
      const image = await readFile(join(DIST_ROOT, variant.file))
      const result = await page.evaluate(async ({ source, size }) => {
        const image = new Image()
        image.src = source
        await image.decode()
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = size
        const context = canvas.getContext('2d')!
        context.drawImage(image, 0, 0)
        const { data } = context.getImageData(0, 0, size, size)
        return [image.naturalWidth, image.naturalHeight, data[3],
          data[((size / 2) * size + size / 2) * 4 + 3]]
      }, { source: `data:image/png;base64,${image.toString('base64')}`, size: variant.size })
      expect(result, variant.file).toEqual([variant.size, variant.size, variant.opaque ? 255 : 0, 255])
    }
  } finally {
    await browser.close()
  }
})

it('ships the canonical Hua favicon', async () => {
  const index = await readFile(join(DIST_ROOT, 'index.html'), 'utf8')
  const source = await readFile(HUA_ICON_SOURCE, 'utf8')
  for (const [scheme, file] of [['light', 'favicon.svg'], ['dark', 'favicon-dark.svg']] as const) {
    expect(index).toContain(`<link rel="icon" type="image/svg+xml" href="./${file}" media="(prefers-color-scheme: ${scheme})" />`)
    expect(await readFile(join(DIST_ROOT, file), 'utf8')).toBe(source)
  }
})
