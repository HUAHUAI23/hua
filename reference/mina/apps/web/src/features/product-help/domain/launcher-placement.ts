/** Where the launcher sits: an edge, a height along it, and whether it is hidden. Kept per browser. */
export interface LauncherPlacement { edge: 'left' | 'right'; y: number; hidden: boolean }

const KEY = 'mina.help.launcher'
export const DEFAULT_PLACEMENT: LauncherPlacement = { edge: 'left', y: 0.72, hidden: false }

export const readPlacement = (): LauncherPlacement => {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<LauncherPlacement> | null
    return {
      edge: value?.edge === 'right' ? 'right' : 'left',
      y: typeof value?.y === 'number' && value.y >= 0 && value.y <= 1 ? value.y : DEFAULT_PLACEMENT.y,
      hidden: value?.hidden === true,
    }
  } catch { return DEFAULT_PLACEMENT }
}
export const writePlacement = (placement: LauncherPlacement): void => {
  try { localStorage.setItem(KEY, JSON.stringify(placement)) } catch { /* private mode: placement lasts the session */ }
}

/** A drop snaps to the nearer side; the height stays where it was let go, inside the viewport. */
export const snap = (x: number, y: number, width: number, height: number): Pick<LauncherPlacement, 'edge' | 'y'> => ({
  edge: x > width / 2 ? 'right' : 'left',
  y: Math.min(0.95, Math.max(0.05, y / Math.max(1, height))),
})
