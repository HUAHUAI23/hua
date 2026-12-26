/** Package the Hua desktop artwork as PNG representations in an Apple icon file. */
import { fileURLToPath } from 'node:url'
import { writeFile } from 'node:fs/promises'
import sharp from 'sharp'

function chunk(type, data) {
  const header = Buffer.alloc(8)
  header.write(type, 'ascii')
  header.writeUInt32BE(data.length + header.length, 4)
  return Buffer.concat([header, data])
}

const source = new URL('../../../../hua/brand/assets/hua-icon.png', import.meta.url)
const sizes = { icp4: 16, icp5: 32, icp6: 64, ic07: 128, ic08: 256, ic09: 512, ic10: 1024,
  ic11: 32, ic12: 64, ic13: 256, ic14: 512 }
const images = []
for (const [type, pixels] of Object.entries(sizes)) {
  images.push(chunk(type, await sharp(fileURLToPath(source)).resize(pixels, pixels).png().toBuffer()))
}
await writeFile(new URL('HuaComputerUse.icns', import.meta.url), chunk('icns', Buffer.concat(images)))
