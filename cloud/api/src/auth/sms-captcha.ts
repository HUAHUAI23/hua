import { createHmac, randomInt } from 'node:crypto'
import { crc32, deflateSync } from 'node:zlib'

interface CaptchaStore {
  set(key: string, value: string, options: { EX: number }): Promise<string | null>
  getDel(key: string): Promise<string | null>
}

/** Each image belongs to one browser form and address. A wrong answer consumes it too. */
export function smsCaptcha(store: CaptchaStore, secret: Uint8Array, render = captchaPng) {
  const digest = (...parts: string[]) => createHmac('sha256', secret).update(JSON.stringify(parts)).digest('hex')
  const key = (ip: string, id: string) => 'sms:captcha:' + digest('address', ip, id)
  return {
    async issue(ip: string, id: string) {
      const answer = randomInt(100_000).toString().padStart(5, '0')
      const image = render(answer)
      const saved = await store.set(key(ip, id), digest('answer', id, answer), { EX: 180 })
      if (saved !== 'OK') throw new Error('Could not issue captcha')
      return image
    },
    async verify(token: string, ip: string) {
      const [id, answer, extra] = token.split('.', 3)
      if (!id || !answer || extra !== undefined) return false
      const expected = await store.getDel(key(ip, id))
      return expected === digest('answer', id, answer)
    },
  }
}

// Five-bit rows keep rendering independent of fonts installed in the API image.
const digits = [
  [14, 17, 17, 17, 17, 17, 14], [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 2, 4, 8, 31], [30, 1, 1, 14, 1, 1, 30],
  [2, 6, 10, 18, 31, 2, 2], [31, 16, 16, 30, 1, 1, 30],
  [6, 8, 16, 30, 17, 17, 14], [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14], [14, 17, 17, 15, 1, 2, 12],
]

function chunk(name: string, data: Buffer) {
  const result = Buffer.alloc(12 + data.length)
  result.writeUInt32BE(data.length)
  result.write(name, 4)
  data.copy(result, 8)
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
  return result
}

/** Render a grayscale PNG with jittered glyphs, without embedding answer text. */
export function captchaPng(answer: string) {
  const width = 160
  const height = 48
  const stride = width + 1
  const pixels = Buffer.alloc(stride * height, 245)
  for (let y = 0; y < height; y++) pixels[y * stride] = 0
  for (const [index, digit] of [...answer].entries()) {
    const top = randomInt(5, 16)
    const left = 9 + index * 30 + randomInt(-2, 3)
    const slope = randomInt(-3, 4) / 14
    const glyph = digits[Number(digit)]
    if (!glyph) throw new Error('Invalid captcha digit')
    for (const [row, bits] of glyph.entries()) {
      for (let y = row * 4; y < row * 4 + 4; y++) {
        const start = (top + y) * stride + left + Math.round((y - 14) * slope)
        for (let x = 0; x < 20; x++) {
          if (bits & (16 >> Math.floor(x / 4))) pixels[start + x] = 35
        }
      }
    }
  }
  for (let i = 0; i < 350; i++) pixels[randomInt(height) * stride + randomInt(1, stride)] = randomInt(60, 220)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ])
}
