import { expect, test } from 'bun:test'

import {
  CHAT_MESSAGE_TEXT_MAX_CHARS,
  ChatMessagePartSchema,
  CreateChatMessagePartSchema,
} from '../src/modules/chat/chat.schemas'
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
