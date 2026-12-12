import { describe, expect, test } from 'bun:test'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import type { FreeChatAccountOutput, FreeChatConversationSummary, FreeChatLane, FreeChatOutputSummary } from '@mina/contracts/modules/free-chat'

import { toLaneCarry } from './carry'
import { groupConversations } from './conversation-groups'
import { formatTokens } from './format'
import { activeMention, mentionOptions, referenceTokens, removeMention } from './mention'
import { compressionIds, contextMarks, latestTurnIds, segmentCarry, segmentTimeline } from './timeline'

const at = '2026-10-23T10:00:00.000Z'
const message = (id: string, laneId: string, role: 'user' | 'assistant', orderIndex: number, parts: ChatMessage['parts'] = [{ type: 'text', text: id }]): ChatMessage =>
  ({ id, laneId, role, orderIndex, parts, status: 'sent', threadId: 't', accountId: 'a', createdAt: at, updatedAt: at })
const lane = (id: string, extra: Partial<FreeChatLane> = {}): FreeChatLane => ({
  id, ordinal: 1, name: id, preset: null, carry: { mode: 'none' }, status: 'ready', seed: [], references: [], autoCompaction: null, createdAt: at, ...extra,
})

const timeline = [
  message('u0', 'A', 'user', 0), message('a1', 'A', 'assistant', 1),
  message('u2', 'B', 'user', 2), message('a3', 'B', 'assistant', 3),
  message('u4', 'C', 'user', 4), message('a5', 'C', 'assistant', 5),
  message('u6', 'A', 'user', 6), message('a7', 'A', 'assistant', 7),
]

describe('free chat timeline', () => {
  test('consecutive messages of one lane form a segment', () => {
    expect(segmentTimeline(timeline).map(segment => [segment.laneId, segment.turns])).toEqual([['A', 1], ['B', 1], ['C', 1], ['A', 1]])
  })

  test('marks how each message reaches the active lane', () => {
    const active = lane('C', {
      seed: [{ laneId: 'A', fromOrder: 0, toOrder: 1 }],
      references: [{ position: 0, kind: 'transcript', sourceLabel: 'B', turnCount: 1, omittedTurns: 0, tokenEstimate: 1, sourceUserOrders: [2] }],
    })
    const marks = contextMarks(timeline, active)
    expect([...marks.entries()]).toEqual([['u0', 'turns'], ['a1', 'turns'], ['u2', 'reference'], ['a3', 'reference'], ['u4', 'own'], ['a5', 'own'], ['u6', 'none'], ['a7', 'none']])
    expect(segmentCarry(segmentTimeline(timeline)[0]!, marks)).toEqual({ mark: 'turns', turns: 1 })
  })

  test('folded turns read as compacted', () => {
    const marks = contextMarks(timeline, lane('A', { compaction: { seq: 1, upToOrder: 1, foldedTurns: 1, tokenEstimate: 1, trigger: 'auto', status: 'active', createdAt: at } }))
    expect(marks.get('u0')).toBe('compacted')
    expect(marks.get('u6')).toBe('own')
  })

  test('only the latest finished turn of a lane can be regenerated or edited in place', () => {
    expect(latestTurnIds(timeline, 'A')).toEqual({ user: 'u6', assistant: 'a7' })
    expect(latestTurnIds([...timeline, message('u8', 'A', 'user', 8)], 'A')).toEqual({})
  })
})

