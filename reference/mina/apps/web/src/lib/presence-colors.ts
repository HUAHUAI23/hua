/**
 * Identity colors for live collaborators.
 *
 * These are the one place the product uses a color that is not a theme token: a peer's
 * color has to stay stable and distinguishable per user, so it cannot follow the surface
 * palette. The set is drawn from the ShareBrain chart ramp plus three neighbours, all deep
 * enough to carry white text and calm enough to sit inside the warm-neutral workspace, and
 * none so dark that a pill or avatar dissolves into the dark theme's page (3:1 or better).
 */
export const PRESENCE_PALETTE = [
  '#2f76d2',
  '#6b8e23',
  '#b07d2b',
  '#8a63d2',
  '#c4554d',
  '#1f7f7c',
  '#a02e6d',
  '#8a5a2b',
] as const

/** Stable per-key pick, so the same user keeps the same color across sessions and views. */
export const presenceColorForKey = (key: string): string => {
  const sum = Array.from(key).reduce((total, char) => total + char.charCodeAt(0), 0)
  return PRESENCE_PALETTE[sum % PRESENCE_PALETTE.length] ?? PRESENCE_PALETTE[0]
}
