import type { ChatService } from '../../chat/chat.service'

/** The slice of the chat runtime free chat drives; free chat never reaches into chat internals. */
export type FreeChatRuntime = Pick<ChatService,
  | 'createThread' | 'renameThread' | 'chooseThreadModel' | 'createMessage' | 'startConversationRun'
  | 'requeueAssistantVersion' | 'selectMessageVersion' | 'listMessageVersions' | 'cancelAssistantMessage'
  | 'editMessageParts' | 'getMessage'>

/** Removes whole conversations for good (messages, runs and traces cascade with the thread). */
export type ConversationPurger = (threadIds: readonly string[]) => Promise<void>
