/** Shared storyboard ordering checks for text parsing and plan compilation. */
import { ShotIdSchema, type ShotId } from '@hua/contracts'

/** A structural problem at a zero-based position in the supplied order. */
export interface OrderDiagnostic {
  code: 'duplicate_shot_number' | 'duplicate_shot_id' | 'missing_predecessor' | 'forward_predecessor' | 'predecessor_cycle'
  shotIndex: number
  value?: string
}

/**
 * @param shots Storyboard entries in document order.
 * @returns Duplicate numbers and IDs, invalid targets and all members of continuation cycles.
 */
export function checkShotOrder(shots: readonly { index: number; shotId?: string; predecessor?: string }[]): OrderDiagnostic[] {
  const diagnostics: OrderDiagnostic[] = []
  const numbers = new Map<number, number>()
  const ids = new Map<string, number>()
  for (const [shotIndex, shot] of shots.entries()) {
    const previousNumber = numbers.get(shot.index)
    if (previousNumber !== undefined) diagnostics.push({ code: 'duplicate_shot_number', shotIndex, value: String(shot.index) })
    else numbers.set(shot.index, shotIndex)
    if (shot.shotId) {
      if (ids.has(shot.shotId)) diagnostics.push({ code: 'duplicate_shot_id', shotIndex, value: shot.shotId })
      else ids.set(shot.shotId, shotIndex)
    }
  }
  const predecessors = new Map<number, number>()
  for (const [shotIndex, shot] of shots.entries()) {
    if (!shot.predecessor) continue
    const predecessorIndex = ids.get(shot.predecessor)
    if (predecessorIndex === undefined) {
      diagnostics.push({ code: 'missing_predecessor', shotIndex, value: shot.predecessor })
    } else {
      predecessors.set(shotIndex, predecessorIndex)
    }
  }
  const cycleReported = new Set<number>()
  const visited = new Set<number>()
  for (let start = 0; start < shots.length; start += 1) {
    if (visited.has(start)) continue
    const path: number[] = []
    const positions = new Map<number, number>()
    let cursor: number | undefined = start
    while (cursor !== undefined && !visited.has(cursor) && !positions.has(cursor)) {
      positions.set(cursor, path.length)
      path.push(cursor)
      cursor = predecessors.get(cursor)
    }
    if (cursor !== undefined) {
      const cycleStart = positions.get(cursor)
      if (cycleStart !== undefined) {
        for (const index of path.slice(cycleStart)) cycleReported.add(index)
      }
    }
    for (const index of path) visited.add(index)
  }
  for (const [shotIndex, shot] of shots.entries()) {
    const target = predecessors.get(shotIndex)
    if (cycleReported.has(shotIndex)) {
      diagnostics.push({ code: 'predecessor_cycle', shotIndex })
    } else if (target !== undefined && target > shotIndex && shot.predecessor) {
      diagnostics.push({ code: 'forward_predecessor', shotIndex, value: shot.predecessor })
    }
  }
  return diagnostics
}

/** Input errors that prevent constructing a graph with unique identities and ordered dependencies. */
export interface PlanOrderError {
  readonly ok: false
  readonly code: 'empty_plan' | 'duplicate_shot_number' | 'duplicate_shot_id' | 'missing_predecessor_shot'
    | 'forward_predecessor' | 'continuation_cycle'
  readonly offendingShotIds: readonly ShotId[]
}

/**
 * @param shots Ordered production drafts for one document.
 * @returns The first structural failure and affected shot IDs, or undefined for a usable order.
 */
export function planOrderError(shots: readonly {
  shotId: ShotId
  ordinal: number
  continuesFromShotId?: ShotId
}[]): PlanOrderError | undefined {
  if (!shots.length) return { ok: false, code: 'empty_plan', offendingShotIds: [] }
  const diagnostics = checkShotOrder(shots.map(({ ordinal, shotId, continuesFromShotId }) => ({
    index: ordinal, shotId, ...(continuesFromShotId && { predecessor: continuesFromShotId }),
  })))
  const first = diagnostics[0]
  if (!first) return
  const shot = shots[first.shotIndex]
  if (!shot) throw new RangeError('Invalid diagnostic position')
  switch (first.code) {
    case 'duplicate_shot_id':
      return { ok: false, code: first.code, offendingShotIds: [shot.shotId] }
    case 'duplicate_shot_number':
      return {
        ok: false, code: first.code,
        offendingShotIds: shots.filter(item => item.ordinal === shot.ordinal).map(item => item.shotId),
      }
    case 'predecessor_cycle': {
      const indices = new Set(diagnostics.filter(item => item.code === first.code).map(item => item.shotIndex))
      return {
        ok: false, code: 'continuation_cycle',
        offendingShotIds: shots.filter((_, index) => indices.has(index)).map(item => item.shotId),
      }
    }
    case 'missing_predecessor':
    case 'forward_predecessor':
      return {
        ok: false, code: first.code === 'missing_predecessor' ? 'missing_predecessor_shot' : first.code,
        offendingShotIds: [shot.shotId, ShotIdSchema.parse(first.value)],
      }
  }
}
