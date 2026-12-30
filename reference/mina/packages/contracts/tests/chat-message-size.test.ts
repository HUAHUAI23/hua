import { expect, test } from 'bun:test'

import {
  CHAT_MESSAGE_TEXT_MAX_CHARS,
  ChatMessagePartSchema,
  CreateChatMessagePartSchema,
} from '../src/modules/chat/chat.schemas'
import { CreateAgentSessionSchema, SendAgentMessageSchema } from '../src/modules/agent-kernel'
import { CreateFreeChatConversationSchema } from '../src/modules/free-chat/conversation.schemas'
import { SendFreeChatMessageSchema } from '../src/modules/free-chat/lane.schemas'

test('free chat accepts the configured one-million-character message limit', () => {
  const text = '字'.repeat(CHAT_MESSAGE_TEXT_MAX_CHARS)
  expect(SendFreeChatMessageSchema.safeParse({ laneId: 'lane', parts: [{ type: 'text', text }] }).success).toBe(true)
  expect(ChatMessagePartSchema.safeParse({ type: 'text', text }).success).toBe(true)
})

test('free chat rejects content over one million characters while regular chat keeps its existing bound', () => {
  const freeChatText = '字'.repeat(CHAT_MESSAGE_TEXT_MAX_CHARS + 1)
  expect(SendFreeChatMessageSchema.safeParse({ laneId: 'lane', parts: [{ type: 'text', text: freeChatText }] }).success).toBe(false)

  const regularChatText = '字'.repeat(20_001)
  expect(CreateChatMessagePartSchema.safeParse({ type: 'text', text: regularChatText }).success).toBe(false)
})

test('regular chat continues accepting its current text limit', () => {
  const text = '字'.repeat(20_000)
  expect(CreateChatMessagePartSchema.safeParse({ type: 'text', text }).success).toBe(true)
})

test('free chat initial message validation uses the same one-million-character bound', () => {
  const text = '字'.repeat(CHAT_MESSAGE_TEXT_MAX_CHARS + 1)
  const result = CreateFreeChatConversationSchema.safeParse({ message: { parts: [{ type: 'text', text }] } })
  expect(result.success).toBe(false)
  if (!result.success) expect(result.error.issues[0]?.path).toEqual(['message', 'parts', 0, 'text'])
})

test('agent first and subsequent messages accept one million characters including joined parts', () => {
  for (const size of [20_001, CHAT_MESSAGE_TEXT_MAX_CHARS, CHAT_MESSAGE_TEXT_MAX_CHARS + 1]) {
    const message = { parts: [{ type: 'text', text: '字'.repeat(size) }] }
    const valid = size <= CHAT_MESSAGE_TEXT_MAX_CHARS
    expect(CreateAgentSessionSchema.safeParse({ agentKey: 'demo', message }).success).toBe(valid)
    expect(SendAgentMessageSchema.safeParse(message).success).toBe(valid)
  }
  const first = { type: 'text', text: '字'.repeat(CHAT_MESSAGE_TEXT_MAX_CHARS - 2) }
  const file = { type: 'file', mediaObjectId: 'doc' }
  expect(SendAgentMessageSchema.safeParse({ parts: [first, file, { type: 'text', text: '尾' }] }).success).toBe(true)
  expect(SendAgentMessageSchema.safeParse({ parts: [first, file, { type: 'text', text: '结尾' }] }).success).toBe(false)
})
