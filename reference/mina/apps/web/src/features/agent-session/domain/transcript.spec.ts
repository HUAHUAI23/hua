import { describe, expect, test } from 'bun:test'
import type { ChatMessage, ChatMessagePart } from '@mina/contracts/modules/chat'

import { latestArtifactCards, referencedRecords, transcriptBlocks } from './transcript'

const message = (id: string, parts: ChatMessagePart[], role: ChatMessage['role'] = 'assistant'): ChatMessage => ({
  id, threadId: 't', accountId: 'a', role, status: 'sent', parts, orderIndex: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
}) as ChatMessage
const ref = (kind: string, id: string, extra: { label?: string; version?: number } = {}): ChatMessagePart => ({ type: 'ref', namespace: 'agent', kind, id, ...extra })

describe('agent transcript', () => {
  test('turns parts into blocks and drops what has nothing to show', () => {
    expect(transcriptBlocks(message('m1', [
      { type: 'text', text: 'Writing.' }, { type: 'text', text: '  ' },
      ref('gate', 'g1'), ref('job', 'j1'), ref('artifact', 'production:script', { version: 2, label: 'Script' }),
      ref('notice', 'wake:1'), ref('notice', 'n2', { label: 'Images 4/4 done' }), ref('artifact', 'broken'),
    ]))).toEqual([
      { kind: 'text', text: 'Writing.' }, { kind: 'gate', gateId: 'g1' }, { kind: 'job', jobId: 'j1' },
      { kind: 'artifact', pack: 'production', artifact: 'script', version: 2, label: 'Script' }, { kind: 'notice', text: 'Images 4/4 done' },
    ])
  })

  test('a reference of another namespace reads as its label only', () => {
    expect(transcriptBlocks(message('m1', [{ type: 'ref', namespace: 'other', kind: 'gate', id: 'x', label: 'Elsewhere' }, { type: 'ref', namespace: 'other', kind: 'gate', id: 'y' }])))
      .toEqual([{ kind: 'notice', text: 'Elsewhere' }])
  })

  test('the gates and jobs a conversation shows are listed once each, in order of appearance, and only from the agent namespace', () => {
    expect(referencedRecords([
      message('m1', [ref('gate', 'g1'), ref('job', 'j1'), { type: 'text', text: 'x' }]),
      message('m2', [ref('gate', 'g2'), ref('gate', 'g1'), ref('artifact', 'production:script'), { type: 'ref', namespace: 'other', kind: 'gate', id: 'g9' }]),
    ])).toEqual({ gates: ['g1', 'g2'], jobs: ['j1'] })
  })

  test('only the newest card of an artifact stays prominent', () => {
    const latest = latestArtifactCards([
      message('m1', [ref('artifact', 'production:script', { version: 1 })]),
      message('m2', [ref('artifact', 'production:storyboard', { version: 1 })]),
      message('m3', [ref('artifact', 'production:script', { version: 2 })]),
    ])
    expect([...latest]).toEqual([['production:script', 'm3'], ['production:storyboard', 'm2']])
  })
})
