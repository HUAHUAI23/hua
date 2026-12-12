import { z } from 'zod'
import { ModelCallDiagnosticsSchema } from '../../schemas/model-call'

import { CredentialSourceSchema } from '../ai-credentials/credential.schemas'
import { ChatMessageSchema, ChatMessageStatusSchema } from '../chat/chat.schemas'
import {
  AgentPlanStatusSchema,
  CompileReportSchema,
  PlanItemStatusSchema,
  PlanNodeTypeSchema,
} from './plan-graph.schemas'
import { ChainKeySchema } from './chain.schemas'
import { PromptSourceSchema } from '../market/prompt-source'

const id = z.string().min(1)
const isoDateTime = z.string().datetime()

export const LlmCallPurposeSchema = z.enum(['generate', 'repair', 'compact', 'knowledge_planning', 'knowledge_reranking', 'knowledge_embedding'])

/**
 * One serialized model message of an LLM call request. Text content is
 * recorded verbatim; binary attachment parts are reduced to a size
 * note so traces stay storable and readable.
 */
export const LlmTraceMessagePartSchema = z.object({
  type: z.string().min(1),
  text: z.string().optional(),
  mediaType: z.string().optional(),
  note: z.string().optional(),
})

export const LlmTraceMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  parts: z.array(LlmTraceMessagePartSchema),
})

/**
 * The full debug record of one model call made by an assistant run:
 * what was sent (system + messages), what came back, token usage and
 * timing. Aligned with the OpenTelemetry GenAI semantic conventions
 * (gen_ai.usage.input_tokens / output_tokens, request model).
 */
export const AgentLlmCallSchema = z.object({
  visibility: z.enum(['user', 'platform_restricted']).optional(),
  promptSource: PromptSourceSchema.optional(),
  id,
  runId: id,
  threadId: id,
  messageId: id,
  requestDetailsExpiredAt: isoDateTime.optional(),
  diagnosticDetailsExpiredAt: isoDateTime.optional(),
  chainKey: ChainKeySchema.optional(),
  stepId: z.string().min(1),
  purpose: LlmCallPurposeSchema,
  attempt: z.number().int().positive(),
  credentialSource: CredentialSourceSchema,
  providerName: z.string().min(1),
  modelId: z.string().optional(),
  requestSystem: z.string(),
  requestMessages: z.array(LlmTraceMessageSchema),
  responseText: z.string(),
  finishReason: z.string().optional(),
  diagnostics: ModelCallDiagnosticsSchema.optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative(),
  errorCode: z.string().optional(),
  errorMessage: z.string().optional(),
  startedAt: isoDateTime,
  finishedAt: isoDateTime,
})

export const AgentTracePlanNodeDebugSchema = z.object({
  assetBinding: z.object({
    refKey: z.string().min(1),
    storyAssetId: id,
    isPrimary: z.boolean().optional(),
  }).optional(),
  key: z.string().min(1),
  nodeType: PlanNodeTypeSchema,
  promptLength: z.number().int().nonnegative(),
  slotCount: z.number().int().nonnegative(),
  title: z.string().min(1),
})

export const AgentTracePlanItemDebugSchema = z.object({
  blockedRefCount: z.number().int().nonnegative(),
  issueCount: z.number().int().nonnegative(),
  key: z.string().min(1),
  nodeCount: z.number().int().nonnegative(),
  nodes: z.array(AgentTracePlanNodeDebugSchema),
  report: CompileReportSchema,
  status: PlanItemStatusSchema,
  title: z.string().min(1),
})

export const AgentTracePlanDebugSchema = z.object({
  chainKey: ChainKeySchema,
  createdAt: isoDateTime,
  id,
  itemCount: z.number().int().nonnegative(),
  items: z.array(AgentTracePlanItemDebugSchema),
  nodeCount: z.number().int().nonnegative(),
  status: AgentPlanStatusSchema,
  updatedAt: isoDateTime,
})

export const AgentTraceDebugSchema = z.object({
  diagnostics: z.object({
    assetChangesApplied: z.number().int().nonnegative(),
    assetChangesRejected: z.number().int().nonnegative(),
    hasPlanPart: z.boolean(),
    missingPlanIds: z.array(id),
    persistedPlanCount: z.number().int().nonnegative(),
    persistedPlanIds: z.array(id),
    planPartIds: z.array(id),
  }),
  message: ChatMessageSchema.pick({
    id: true,
    parts: true,
    role: true,
    status: true,
    threadId: true,
    updatedAt: true,
  }).extend({
    status: ChatMessageStatusSchema,
  }).optional(),
  plans: z.array(AgentTracePlanDebugSchema),
})

export const AgentMessageTraceResponseSchema = z.object({
  debug: AgentTraceDebugSchema.optional(),
  items: z.array(AgentLlmCallSchema),
})

export type AgentTraceDebug = z.infer<typeof AgentTraceDebugSchema>
export type AgentTracePlanDebug = z.infer<typeof AgentTracePlanDebugSchema>
export type AgentLlmCall = z.infer<typeof AgentLlmCallSchema>
export type AgentMessageTraceResponse = z.infer<typeof AgentMessageTraceResponseSchema>
export type LlmCallPurpose = z.infer<typeof LlmCallPurposeSchema>
export type LlmTraceMessage = z.infer<typeof LlmTraceMessageSchema>
export type LlmTraceMessagePart = z.infer<typeof LlmTraceMessagePartSchema>