describe('free chat helpers', () => {
  test('groups conversations by recency', () => {
    const now = new Date('2026-10-23T12:00:00')
    const item = (id: string, when: string): FreeChatConversationSummary => ({ id, running: false, unread: false, createdAt: when, updatedAt: when, lastMessageAt: when })
    const groups = groupConversations([item('a', '2026-10-23T08:00:00'), item('b', '2026-10-22T08:00:00'), item('c', '2026-10-19T08:00:00'), item('d', '2026-09-01T08:00:00')], now)
    expect(groups.map(group => [group.key, group.items.map(entry => entry.id)])).toEqual([['today', ['a']], ['yesterday', ['b']], ['week', ['c']], ['earlier', ['d']]])
  })

  test('finds the @mention before the caret and removes it', () => {
    expect(activeMention('see @bio', 8)).toEqual({ start: 4, query: 'bio' })
    expect(activeMention('mail a@b', 8)).toBeUndefined()
    expect(activeMention('@x y', 4)).toBeUndefined()
    expect(removeMention('see @bio', { start: 4, query: 'bio' })).toBe('see ')
  })

  test('offers this conversation\'s outputs first, then other conversations\' it holds no current copy of', () => {
    const output = (id: string, name: string, extra: Partial<FreeChatOutputSummary> = {}): FreeChatOutputSummary =>
      ({ id, name, revision: 1, charCount: 10, preview: name, createdAt: at, updatedAt: at, ...extra })
    const foreign = (id: string, revision: number): FreeChatAccountOutput => ({ ...output(id, id, { revision }), conversationId: 'other' })
    const local = [output('o1', 'Bio'), output('o2', 'Plot'), output('copy', 'X', { origin: { outputId: 'f1', conversationId: 'other', revision: 1, available: true } })]
    const options = mentionOptions(local, [foreign('f1', 1), foreign('f2', 1), foreign('f3', 4)], [{ outputId: 'o2' }, { outputId: 'f2' }], '')
    expect(options.map(option => [option.kind, option.output.id])).toEqual([['local', 'o1'], ['local', 'copy'], ['foreign', 'f3']])
    // The same project's outputs form their own group, ahead of the rest.
    const inProject = { ...foreign('f4', 1), projectId: 'p1' }
    expect(mentionOptions([], [foreign('f3', 1), inProject], [], '', 8, 'p1').map(option => [option.kind, option.output.id])).toEqual([['project', 'f4'], ['foreign', 'f3']])
    // An origin newer than this conversation's copy is offered again, to bring the copy up to date.
    expect(mentionOptions(local, [foreign('f1', 2)], [], 'zzz').map(option => option.output.id)).toEqual(['f1'])
  })

  test('scales a reference\'s tokens from its preview', () => {
    expect(referenceTokens('abcd', 400)).toBe(100)
    expect(referenceTokens('', 400)).toBe(0)
  })

  test('builds the carry the server expects', () => {
    expect(toLaneCarry({ mode: 'recent', sourceLaneId: 'A', recentTurns: 3, sources: {} })).toEqual({ mode: 'recent', sourceLaneId: 'A', turns: 3 })
    expect(toLaneCarry({ mode: 'custom', sourceLaneId: 'A', recentTurns: 3, sources: {
      A: { pick: 'all', turns: 6, userOrders: [], content: 'both' },
      B: { pick: 'turns', turns: 6, userOrders: [], content: 'both' },
      C: { pick: 'recent', turns: 2, userOrders: [], content: 'answers', form: 'reference' },
    } })).toEqual({ mode: 'custom', sources: [
      { laneId: 'A', pick: { kind: 'all' }, content: 'both' },
      { laneId: 'C', pick: { kind: 'recent', turns: 2 }, content: 'answers', form: 'reference' },
    ] })
    expect(toLaneCarry({ mode: 'custom', sourceLaneId: undefined, recentTurns: 3, sources: {} })).toEqual({ mode: 'none' })
  })

  test('formats token estimates', () => {
    expect([formatTokens(860), formatTokens(8_400), formatTokens(128_000), formatTokens(1_200_000)]).toEqual(['860', '8.4K', '128K', '1.2M'])
  })
})

describe('free chat compression messages', () => {
  test('a summary still streaming is known by its request', () => {
    const request = message('r', 'L', 'user', 0, [{ type: 'compress_request', purpose: 'lane_summary', sourceLabel: 'x', turns: 2, detail: 'standard' }])
    const streaming = { ...message('s', 'L', 'assistant', 1), status: 'streaming' as const }
    expect([...compressionIds([request, streaming])]).toEqual(['r', 's'])
    expect(latestTurnIds([request, streaming], 'L')).toEqual({})
  })
})
