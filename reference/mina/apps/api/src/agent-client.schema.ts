/** Typed routes of agent sessions and media compositions (docs/design/agent-plaza), merged into the web client's `AppType`. */
import type { z } from 'zod'
import type * as A from '@mina/contracts/modules/agent-kernel'
import type * as M from '@mina/contracts/modules/media/composition'
import type * as R from '@mina/contracts/modules/reference-video'
import type * as E from '@mina/contracts/modules/production/edit-protocol'

type Json<I, O, S extends number = 200> = { input: I; output: O; outputFormat: 'json'; status: S }
type Body<S extends z.ZodType> = { json: z.input<S> }
type Session = { param: { sessionId: string } }
type SessionResponse = z.infer<typeof A.AgentSessionResponseSchema>
type SendResponse = z.infer<typeof A.AgentSendResponseSchema>
type Composition = { param: { compositionId: string } }
type CompositionResponse = z.infer<typeof M.MediaCompositionResponseSchema>
type Reference = { param: { referenceId: string } }
type ReferenceResponse = { item: R.EpisodeReference }

export type AgentClientSchema = {
  '/api/agents/sessions/:sessionId/editroom': {
    $post: Json<Session & Body<typeof E.RoomRequestSchema>, z.infer<typeof E.RoomResponseSchema> | z.infer<typeof E.RoomSourceSchema> | z.infer<typeof E.AudioMeasurementSchema>>
  }
  '/api/agents/sessions/:sessionId/production/edit': {
    $get: Json<Session, z.infer<typeof E.EditResponseSchema>>
    $put: Json<Session & Body<typeof E.SaveEditSchema>, z.infer<typeof E.SaveEditResponseSchema>, 200 | 409>
  }
  '/api/agents/sessions/:sessionId/production/edit/finalize': { $post: Json<Session & Body<typeof E.FinalizeEditSchema>, z.infer<typeof E.EditResponseSchema>> }
  '/api/agents/sessions/:sessionId/production/edit/history': { $get: Json<Session & { query?: { before?: string; limit?: string } }, z.infer<typeof E.EditHistorySchema>> }
  '/api/agents/sessions/:sessionId/production/edit/versions/:version': { $get: Json<{ param: { sessionId: string; version: string } }, z.infer<typeof E.EditResponseSchema>> }
  '/api/agents/sessions/:sessionId/production/takes': { $get: Json<Session & { query?: { shotId?: string; cursor?: string; limit?: string } }, E.TakePage> }
  '/api/agents': { $get: Json<object, z.infer<typeof A.AgentCatalogResponseSchema>> }
  '/api/agents/sessions': {
    $get: Json<{ query?: { cursor?: string; limit?: string; agentKey?: string } }, z.infer<typeof A.AgentSessionListResponseSchema>>
    $post: Json<Body<typeof A.CreateAgentSessionSchema>, z.infer<typeof A.AgentCreateResponseSchema>, 201>
  }
  '/api/agents/sessions/:sessionId': {
    $get: Json<Session, SessionResponse>
    $patch: Json<Session & Body<typeof A.UpdateAgentSessionSchema>, SessionResponse>
    $delete: Json<Session, { ok: true }>
  }
  '/api/agents/sessions/:sessionId/gates': { $get: Json<Session & { query?: { ids?: string; cursor?: string; limit?: string } }, z.infer<typeof A.AgentGatePageSchema>> }
  '/api/agents/sessions/:sessionId/jobs': { $get: Json<Session & { query?: { ids?: string; cursor?: string; limit?: string } }, z.infer<typeof A.AgentJobPageSchema>> }
  '/api/agents/sessions/:sessionId/workspaces/:pack': { $get: Json<{ param: { sessionId: string; pack: string } }, { view: unknown }> }
  '/api/agents/sessions/:sessionId/messages': { $post: Json<Session & Body<typeof A.SendAgentMessageSchema>, SendResponse, 201> }
  '/api/agents/sessions/:sessionId/stop': { $post: Json<Session & Body<typeof A.StopAgentSessionSchema>, SessionResponse> }
  '/api/agents/sessions/:sessionId/plans/:planId': {
    $get: Json<{ param: { sessionId: string; planId: string }; query: { offset: string; limit: string } }, A.AgentExecutionPlanPage>
  }
  '/api/agents/sessions/:sessionId/actions/estimate': { $post: Json<Session & Body<typeof A.AgentDirectEstimateSchema>, z.infer<typeof A.AgentDirectEstimateResponseSchema>> }
  '/api/agents/sessions/:sessionId/actions': { $post: Json<Session & Body<typeof A.AgentDirectActionSchema>, z.infer<typeof A.AgentDirectActionResponseSchema>> }
  '/api/agents/sessions/:sessionId/gates/:gateId/resolve': {
    $post: Json<{ param: { sessionId: string; gateId: string } } & Body<typeof A.ResolveAgentGateSchema>, SessionResponse>
  }
  '/api/agents/sessions/:sessionId/unknown-calls/:callId/resolve': {
    $post: Json<{ param: { sessionId: string; callId: string } } & Body<typeof A.ResolveAgentUnknownSchema>, SessionResponse>
  }
  '/api/media-compositions': {
    $get: Json<{ query: { ownerRef: string; limit?: string } }, z.infer<typeof M.MediaCompositionListResponseSchema>>
    $post: Json<Body<typeof M.CreateMediaCompositionSchema>, CompositionResponse, 201>
  }
  '/api/media-compositions/:compositionId': { $get: Json<Composition, CompositionResponse> }
  '/api/media-compositions/:compositionId/cancel': { $post: Json<Composition, CompositionResponse> }
  '/api/references/episodes/:episodeId': { $get: Json<{ param: { episodeId: string } }, { items: R.EpisodeReference[] }> }
  '/api/references/:referenceId': { $get: Json<Reference, ReferenceResponse> }
  '/api/references/:referenceId/breakdown': { $put: Json<Reference & Body<typeof R.UpdateReferenceBreakdownSchema>, ReferenceResponse> }
}
