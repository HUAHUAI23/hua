/**
 * Every account starts with a quiet identity color instead of a generated face.
 * The palette mirrors the web collaboration colors so the default avatar remains
 * consistent with presence, sharing, and the rest of the neutral workbench.
 */
export const DEFAULT_AVATAR_MIME_TYPE = 'image/svg+xml'
export const DEFAULT_AVATAR_EXTENSION = 'svg'

const DEFAULT_AVATAR_COLORS = [
  '#2f76d2',
  '#6b8e23',
  '#b07d2b',
  '#8a63d2',
  '#c4554d',
  '#1f7f7c',
  '#a02e6d',
  '#8a5a2b',
] as const

const avatarColorForSeed = (seed: string): string => {
  const sum = Array.from(seed).reduce((total, character) => total + character.charCodeAt(0), 0)
  return DEFAULT_AVATAR_COLORS[sum % DEFAULT_AVATAR_COLORS.length] ?? DEFAULT_AVATAR_COLORS[0]
}

export const generateDefaultAvatarSvg = (seed: string): string => {
  const color = avatarColorForSeed(seed)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" fill="${color}"/></svg>`
}
