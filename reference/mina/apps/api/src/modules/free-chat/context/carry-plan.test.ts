import { describe, expect, test } from 'bun:test'

import type { LaneRecord, MessageMeta, ReferenceRecord } from '../free-chat.repository'
import { planCarry, rangesFor, referenceGroups } from './carry-plan'
import { isContextTurn, turnsFromMetas, type Turn } from './turns'

const meta = (id: string, laneId: string, role: 'user' | 'assistant', orderIndex: number, extra: Partial<MessageMeta> = {}): MessageMeta =>
  ({ id, laneId, role, status: 'sent', orderIndex, tokenEstimate: 10, preview: id, ...extra })

const lane = (id: string, presetId: string | undefined, seed: LaneRecord['seed'] = []): LaneRecord => ({
  id, accountId: 'a', threadId: 't', ordinal: 1, name: id, ...(presetId ? { presetId, presetRevision: 1 } : {}),
  carry: { mode: 'none' }, seed, seedTokenEstimate: 0, status: 'ready', createdAt: new Date(0).toISOString(),
})

// Lane A (preset p1): turns at 0, 4, 8. Lane B (preset p2): turns at 2, 6. Lane C (p1) seeded with A's first turn: turn at 10.
const metas = [
  meta('a0', 'A', 'user', 0), meta('a1', 'A', 'assistant', 1),
  meta('b2', 'B', 'user', 2), meta('b3', 'B', 'assistant', 3),
  meta('a4', 'A', 'user', 4), meta('a5', 'A', 'assistant', 5),
  meta('b6', 'B', 'user', 6), meta('b7', 'B', 'assistant', 7),
  meta('a8', 'A', 'user', 8), meta('a9', 'A', 'assistant', 9),
  meta('c10', 'C', 'user', 10), meta('c11', 'C', 'assistant', 11),
]
const turns = turnsFromMetas(metas)
const byLane = new Map<string, Turn[]>()
for (const turn of turns) byLane.set(turn.laneId, [...byLane.get(turn.laneId) ?? [], turn])
const lanes = new Map([['A', lane('A', 'p1')], ['B', lane('B', 'p2')], ['C', lane('C', 'p1', [{ laneId: 'A', fromOrder: 0, toOrder: 1 }])]])
const base = { lanes, turnsByLane: byLane, referencesByLane: new Map<string, ReferenceRecord[]>() }

describe('free chat carry planning', () => {
  test('pairs answers with their questions per lane and skips compression messages', () => {
    const withCompression = turnsFromMetas([...metas, meta('x12', 'C', 'user', 12, { firstPartType: 'compress_request' }), meta('x13', 'C', 'assistant', 13, { firstPartType: 'reference_summary' })])
    expect(withCompression.map(turn => turn.userOrder)).toEqual([0, 2, 4, 6, 8, 10])
    expect(withCompression.every(turn => turn.assistant?.orderIndex === turn.userOrder + 1)).toBe(true)
  })

  test('a failed answer is not context', () => {
    const [turn] = turnsFromMetas([meta('u', 'A', 'user', 0), meta('v', 'A', 'assistant', 1, { status: 'failed' })])
    expect(isContextTurn(turn!)).toBe(false)
  })

  test('inherit carries what the source lane sees: its seed, then its own turns', () => {
    const plan = planCarry({ ...base, carry: { mode: 'inherit', sourceLaneId: 'C' }, presetId: 'p1' })
    expect(plan.items.map(item => [item.turn.userOrder, item.form])).toEqual([[0, 'turns'], [10, 'turns']])
  })

  test('a lane on another preset travels as a reference transcript', () => {
    const plan = planCarry({ ...base, carry: { mode: 'inherit', sourceLaneId: 'C' }, presetId: 'p2' })
    expect(plan.items.map(item => item.form)).toEqual(['reference', 'reference'])
  })

  test('recent keeps the last turns of the source view', () => {
    const plan = planCarry({ ...base, carry: { mode: 'recent', sourceLaneId: 'A', turns: 2 }, presetId: 'p1' })
    expect(plan.items.map(item => item.turn.userOrder)).toEqual([4, 8])
  })

  test('custom picks from several lanes, dedupes and orders by time', () => {
    const plan = planCarry({ ...base, presetId: 'p1', carry: { mode: 'custom', sources: [
      { laneId: 'B', pick: { kind: 'all' }, content: 'answers' },
      { laneId: 'A', pick: { kind: 'turns', userOrders: [8, 0] }, content: 'both' },
      { laneId: 'A', pick: { kind: 'recent', turns: 1 }, content: 'both' },
    ] } })
    expect(plan.items.map(item => [item.turn.userOrder, item.form])).toEqual([[0, 'turns'], [2, 'reference'], [6, 'reference'], [8, 'turns']])
    expect(referenceGroups(plan.items)).toEqual([expect.objectContaining({ laneId: 'B', content: 'answers' })])
  })

  test('an explicit form overrides the preset rule', () => {
    const plan = planCarry({ ...base, presetId: 'p1', carry: { mode: 'custom', sources: [{ laneId: 'B', pick: { kind: 'all' }, form: 'turns', content: 'both' }] } })
    expect(plan.items.every(item => item.form === 'turns')).toBe(true)
  })

  test('compression keeps the most recent turns verbatim and folds the rest', () => {
    const plan = planCarry({ ...base, presetId: 'p1', carry: { mode: 'inherit', sourceLaneId: 'A' }, compress: { keepRecentTurns: 1, detail: 'standard' } })
    expect(plan.compressed.map(turn => turn.userOrder)).toEqual([0, 4])
    expect(plan.items.map(item => item.turn.userOrder)).toEqual([8])
  })

  test('a lane outside the conversation is rejected', () => {
    expect(() => planCarry({ ...base, carry: { mode: 'inherit', sourceLaneId: 'Z' } })).toThrow()
  })

  test('ranges merge only neighbouring picks of the same lane', () => {
    const a = byLane.get('A')!
    expect(rangesFor([a[0]!, a[1]!], byLane)).toEqual([{ laneId: 'A', fromOrder: 0, toOrder: 5 }])
    expect(rangesFor([a[0]!, a[2]!], byLane)).toEqual([{ laneId: 'A', fromOrder: 0, toOrder: 1 }, { laneId: 'A', fromOrder: 8, toOrder: 9 }])
  })
})
