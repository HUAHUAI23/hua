import {
  AgentCatalogResponseSchema, AgentCreateResponseSchema, AgentDirectActionResponseSchema, AgentDirectEstimateResponseSchema, AgentGatePageSchema, AgentJobPageSchema, AgentSendResponseSchema,
  AgentSessionListResponseSchema, AgentSessionResponseSchema, AgentExecutionPlanPageSchema,
  type AgentControlVersion, type AgentDirectAction, type AgentDirectEstimate,
  AgentWorkspaceViewResponseSchema, type CreateAgentSession, type ResolveAgentGate, type ResolveAgentUnknown, type SendAgentMessage, type UpdateAgentSession,
} from '@mina/contracts/modules/agent-kernel'
import { z } from 'zod'

import { apiClient, getApiClientHeaders } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'
import { getAgentChatClientId } from '../../chat-core/api/chat-ws'

const Ok = z.object({ ok: z.literal(true) })
const api = apiClient.api.agents
// The sender's own thread socket skips events that carry its client id.
const client = { headers: () => ({ ...getApiClientHeaders(), 'X-Mina-Client-Id': getAgentChatClientId() }) }
const session = (sessionId: string) => ({ param: { sessionId } })
type RecordQuery = { ids?: readonly string[]; cursor?: string; limit?: number }
const recordQuery = (query: RecordQuery) => ({ ...(query.ids?.length ? { ids: query.ids.join(',') } : {}), ...(query.cursor ? { cursor: query.cursor } : {}),
  ...(query.limit ? { limit: String(query.limit) } : {}) })

/** Every request the plaza and a session page make; message pages, retry and trace use the chat runtime's routes. */
export const agentsClient = {
  catalog: async () => (await readJson(await api.$get({}), AgentCatalogResponseSchema)).items,
  sessions: {
    list: async (query: { cursor?: string; limit?: number; agentKey?: string }, signal?: AbortSignal) =>
      readJson(await api.sessions.$get({ query: { ...(query.cursor ? { cursor: query.cursor } : {}), ...(query.agentKey ? { agentKey: query.agentKey } : {}),
        limit: String(query.limit ?? 20) } }, signal ? { init: { signal } } : {}), AgentSessionListResponseSchema),
    create: async (json: CreateAgentSession) => readJson(await api.sessions.$post({ json }, client), AgentCreateResponseSchema),
    get: async (id: string, signal?: AbortSignal) =>
      (await readJson(await api.sessions[':sessionId'].$get(session(id), signal ? { init: { signal } } : {}), AgentSessionResponseSchema)).session,
    update: async (id: string, json: UpdateAgentSession) => (await readJson(await api.sessions[':sessionId'].$patch({ ...session(id), json }), AgentSessionResponseSchema)).session,
    remove: async (id: string) => readJson(await api.sessions[':sessionId'].$delete(session(id)), Ok),
    send: async (id: string, json: SendAgentMessage) => readJson(await api.sessions[':sessionId'].messages.$post({ ...session(id), json }, client), AgentSendResponseSchema),
    stop: async (id: string, cancelJobs: boolean, expected?: AgentControlVersion) => (await readJson(await api.sessions[':sessionId'].stop.$post({ ...session(id), json: { cancelJobs, ...(expected ? { expected } : {}) } }), AgentSessionResponseSchema)).session,
    resolveGate: async (id: string, gateId: string, json: ResolveAgentGate) =>
      (await readJson(await api.sessions[':sessionId'].gates[':gateId'].resolve.$post({ param: { sessionId: id, gateId }, json }), AgentSessionResponseSchema)).session,
    resolveUnknown: async (id: string, callId: string, json: ResolveAgentUnknown) =>
      (await readJson(await api.sessions[':sessionId']['unknown-calls'][':callId'].resolve.$post({ param: { sessionId: id, callId }, json }), AgentSessionResponseSchema)).session,
    /** What a tool the person runs from a panel would cost, or why it cannot run. Nothing starts. */
    estimateAction: async (id: string, json: AgentDirectEstimate) =>
      readJson(await api.sessions[':sessionId'].actions.estimate.$post({ ...session(id), json }), AgentDirectEstimateResponseSchema),
    /** Runs a tool the person chose in a panel: the exact call, with no model step. */
    runAction: async (id: string, json: AgentDirectAction) =>
      readJson(await api.sessions[':sessionId'].actions.$post({ ...session(id), json }), AgentDirectActionResponseSchema),
    plan: async (sessionId: string, planId: string, offset: number, limit: number, signal?: AbortSignal) =>
      readJson(await api.sessions[':sessionId'].plans[':planId'].$get({ param: { sessionId, planId },
        query: { offset: String(offset), limit: String(limit) } }, signal ? { init: { signal } } : {}), AgentExecutionPlanPageSchema),
    /** Gates the session read no longer carries: by id, or newest first in pages. */
    gates: async (id: string, query: RecordQuery, signal?: AbortSignal) =>
      readJson(await api.sessions[':sessionId'].gates.$get({ ...session(id), query: recordQuery(query) }, signal ? { init: { signal } } : {}), AgentGatePageSchema),
    /** Jobs the session read no longer carries: by id, or newest first in pages. */
    jobs: async (id: string, query: RecordQuery, signal?: AbortSignal) =>
      readJson(await api.sessions[':sessionId'].jobs.$get({ ...session(id), query: recordQuery(query) }, signal ? { init: { signal } } : {}), AgentJobPageSchema),
    workspaceView: async (id: string, pack: string, signal?: AbortSignal) =>
      (await readJson(await api.sessions[':sessionId'].workspaces[':pack'].$get({ param: { sessionId: id, pack } }, signal ? { init: { signal } } : {}), AgentWorkspaceViewResponseSchema)).view,
  },
}
