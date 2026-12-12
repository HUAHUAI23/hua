import type { CarryCompression, CarryForm, LaneCarry, ReferenceContent, SeedRange } from '@mina/contracts/modules/free-chat'
import { FREE_CHAT_LIMITS } from '@mina/contracts/modules/free-chat'

import type { LaneRecord, ReferenceRecord } from '../free-chat.repository'
import { carryInvalid, limitReached } from '../free-chat-errors'
import { lastOrderOf, type Turn } from './turns'

/** One carried turn and how it travels. */
export interface CarryItem {
  turn: Turn
  form: CarryForm
  content: ReferenceContent
}

export interface CarryPlan {
  /** Carried turns, oldest first, each with its form. */
  items: CarryItem[]
  /** Reference blocks the source lane already had (inherit only). */
  copiedReferences: ReferenceRecord[]
  /** Turns that go into an AI summary instead (compress only), oldest first. */
  compressed: Turn[]
}

export interface CarryPlanInput {
  carry: LaneCarry
  compress?: CarryCompression
  /** The new lane's preset: turns from lanes on the same preset travel as real turns. */
  presetId?: string
  lanes: ReadonlyMap<string, LaneRecord>
  /** Each lane's own context turns, oldest first. */
  turnsByLane: ReadonlyMap<string, readonly Turn[]>
  referencesByLane: ReadonlyMap<string, readonly ReferenceRecord[]>
}

const sameRole = (left: string | undefined, right: string | undefined) => (left ?? null) === (right ?? null)

/** What a lane sees at a point: its frozen seed plus its own turns up to `untilOrder`. */
const viewOf = (input: CarryPlanInput, laneId: string, untilOrder?: number): Turn[] => {
  const lane = input.lanes.get(laneId)
  if (!lane) throw carryInvalid()
  const seeded = lane.seed.flatMap(range => (input.turnsByLane.get(range.laneId) ?? [])
    .filter(turn => turn.userOrder >= range.fromOrder && turn.userOrder <= range.toOrder))
  const own = (input.turnsByLane.get(laneId) ?? []).filter(turn => untilOrder === undefined || lastOrderOf(turn) <= untilOrder)
  return [...seeded, ...own]
}

/**
 * Resolve a carry choice into concrete turns (docs/design/free-chat/01 §3.2–3.3). Never recursive:
 * a lane's seed is already flat, so inheriting copies it and appends one more stretch.
 */
export const planCarry = (input: CarryPlanInput): CarryPlan => {
  const formFor = (turn: Turn, override?: CarryForm): CarryForm =>
    override ?? (sameRole(input.lanes.get(turn.laneId)?.presetId, input.presetId) ? 'turns' : 'reference')
  let picked: Array<{ turn: Turn; form?: CarryForm; content: ReferenceContent }> = []
  let copiedReferences: ReferenceRecord[] = []
  const carry = input.carry
  if (carry.mode === 'inherit' || carry.mode === 'recent') {
    const view = viewOf(input, carry.sourceLaneId, carry.untilOrder)
    picked = (carry.mode === 'recent' ? view.slice(-carry.turns) : view).map(turn => ({ turn, content: 'both' }))
    if (carry.mode === 'inherit') copiedReferences = [...input.referencesByLane.get(carry.sourceLaneId) ?? []]
  } else if (carry.mode === 'custom') {
    for (const source of carry.sources) {
      if (!input.lanes.has(source.laneId)) throw carryInvalid()
      const own = input.turnsByLane.get(source.laneId) ?? []
      const chosen = source.pick.kind === 'all' ? own
        : source.pick.kind === 'recent' ? own.slice(-source.pick.turns)
          : own.filter(turn => (source.pick as { userOrders: number[] }).userOrders.includes(turn.userOrder))
      picked.push(...chosen.map(turn => ({ turn, ...(source.form ? { form: source.form } : {}), content: source.content })))
    }
  }
  const seen = new Set<string>()
  const items = picked
    .filter(entry => !seen.has(entry.turn.user.id) && Boolean(seen.add(entry.turn.user.id)))
    .sort((left, right) => left.turn.userOrder - right.turn.userOrder)
    .map(entry => ({ turn: entry.turn, form: formFor(entry.turn, entry.form), content: entry.content }))
  if (!input.compress) return { items, copiedReferences, compressed: [] }
  const keep = Math.min(items.length, input.compress.keepRecentTurns)
  return { items: items.slice(items.length - keep), copiedReferences, compressed: items.slice(0, items.length - keep).map(item => item.turn) }
}

/**
 * Turn-form items as closed ranges per lane. Neighbouring picks merge only when no unpicked turn
 * of the same lane sits between them, so a range never carries a turn the user left out.
 */
export const rangesFor = (turns: readonly Turn[], turnsByLane: ReadonlyMap<string, readonly Turn[]>): SeedRange[] => {
  const ranges: Array<SeedRange & { index: number }> = []
  for (const turn of [...turns].sort((left, right) => left.userOrder - right.userOrder)) {
    const index = (turnsByLane.get(turn.laneId) ?? []).findIndex(candidate => candidate.userOrder === turn.userOrder)
    const previous = [...ranges].reverse().find(range => range.laneId === turn.laneId)
    if (previous && previous.index === index - 1 && ranges.at(-1) === previous) {
      previous.toOrder = lastOrderOf(turn); previous.index = index
      continue
    }
    ranges.push({ laneId: turn.laneId, fromOrder: turn.userOrder, toOrder: lastOrderOf(turn), index })
  }
  if (ranges.length > FREE_CHAT_LIMITS.seedRanges) throw limitReached('seed_ranges', FREE_CHAT_LIMITS.seedRanges)
  return ranges.map(({ index: _index, ...range }) => range)
}

/** Reference-form items grouped per origin lane, in order of first appearance. */
export const referenceGroups = (items: readonly CarryItem[]): Array<{ laneId: string; turns: Turn[]; content: ReferenceContent }> => {
  const groups = new Map<string, { laneId: string; turns: Turn[]; content: ReferenceContent }>()
  for (const item of items) {
    if (item.form !== 'reference') continue
    const group = groups.get(item.turn.laneId) ?? { laneId: item.turn.laneId, turns: [], content: item.content }
    group.turns.push(item.turn)
    groups.set(item.turn.laneId, group)
  }
  return [...groups.values()]
}
