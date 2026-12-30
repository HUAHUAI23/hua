import {roomSignals} from './agent-adapters/room-signals'
import type { WorkflowRunStatus } from '@mina/contracts/modules/workflows'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { AGENT_REF_NAMESPACE } from '@mina/contracts/modules/agent-kernel'
import { agentSessions } from '../db/schema'

import type { MinaDbClient } from '../db/client'
import { appLogger } from '../lib/logger/logger'
import type { AccountsService } from '../modules/accounts/accounts.service'
import { createCapabilityPacks } from '../modules/agent-capabilities'
import { JOB_KINDS } from '../modules/agent-capabilities/video-studio/ports'
import { createAgentCatalog } from '../modules/agent-apps/catalog'
import { createAgentKernel, type AgentKernel } from '../modules/agent-kernel/agent-kernel'
import { executionObserver } from '../modules/agent-kernel/execution-observations'
import { DrizzleAgentKernelRepository } from '../modules/agent-kernel/agent-kernel.drizzle-repository'
import { createAgentKernelRoutes } from '../modules/agent-kernel/kernel.routes'
import type { ObjectiveModelBudgetPort } from '../modules/agent-kernel/public/ports'
import type { KernelDeps, KernelLimits } from '../modules/agent-kernel/services/kernel-deps'
import type { ChatRepository } from '../modules/chat/chat.repository'
import type { ChatService, ChatServiceOptions } from '../modules/chat/chat.service'
import type { MediaCompositionObserver } from '../modules/media-compose/media-compositions.service'
import type { OperationGuard } from '../modules/security/operation-guard'
import {
  createAgentConversationDomain, createChainRunObserver, createMaterialReader, createTranscript, createTurnRunner,
} from './agent-adapters/conversation'
import { createProductionPorts, type ProductionAdapterDeps } from './agent-adapters/production'
import { createRoomPort, roomRoutes } from './agent-adapters/editroom'
import { createEditingRoutes } from './agent-adapters/production-editing-routes'

/**
 * Agents (docs/design/agent-plaza/08) are composed in two halves around the chat runtime, like
 * free chat: the conversation domain and the event hooks exist before `ChatService` and the
 * workflow services (they call them), the kernel after (it drives them). This file and its
 * adapters are the only place that knows both the kernel and the production modules.
 */
export const createAgentCore = (input: { chatRepository: Pick<ChatRepository, 'findMessageById'>; sessionsPerAccount: () => number; modelBudget?: ObjectiveModelBudgetPort }) => {
  let kernel: AgentKernel | undefined
  let resolveOwner: ((threadId: string) => Promise<AgentKernel | undefined>) | undefined
  const bound = () => kernel
  const settle = (kind: string, refId: string, status: 'succeeded' | 'failed' | 'cancelled') => {
    void bound()?.signals.targetSettled(kind, refId, status).catch(error => appLogger.error({ error, kind, refId }, 'Agent job signal failed.'))
  }
  const chatOptions: Pick<ChatServiceOptions, 'conversationDomains' | 'runObservers'> = {
    conversationDomains: { agent_session: createAgentConversationDomain({ kernel: bound, owner: thread => resolveOwner?.(thread) ?? Promise.resolve(kernel), chatRepository: input.chatRepository, runsPerAccount: input.sessionsPerAccount }) },
    runObservers: [createChainRunObserver(bound)],
  }

  const attach = (services: Omit<ProductionAdapterDeps, 'chat'> & {
    db: MinaDbClient
    chat: ChatService
    measureAudio:(accountId:string,mediaObjectId:string)=>Promise<unknown>
    accounts: AccountsService
    operationGuard?: OperationGuard
    /** Agents an operator offers; absent offers every first-party agent. */
    enabledAgents?: () => readonly string[] | undefined
    executionMode: NonNullable<KernelDeps['executionMode']>
    limits?: () => Partial<KernelLimits>
  }) => {
    const production = createProductionPorts({ ...services, publishEdit: async scope => {
      const sessions = await services.db.select({ threadId: agentSessions.threadId }).from(agentSessions)
        .where(and(eq(agentSessions.accountId, scope.accountId), isNull(agentSessions.deletedAt), sql`${agentSessions.workspaces}->'production'->'ref'->>'episodeId'=${scope.episodeId}`))
      for (const session of sessions) services.chat.publishSignal(session.threadId, { namespace: AGENT_REF_NAMESPACE, kind: 'session' })
    } })
    const observe = executionObserver(appLogger)
    const repository = new DrizzleAgentKernelRepository(services.db, observe)
    const runner = createTurnRunner(services.chat, services.db)
    const publish=roomSignals(services.db,(threadId,kind)=>services.chat.publishSignal(threadId,{namespace:AGENT_REF_NAMESPACE,kind}))
    const transcript=createTranscript(services.chat)
    const room = createRoomPort(services.db, { repository, runner, publish, overview: production.reader.overview, measureAudio:services.measureAudio })
    const packs = createCapabilityPacks({ production, room })
    const deps: KernelDeps = {
      repository, observe,
      executionMode: services.executionMode,
      catalog: createAgentCatalog(packs, services.enabledAgents),
      runner,
      transcript: {...transcript,signal:(session,kind)=>{
        transcript.signal(session,kind)
        if (session.linkedRoom) void publish(session.accountId,session.sessionId,kind,true)
      }},
      materials: createMaterialReader(services.chat),
      ...(input.modelBudget ? { modelBudget: input.modelBudget } : {}),
      logger: appLogger,
      ...(services.limits ? { limits: services.limits } : {}),
    }
    const editor = createAgentKernel(deps)
    kernel = createAgentKernel(deps)
    resolveOwner = async thread => (await repository.findSessionByThread(thread))?.agentKey === 'editroom' ? editor : kernel
    const routes = createAgentKernelRoutes({ accounts: services.accounts, kernel, ...(services.operationGuard ? { operationGuard: services.operationGuard } : {}) })
    routes.route('/', roomRoutes(services.accounts, room))
    if (production.editing) routes.route('/', createEditingRoutes({ accounts: services.accounts, session: (accountId, id, reviews) => kernel!.sessions.workspaceScope(accountId, id, reviews),
      withdraw: (accountId, id, gateId) => kernel!.gates.withdrawReview(accountId, id, gateId),
      accept: (accountId, userId, id, gateId) => kernel!.gates.resolve(accountId, userId, id, gateId, { decision: 'pass' }), editing: production.editing }))
    return {
      kernel, editor,
      routes,
      /** Scheduler phase: missed events, deadlines, deferred wakes, expired sessions. */
      maintenance: { advance: async () => {
        await room.sync().catch(error => appLogger.error({ error }, 'Editing room receipt synchronization failed.'))
        await kernel!.maintenance.advance()
      } },
    }
  }

  return {
    chatOptions, attach,
    /** A canvas run reached a terminal state. */
    onWorkflowRunStatus: (runId: string, status: WorkflowRunStatus) => {
      if (status === 'succeeded' || status === 'failed' || status === 'cancelled') settle(JOB_KINDS.run, runId, status)
    },
    onCompositionSettled: (event => settle(JOB_KINDS.composition, event.id, event.status)) satisfies MediaCompositionObserver,
    /** Rendered images reached their asset states (or will not): an agent's job may be waiting on them. */
    onImageSyncSettled: (jobIds: readonly number[]) => { for (const id of jobIds) settle(JOB_KINDS.imageSync, String(id), 'succeeded') },
  }
}

export type AgentModule = ReturnType<ReturnType<typeof createAgentCore>['attach']>
