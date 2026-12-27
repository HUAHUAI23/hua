/** Generate desktop application, welcome, and installer artwork from the selected Hua vectors. */
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import sharp from 'sharp'
import { brand } from '../src/brand.ts'

const root = resolve(import.meta.dirname, '../../..')
const installer = resolve(import.meta.dirname, '../installer/assets')
const app = await readFile(resolve(root, brand.assets.iconSvg))
await sharp(app).resize(1024).png().toFile(resolve(root, brand.assets.icon))

for (const dark of [false, true]) {
  const mark = await readFile(resolve(root, dark ? brand.assets.markDark : brand.assets.mark), 'utf8')
  const suffix = dark ? '-dark' : ''
  const ink = dark ? '#faf9f6' : '#1f1e1b'
  const name = brand.productName.toLowerCase()
  const welcome = `<svg xmlns="http://www.w3.org/2000/svg" width="472" height="40" viewBox="0 0 472 40">
  ${mark.trim().replace('<svg ', '<svg width="40" height="40" ')}
  <text x="50" y="31" fill="${ink}" font-family="Arial, sans-serif" font-size="30" font-weight="600">${name}</text>
</svg>
`
  await writeFile(resolve(import.meta.dirname, `../renderer/assets/welcome-brand${suffix}.svg`), welcome)
  for (const scale of [1, 2]) {
    const banner = `<svg xmlns="http://www.w3.org/2000/svg" width="${600 * scale}" height="${196 * scale}" viewBox="0 0 600 196">
      ${mark.replace('<svg ', '<svg x="240" y="16" width="120" height="120" ')}
      <text x="300" y="184" text-anchor="middle" fill="${ink}" font-family="Arial, sans-serif" font-size="36" font-weight="bold">${name}</text>
    </svg>`
    await sharp(Buffer.from(banner)).png().toFile(resolve(installer, `brand${suffix}${scale === 2 ? '-2x' : ''}.png`))
  }
}
await sharp(app).resize(120).extend({ top: 97, bottom: 97, left: 22, right: 22, background: '#ffffff' })
  .png().toFile(resolve(installer, 'uninstaller-sidebar.png'))
