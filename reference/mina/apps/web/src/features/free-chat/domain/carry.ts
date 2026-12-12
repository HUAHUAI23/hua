import type { CarryCompression, CarryForm, FreeChatLane, LaneCarryInput, ReferenceContent } from '@mina/contracts/modules/free-chat'

export type CarryMode = 'inherit' | 'recent' | 'none' | 'custom'
export type SourcePick = 'skip' | 'all' | 'recent' | 'turns'

export interface SourceChoice {
  pick: SourcePick
  turns: number
  userOrders: number[]
  /** Undefined follows the rule: same preset → turns, otherwise → reference. */
  form?: CarryForm
  content: ReferenceContent
}

export interface CarryChoice {
  mode: CarryMode
  sourceLaneId: string | undefined
  untilOrder?: number
  recentTurns: number
  sources: Record<string, SourceChoice>
}

/** The rule the server applies when no form is chosen (docs/design/free-chat/01 §3.3). */
export const defaultForm = (lane: Pick<FreeChatLane, 'preset'>, presetId: string | null): CarryForm =>
  (lane.preset?.id ?? null) === presetId ? 'turns' : 'reference'

export const toLaneCarry = (choice: CarryChoice): LaneCarryInput => {
  if (choice.mode === 'none' || (choice.mode !== 'custom' && !choice.sourceLaneId)) return { mode: 'none' }
  if (choice.mode === 'inherit') return { mode: 'inherit', sourceLaneId: choice.sourceLaneId!, ...(choice.untilOrder !== undefined ? { untilOrder: choice.untilOrder } : {}) }
  if (choice.mode === 'recent') return { mode: 'recent', sourceLaneId: choice.sourceLaneId!, turns: choice.recentTurns, ...(choice.untilOrder !== undefined ? { untilOrder: choice.untilOrder } : {}) }
  const sources = Object.entries(choice.sources).flatMap(([laneId, source]) => {
    if (source.pick === 'skip' || (source.pick === 'turns' && !source.userOrders.length)) return []
    const pick = source.pick === 'all' ? { kind: 'all' as const } : source.pick === 'recent' ? { kind: 'recent' as const, turns: source.turns } : { kind: 'turns' as const, userOrders: source.userOrders }
    return [{ laneId, pick, content: source.content, ...(source.form ? { form: source.form } : {}) }]
  })
  return sources.length ? { mode: 'custom', sources } : { mode: 'none' }
}

export const DEFAULT_COMPRESSION: CarryCompression = { keepRecentTurns: 2, detail: 'standard' }
