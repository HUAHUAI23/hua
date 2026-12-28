import type { SeekReport } from './media.ts'

/**
 * Drag a video element to the middle and play on from there.
 * @param element - `<video>` element with a stored media source.
 * @returns Times reported by the player; rejects when an expected media event does not arrive.
 */
export function playFromMiddle(element: Element): Promise<SeekReport>

/**
 * Save consecutive downloads without opening native dialogs.
 * @param electron - Electron main process APIs.
 * @param destinations - Absolute paths in download order.
 */
export function routeDownloads(electron: Pick<typeof import('electron'), 'session'>, destinations: string[]): void
