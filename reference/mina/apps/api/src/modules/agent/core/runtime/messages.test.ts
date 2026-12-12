import { describe, expect, test } from 'bun:test'
import type { ChatMessage } from '@mina/contracts/modules/chat'

import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import { shotCallMessages } from '../../chains/production/shared/shot-generation'
import { chainModelMessages, latestUserAttachmentContent } from './messages'

const deps = {
  attachmentReader: { toUserContent: async () => [] },
} as unknown as Parameters<typeof chainModelMessages>[0]

const base = {
  accountId: 'acct_1',
  createdAt: '2026-08-29T00:00:00.000Z',
  status: 'sent' as const,
  threadId: 'thread_1',
  updatedAt: '2026-08-29T00:00:00.000Z',
}

const storyboardText = '#shot 1 [sh_a1b2]\nduration: 12s\n---\nA long storyboard body.'

const history: ChatMessage[] = [
  {
    ...base,
    id: 'u1',
    orderIndex: 0,
    parts: [{ protocol: 'markdown', text: 'Pasted source material.', type: 'document' }],
    role: 'user',
  },
  {
    ...base,
    id: 'a1',
    orderIndex: 1,
    parts: [
      { protocol: 'storyboard', text: storyboardText, type: 'document' },
      { text: 'Storyboard document generated.', type: 'text' },
    ],
    role: 'assistant',
  },
  {
    ...base,
    id: 'u2',
    orderIndex: 2,
    parts: [{ text: 'Shot 5 is too wordy.', type: 'text' }],
    role: 'user',
  },
]

const input = { accountId: 'acct_1', history } as unknown as GenerateAssistantMessageInput

describe('chainModelMessages document parts', () => {
  test('full mode replays the assistant document verbatim', async () => {
    const messages = await chainModelMessages(deps, input, {
      documentParts: 'full',
      includeAttachments: false,
    })
    expect(messages[1]?.content).toContain(storyboardText)
  })

  test('reference mode collapses the assistant document but keeps the turn', async () => {
    const messages = await chainModelMessages(deps, input, {
      documentParts: 'reference',
      includeAttachments: false,
    })
    // The chain injects the current draft itself; history replaying it
    // would put two versions of the same document in front of the model.
    expect(messages[1]?.content).not.toContain(storyboardText)
    expect(messages[1]?.content).toContain(`${storyboardText.length} characters`)
    expect(messages[1]?.content).toContain('Storyboard document generated.')
    // What the user asked for is the reason history is here at all.
    expect(JSON.stringify(messages[2])).toContain('Shot 5 is too wordy.')
  })

  test('a document the user sent is source material, never an echo', async () => {
    const messages = await chainModelMessages(deps, input, {
      documentParts: 'reference',
      includeAttachments: false,
    })
    expect(JSON.stringify(messages[0])).toContain('Pasted source material.')
  })
})

describe('shotCallMessages', () => {
  test('puts the run-wide context ahead of the per-chain history', () => {
    expect(shotCallMessages('## Episode script\nBody.', [{ content: 'earlier', role: 'user' }]))
      .toEqual([
        { content: [{ text: '## Episode script\nBody.', type: 'text' }], role: 'user' },
        { content: 'earlier', role: 'user' },
      ])
  })

  test('stays empty when a run has neither', () => {
    expect(shotCallMessages(undefined, undefined)).toEqual([])
    expect(shotCallMessages('', [])).toEqual([])
  })
})

test('each attachment reaches the model with its number right before it', async () => {
  const reader = { attachmentReader: { toUserContent: async () => [
    { type: 'image', image: new Uint8Array([1]), mediaType: 'image/png' }, { type: 'image', image: new Uint8Array([2]), mediaType: 'image/png' },
  ] } } as unknown as Parameters<typeof latestUserAttachmentContent>[0]
  const input = { accountId: 'acct_1', userId: 'user_1', locale: 'zh-Hans', history: [{ ...base, id: 'm1', orderIndex: 0, role: 'user', parts: [
    { type: 'text', text: '图1是阿明，图2是阿强' }, { type: 'image', mediaObjectId: 'a' }, { type: 'image', mediaObjectId: 'b' },
  ] }] } as unknown as GenerateAssistantMessageInput
  const content = await latestUserAttachmentContent(reader, input)
  expect(content.map(part => part.type === 'text' ? part.text : part.type)).toEqual(['[附件 1｜upload_1]', 'image', '[附件 2｜upload_2]', 'image'])
})
