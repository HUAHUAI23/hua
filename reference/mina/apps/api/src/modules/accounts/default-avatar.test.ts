import { expect, test } from 'bun:test'

import { DEFAULT_AVATAR_MIME_TYPE, generateDefaultAvatarSvg } from './default-avatar'

test('generates a deterministic svg avatar from the user id', () => {
  const first = generateDefaultAvatarSvg('user_7f0b')
  const second = generateDefaultAvatarSvg('user_7f0b')

  expect(first).toBe(second)
  expect(first.startsWith('<svg')).toBe(true)
  expect(first).toContain('viewBox="0 0 96 96"')
  expect(first).toContain('<rect width="96" height="96" fill="#')
  expect(first).not.toContain('<path')
  expect(first).not.toContain('<circle')
  expect(first).not.toContain('<text')
  expect(DEFAULT_AVATAR_MIME_TYPE).toBe('image/svg+xml')
})

test('gives different users pure color avatars from the Mina identity palette', () => {
  const svgs = Array.from({ length: 8 }, (_, index) => generateDefaultAvatarSvg(`user_${index}`))
  const colors = svgs.map((svg) => svg.match(/#(?:2f76d2|6b8e23|b07d2b|8a63d2|c4554d|1f7f7c|a02e6d|8a5a2b)/)?.[0])

  expect(new Set(svgs).size).toBe(svgs.length)
  expect(colors.every(Boolean)).toBe(true)
})
