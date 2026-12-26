// Emit 48 RGB frames of a perspective-projected wireframe cube to FFmpeg.
const size = 320
for (let frame = 0; frame < 48; frame++) {
  const pixels = Buffer.alloc(size * size * 3, 20)
  const angle = frame * Math.PI / 24
  const vertices = Array.from({ length: 8 }, (_, index) => {
    const x = index & 1 ? 1 : -1
    const y = index & 2 ? 1 : -1
    const z = index & 4 ? 1 : -1
    const u = x * Math.cos(angle) - z * Math.sin(angle)
    const v = x * Math.sin(angle) + z * Math.cos(angle)
    const scale = 380 / (5 + v * Math.cos(0.4) + y * Math.sin(0.4))
    return [160 + u * scale, 160 + (y * Math.cos(0.4) - v * Math.sin(0.4)) * scale]
  })
  for (const [i, [x, y]] of vertices.entries()) {
    for (const bit of [1, 2, 4]) {
      if (i & bit) continue
      const [endX, endY] = vertices[i | bit]
      for (let step = 0; step <= size; step++) {
        const col = Math.round(x + (endX - x) * step / size)
        const row = Math.round(y + (endY - y) * step / size)
        for (const offset of [0, 1, size, size + 1]) {
          pixels.writeUIntBE(bit === 2 ? 0xffb845 : 0x3edbec, (row * size + col + offset) * 3, 3)
        }
      }
    }
  }
  process.stdout.write(pixels)
}
