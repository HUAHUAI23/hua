import type { AutoCompaction } from '@mina/contracts/modules/free-chat'

import type { MinaDbClient } from '../db/client'
import type { RealtimeBridge } from '../lib/realtime/realtime-bridge'
import { BridgedEventBus } from '../lib/realtime/bridged-event-bus'
import type { AccountsService } from '../modules/accounts/accounts.service'
import { purgeThreads } from '../modules/chat/chat-thread-purge.drizzle-repository'
import type { ChatServiceOptions } from '../modules/chat/chat.service'
import { FreeChatContextAssembler, type ContextWindowResolver } from '../modules/free-chat/context/assemble'
import { FreeChatCaches } from '../modules/free-chat/context/caches'
import { createRunSettlement } from '../modules/free-chat/context/settlement'
import { DrizzleFreeChatRepository } from '../modules/free-chat/free-chat.drizzle-repository'
import { InMemoryFreeChatEventBus, type FreeChatEventBus, type FreeChatEventEnvelope } from '../modules/free-chat/free-chat-events'
import { createFreeChatRoutes } from '../modules/free-chat/free-chat.routes'
import { FreeChatConversationsService } from '../modules/free-chat/services/conversations.service'
import { FreeChatLanesService } from '../modules/free-chat/services/lanes.service'
import { FreeChatMessagesService } from '../modules/free-chat/services/messages.service'
import { FreeChatNotifier } from '../modules/free-chat/services/notifier'
import { FreeChatOutputsService } from '../modules/free-chat/services/outputs.service'
import type { FreeChatRuntime } from '../modules/free-chat/services/ports'
import { FreeChatPresetsService } from '../modules/free-chat/services/presets.service'
import { FreeChatSystemPack, type FreeChatSystemPackReader } from '../modules/free-chat/system-prompt-pack'
import { FreeChatProjectsService } from '../modules/free-chat/services/projects.service'
import type { OperationGuard } from '../modules/security/operation-guard'

/**
 * Free chat (docs/design/free-chat) is composed in two halves around the chat runtime: the
 * context source and settlement hooks exist before `ChatService` (it calls them), the services
 * after it (they drive it).
 */
export const createFreeChatCore = (db: MinaDbClient, realtimeBridge: RealtimeBridge | undefined, platformDefaults?: FreeChatSystemPackReader,
  windows: ContextWindowResolver = { windowTokens: async () => undefined }) => {
  const repository = new DrizzleFreeChatRepository(db)
  const presets = new FreeChatPresetsService(repository, new FreeChatSystemPack(platformDefaults))
  const caches = new FreeChatCaches(repository)
  const local = new InMemoryFreeChatEventBus()
  const events: FreeChatEventBus = realtimeBridge
    ? new BridgedEventBus<FreeChatEventEnvelope>(local, realtimeBridge, 'free-chat:account', envelope => envelope.accountId)
    : local
  const notifier = new FreeChatNotifier(events, repository)
  const accountSettings = (accountId: string): Promise<AutoCompaction | undefined> => repository.getSettings(accountId)
  // Bound once the services exist; the chat runtime only calls these after startup.
  let lanes: FreeChatLanesService | undefined
  const laneChanged = (accountId: string, threadId: string, laneId: string) => { void lanes?.notifyLane(accountId, threadId, laneId).catch(() => undefined) }
  const chatOptions: Pick<ChatServiceOptions, 'conversationContext' | 'runSettled' | 'threadActivity'> = {
    conversationContext: new FreeChatContextAssembler({ repository, caches, windows, accountSettings, onCompaction: laneChanged }),
    runSettled: createRunSettlement({ repository, caches, laneChanged }),
    threadActivity: activity => { void notifier.conversation(activity.accountId, activity.threadId).catch(() => undefined) },
  }

  const attach = (input: { runtime: FreeChatRuntime; accounts: AccountsService; operationGuard?: OperationGuard }) => {
    lanes = new FreeChatLanesService(repository, input.runtime, caches, windows, notifier, accountSettings, presets)
    const outputs = new FreeChatOutputsService(repository, input.runtime, notifier)
    const messages = new FreeChatMessagesService(repository, input.runtime, caches, windows, notifier, outputs)
    const conversations = new FreeChatConversationsService(repository, input.runtime, lanes, messages, notifier, ids => purgeThreads(db, ids), presets)
    const projects = new FreeChatProjectsService(repository, notifier)
    return {
      routes: createFreeChatRoutes({ accounts: input.accounts, conversations, lanes, messages, outputs, presets, projects, events,
        ...(input.operationGuard ? { operationGuard: input.operationGuard } : {}) }),
      /** Scheduler phase: removes conversations deleted past the undo window. */
      maintenance: { advance: () => conversations.purgeDeleted() },
      services: { conversations, lanes, messages, outputs, presets, projects },
    }
  }

  return { chatOptions, attach, presets }
}

export type FreeChatModule = ReturnType<ReturnType<typeof createFreeChatCore>['attach']>
