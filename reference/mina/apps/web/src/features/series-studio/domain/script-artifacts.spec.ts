import { describe, expect, test } from 'bun:test'
import type { ChatMessage } from '@mina/contracts/modules/chat'

import { deriveScriptBatchArtifacts } from './script-artifacts'

const message = (input: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'parts'>): ChatMessage => ({
  accountId: 'account',
  createdAt: '2026-08-27T00:00:00.000Z',
  orderIndex: 1,
  role: 'assistant',
  status: 'sent',
  threadId: 'thread',
  updatedAt: '2026-08-27T00:00:00.000Z',
  ...input,
})

describe('deriveScriptBatchArtifacts', () => {
  test('keeps batch-linked document outputs as separate ordered artifact references', () => {
    const artifacts = deriveScriptBatchArtifacts([
      message({
        id: 'm2',
        parts: [{
          batch: { index: 2, label: '第 2 批剧本' },
          outline: [{ anchor: '第2集', level: 'episode', title: '转折' }],
          protocol: 'markdown',
          text: '第2集',
          type: 'document',
        }],
      }),
      message({
        id: 'm1',
        parts: [{
          batch: { index: 1, label: '第 1 批剧本' },
          outline: [{ anchor: '第1集', level: 'episode', title: '开端' }],
          protocol: 'markdown',
          text: '第1集',
          type: 'document',
        }],
      }),
    ])

    expect(artifacts.map((artifact) => [artifact.id, artifact.label])).toEqual([
      ['m1:0', '第 1 批剧本'],
      ['m2:0', '第 2 批剧本'],
    ])
    expect(artifacts.map((artifact) => artifact.outline[0]?.title)).toEqual(['开端', '转折'])
  })

  test('ignores ordinary screenplay revisions and unfinished output', () => {
    expect(deriveScriptBatchArtifacts([
      message({ id: 'revision', parts: [{ protocol: 'markdown', text: '改稿', type: 'document' }] }),
      message({
        id: 'streaming',
        parts: [{ batch: { index: 1, label: '第 1 批剧本' }, protocol: 'markdown', text: '草稿', type: 'document' }],
        status: 'streaming',
      }),
    ])).toEqual([])
  })
})
