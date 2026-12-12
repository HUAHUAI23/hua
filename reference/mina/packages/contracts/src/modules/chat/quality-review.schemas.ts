import { z } from 'zod'
import { AiFailureDetailsSchema } from '../../schemas/model-call'

/** Advice about a text snapshot. Never a generation verdict or a write authorization. */
export const QualityReviewFindingSchema = z.object({
  id: z.string().min(1).max(100),
  targetIds: z.array(z.string().min(1).max(200)).min(1).max(8),
  severity: z.enum(['warning', 'suggestion']),
  confidence: z.enum(['high', 'medium', 'low']),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(500),
  evidence: z.array(z.object({
    sourceId: z.string().min(1).max(220),
    quote: z.string().trim().min(1).max(300),
  })).min(1).max(2),
  suggestion: z.string().trim().min(1).max(600),
})

export const QualityReviewResponseSchema = z.object({
  summary: z.string().trim().min(1).max(800),
  findings: z.array(QualityReviewFindingSchema.omit({ id: true })).max(8),
})

export const ChatQualityReviewPartSchema = z.object({
  type: z.literal('quality_review'),
  reviewId: z.string().min(1).max(100),
  subject: z.enum(['storyboard', 'video_prompts', 'assets', 'node_form']),
  /** pending is retained for historical replies; new reviews settle within the active task. */
  status: z.enum(['pending', 'completed', 'partial', 'unavailable', 'skipped']),
  /** no_output: no effective text, reasoning or tool progress was reported. */
  reason: z.enum(['timeout', 'no_output', 'invalid_response', 'model_unavailable', 'provider_error', 'input_limit', 'time_budget', 'missing_context']).optional(),
  failureDetails: AiFailureDetailsSchema.optional(),
  /** Historical pending only: past this moment an unfinished review was lost. */
  deadlineAt: z.string().datetime().optional(),
  scope: z.enum(['full', 'selection']),
  /** The storyboard a review read when its message carries no document of its own (a review run again). */
  documentId: z.string().min(1).max(200).optional(),
  inputFingerprint: z.string().length(64),
  reviewedAt: z.string().datetime(),
  targets: z.array(z.object({ id: z.string().min(1).max(200), label: z.string().max(300), fingerprint: z.string().length(64) })).max(200),
  summary: z.string().max(800),
  findings: z.array(QualityReviewFindingSchema).max(8),
  /** Protocol diagnostics only; never include the source text or provider response. */
  diagnostics: z.object({
    attempts: z.number().int().min(1).max(2),
    issues: z.array(z.object({
      attempt: z.number().int().min(1).max(2),
      code: z.enum(['invalid_json', 'invalid_shape', 'unknown_target', 'unknown_source', 'unsupported_quote', 'dropped_findings']),
      path: z.string().max(200),
      /** Safe protocol guidance, never a provider error containing story text. */
      detail: z.string().max(300).optional(),
      position: z.number().int().min(0).optional(),
    })).max(32),
    normalizedFields: z.array(z.string().max(200)).max(16),
    normalizations: z.array(z.object({
      attempt: z.number().int().min(1).max(2),
      code: z.literal('trailing_closers_removed'),
      removedCharacters: z.number().int().min(1).max(8),
    })).max(2).optional(),
  }).optional(),
})

export type QualityReviewFinding = z.infer<typeof QualityReviewFindingSchema>
export type ChatQualityReviewPart = z.infer<typeof ChatQualityReviewPartSchema>
