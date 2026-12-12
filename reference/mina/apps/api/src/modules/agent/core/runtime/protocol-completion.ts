import type { ModelMessage, UserModelMessage } from 'ai'
import { createHash } from 'node:crypto'
import { z, type ZodType } from 'zod'

import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import { ClassifiedChatAssistantError, toClassification } from '../../../chat/chat-error-classifier'
import { ModelCallBudget, waitForModelRetry } from '../../../../lib/ai/call-policy'
import { jsonOutputParser } from '../../../../lib/ai/json-output'
import type { ChainRuntimeDeps } from '../chain-module'
import { outputLanguageName } from '../prompting/output-language'
import { streamChainText } from './llm-stream'
import { runLocale } from './messages'
import { publishStep, type StepData } from './step-events'

/**
 * Parser contract for chain output protocols. Implementations are
 * deterministic; all model-facing leniency lives in the repair round.
 */
export type ProtocolParser<T> = ((raw: string) =>
  | { ok: true; value: T; advisories?: string[] }
  | { ok: false; errors: string[] }) & { outputSchema?: ZodType }

/**
 * Advisories are things the model can fix but that never make its output unusable (an unknown
 * reference, for instance). They earn one repair round; whatever remains afterwards is carried
 * on as warnings and the best usable output is kept.
 */
const PROTOCOL_ADVISORY_REPAIR_MAX_ATTEMPTS = 1

export interface ProtocolCompletionResult<T> {
  errors: string[]
  /** The text the final parse attempt ran against. */
  raw: string
  value?: T
  /**
   * Set when the output was judged not to attempt the task at all (a provider notice, a refusal,
   * unrelated text); the reason is written for the user. No repair ran: a repair resends the same
   * request, which cannot change an answer that never came from working on it.
   */
  unanswered?: string
  /** Repair rounds that ran before the result was accepted or given up on. */
  repairAttempts?: number
  /** Advisories still standing on the accepted value; the value is usable as it is. */
  warnings?: string[]
}

type LlmDeps = Pick<ChainRuntimeDeps, 'llmTrace' | 'modelFactory' | 'timeoutMs' | 'knowledgeContext' | 'knowledgeBinding' | 'knowledgeRuntime' | 'replyTriage' | 'credentialBinding'>
const PROTOCOL_LLM_MAX_ATTEMPTS = 3
const PROTOCOL_REPAIR_MAX_ATTEMPTS = 2
const protocolRetryDelayMs = (attempt: number): number =>
  process.env.NODE_ENV === 'test' ? 0 : Math.min(1_000, 200 * 2 ** (attempt - 1))


interface StepScope {
  resumeKey?: string
  budget?: ModelCallBudget
  data?: StepData
  input: GenerateAssistantMessageInput
  stepId: string
}

/**
 * One streaming model call for a protocol step. Raw protocol tokens
 * surface as live step previews; the full call lands in the LLM
 * trace. Kept as the named entry point chains use for protocol
 * rounds so every round shares one step/trace/error treatment.
 */
export const generateProtocolText = async (
  deps: LlmDeps,
  scope: StepScope,
  request: {
    content: UserModelMessage['content']
    historyMessages?: ModelMessage[]
    onText?: (delta: string, text: string) => void | Promise<void>
    purpose?: 'generate' | 'repair'
    outputSchema?: ZodType
    reuseCompleted?: (raw: string) => boolean
    onUsage?: (usage: { inputTokens?: number | undefined; outputTokens?: number | undefined }) => void
    system: string
  },
): Promise<string> => {
  const budget = scope.budget ?? new ModelCallBudget(PROTOCOL_LLM_MAX_ATTEMPTS)
  let lastError: unknown
  for (let attempt = 1; attempt <= PROTOCOL_LLM_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await streamChainText(deps, scope.input, {
        ...(scope.data ? { data: { ...scope.data, ...(attempt > 1 ? { retryAttempt: attempt } : {}) } } : {}),
        // This loop is the retry for protocol rounds; the stream must
        // not add a second one underneath it.
        maxAttempts: 1,
        budget,
        ...(request.outputSchema ? { outputSchema: request.outputSchema } : {}),
        ...(request.reuseCompleted ? { reuseCompleted: request.reuseCompleted } : {}),
        ...(scope.resumeKey ? { resumeKey: scope.resumeKey } : {}),
        kind: 'structured',
        messages: [...(request.historyMessages ?? []), { role: 'user', content: request.content }],
        ...(request.onText ? { onText: request.onText } : {}),
        ...(request.onUsage ? { onUsage: request.onUsage } : {}),
        purpose: request.purpose ?? 'generate',
        stepId: scope.stepId,
        system: request.system,
      })
    } catch (error) {
      lastError = error
      const classification = error instanceof ClassifiedChatAssistantError ? error.classification : undefined
      if (!(classification?.automaticRetryable ?? classification?.retryable) || attempt === PROTOCOL_LLM_MAX_ATTEMPTS || budget.used >= budget.maximum) {
        if (classification) classification.automaticRetryable = false
        throw error
      }
      const delayMs = Math.max(protocolRetryDelayMs(attempt), classification?.retryAfterMs ?? 0)
      if (scope.input.control && Date.now() + delayMs >= scope.input.control.deadlineAt) {
        if (classification) classification.automaticRetryable = false
        throw error
      }
      await waitForModelRetry(delayMs, scope.input.control?.signal)
    }
  }
  throw lastError
}

const AnswerTriageSchema = z.object({ answered: z.boolean(), reason: z.string().trim().max(500) })
const parseAnswerTriage = jsonOutputParser(AnswerTriageSchema)
/** What the judge reads of the output; the opening shows what kind of text it is. */
const TRIAGE_OUTPUT_CHARACTERS = 4_000

const answerTriageSystem = (input: GenerateAssistantMessageInput): string => `You check one reply that failed its output protocol, before it is sent back for repair.

Decide whether the reply attempts the requested task.
- answered=true when the reply tries to deliver the task's result, even if its structure, format or content is wrong or incomplete. A repair can fix it.
- answered=false when the reply does not attempt the task: a notice from the model service or a gateway (blocked request, policy rejection, error, quota), a refusal to do the task, or text unrelated to the task. A repair would resend the same request and cannot change it.

reason: one sentence in ${outputLanguageName(runLocale(input))} telling the user what the reply says, without quoting links.
Return only JSON: {"answered":true|false,"reason":"..."}`

/**
 * One small model call that reads only the failed reply — never the request that produced it, so a
 * request the provider refuses to process still gets judged. Any failure of the judgement itself
 * falls back to the normal repair path.
 */
const judgeUnanswered = async (deps: LlmDeps, scope: StepScope, raw: string, errors: string[]): Promise<string | undefined> => {
  try {
    // The judgement runs on the same connection as the reply it reads, and is recorded as such:
    // without the binding it would be booked as a platform call on a run that uses the person's own key.
    const text = await generateProtocolText({ llmTrace: deps.llmTrace, modelFactory: deps.modelFactory, timeoutMs: deps.timeoutMs,
      ...(deps.credentialBinding ? { credentialBinding: deps.credentialBinding } : {}) }, {
      ...(scope.data ? { data: scope.data } : {}),
      budget: new ModelCallBudget(1),
      input: scope.input,
      stepId: `${scope.stepId}.triage`,
    }, {
      content: [
        `Parser errors:\n${errors.map(error => `- ${error}`).join('\n')}`,
        `Reply (${raw.length} characters${raw.length > TRIAGE_OUTPUT_CHARACTERS ? `, first ${TRIAGE_OUTPUT_CHARACTERS} shown` : ''}):\n${raw.slice(0, TRIAGE_OUTPUT_CHARACTERS)}`,
      ].join('\n\n'),
      outputSchema: AnswerTriageSchema,
      purpose: 'repair',
      system: answerTriageSystem(scope.input),
    })
    const verdict = parseAnswerTriage(text)
    return verdict.ok && !verdict.value.answered ? verdict.value.reason || errors[0] : undefined
  } catch (error) {
    if (scope.input.control?.signal?.aborted) throw error
    return undefined
  }
}

/**
 * Parse `raw` against the protocol; on failure run bounded repair
 * rounds and re-parse. The shared "generate → parse → repair" tail used
 * by every protocol-bound chain. A reply that does not attempt the task
 * is not repaired (see {@link ProtocolCompletionResult.unanswered}).
 */
export const parseWithRepair = async <T>(
  deps: LlmDeps,
  scope: StepScope,
  request: {
    buildRepairPrompt: (raw: string, errors: string[]) => string
    historyMessages?: ModelMessage[]
    parse: ProtocolParser<T>
    outputSchema?: ZodType
    raw: string
    system: string
  },
): Promise<ProtocolCompletionResult<T>> => {
  scope = { ...scope, budget: scope.budget ?? new ModelCallBudget(PROTOCOL_REPAIR_MAX_ATTEMPTS) }
  const parsed = request.parse(request.raw)
  if (parsed.ok && !parsed.advisories?.length) {
    return { errors: [], raw: request.raw, value: parsed.value }
  }
  if (parsed.ok) return repairAdvisories(deps, scope, request, { raw: request.raw, value: parsed.value, advisories: parsed.advisories! })
  let raw = request.raw
  let errors = parsed.errors
  const reportValidation = (errors: string[]) => publishStep(scope.input, `${scope.stepId}.validation`, 'compile', errors.length ? 'failed' : 'complete', {
    data: { ...scope.data, validationErrorCount: errors.length,
      // Paths only: do not copy model text or arbitrary parser messages into public event metadata.
      validationPaths: [...new Set(errors.map(error => /^([\w$.[\]-]{1,160}):/.exec(error)?.[1] ?? '$'))].slice(0, 20).join(', ') },
  })
  reportValidation(errors)
  const unanswered = deps.replyTriage ? await judgeUnanswered(deps, scope, raw, errors) : undefined
  if (unanswered) return { errors: [unanswered], raw, unanswered }
  for (let repairAttempt = 1; repairAttempt <= PROTOCOL_REPAIR_MAX_ATTEMPTS; repairAttempt += 1) {
    const repaired = await generateProtocolText(deps, {
      ...scope,
      data: { ...(scope.data ?? {}), repairAttempt, repairMaximum: PROTOCOL_REPAIR_MAX_ATTEMPTS },
    }, {
      content: request.buildRepairPrompt(raw, errors),
      ...(request.historyMessages ? { historyMessages: request.historyMessages } : {}),
      purpose: 'repair',
      ...(request.outputSchema ?? request.parse.outputSchema ? { outputSchema: (request.outputSchema ?? request.parse.outputSchema)! } : {}),
      system: request.system,
    })
    const reparsed = request.parse(repaired)
    if (reparsed.ok) {
      reportValidation([])
      // A repair that left only advisories is usable; they travel on as warnings rather than
      // spending further rounds on something that never blocks the output.
      return { errors: [], raw: repaired, value: reparsed.value, repairAttempts: repairAttempt,
        ...(reparsed.advisories?.length ? { warnings: reparsed.advisories } : {}) }
    }
    raw = repaired
    errors = reparsed.errors
    reportValidation(errors)
  }
  return { errors, raw, repairAttempts: PROTOCOL_REPAIR_MAX_ATTEMPTS }
}

/**
 * One bounded repair round for advisories on an already usable value. The repaired output is
 * taken only when it parses and carries fewer advisories; anything else keeps the original, so a
 * repair can never make a usable result worse or turn it into a failure.
 */
const repairAdvisories = async <T>(
  deps: LlmDeps,
  scope: StepScope,
  request: { buildRepairPrompt: (raw: string, errors: string[]) => string; historyMessages?: ModelMessage[]; parse: ProtocolParser<T>; outputSchema?: ZodType; system: string },
  best: { raw: string; value: T; advisories: string[] },
): Promise<ProtocolCompletionResult<T>> => {
  let attempts = 0
  for (let repairAttempt = 1; repairAttempt <= PROTOCOL_ADVISORY_REPAIR_MAX_ATTEMPTS; repairAttempt += 1) {
    attempts = repairAttempt
    let repaired: string
    try {
      repaired = await generateProtocolText(deps, {
        ...scope,
        data: { ...(scope.data ?? {}), repairAttempt, repairMaximum: PROTOCOL_ADVISORY_REPAIR_MAX_ATTEMPTS, advisory: true },
      }, {
        content: request.buildRepairPrompt(best.raw, best.advisories),
        ...(request.historyMessages ? { historyMessages: request.historyMessages } : {}),
        purpose: 'repair',
        ...(request.outputSchema ?? request.parse.outputSchema ? { outputSchema: (request.outputSchema ?? request.parse.outputSchema)! } : {}),
        system: request.system,
      })
    } catch (error) {
      // The output in hand is usable; a failed optional repair only means its warnings stay.
      if (scope.input.control?.signal?.aborted) throw error
      break
    }
    const reparsed = request.parse(repaired)
    if (reparsed.ok && (reparsed.advisories?.length ?? 0) < best.advisories.length) {
      best = { raw: repaired, value: reparsed.value, advisories: reparsed.advisories ?? [] }
      if (!best.advisories.length) break
    }
  }
  return { errors: [], raw: best.raw, value: best.value, repairAttempts: attempts,
    ...(best.advisories.length ? { warnings: best.advisories } : {}) }
}

/** Parser messages shown to the person under "validation details"; paths and rules, bounded. */
const MAX_PROTOCOL_REASON_CHARS = 800

/**
 * A protocol step that ended without a usable result. Every model call was answered; it is the
 * application that refused the output (or found it did not attempt the task), so the failure is
 * the application's, never the person's connection. Nothing was applied, and a manual retry may
 * well succeed, so it stays retryable by hand.
 */
export const protocolOutputFailure = (
  completion: Pick<ProtocolCompletionResult<unknown>, 'errors' | 'unanswered' | 'repairAttempts'>,
  debugMessage: string,
  params: Record<string, string | number | boolean> = {},
): ClassifiedChatAssistantError => {
  const reason = (completion.unanswered ?? completion.errors.slice(0, 12).join('\n')).slice(0, MAX_PROTOCOL_REASON_CHARS)
  return new ClassifiedChatAssistantError({
    ...toClassification('CHAT_ASSISTANT_RESPONSE_FAILED', [debugMessage, reason].filter(Boolean).join(' ').slice(0, 2_000), params),
    origin: 'application',
    messageKey: completion.unanswered ? 'chat_error_protocol_output_unanswered' : 'chat_error_protocol_output_invalid',
    params: {
      ...params,
      ...(reason ? { reason } : {}),
      ...(!completion.unanswered && completion.repairAttempts ? { repairAttempts: completion.repairAttempts } : {}),
    },
    retryable: true,
    automaticRetryable: false,
  })
}

/**
 * Full protocol loop: generate, parse, repair when needed. Steps are emitted
 * as `<stepId>.generate` and `<stepId>.repair`.
 */
export const runProtocolCompletion = async <T>(
  deps: LlmDeps,
  scope: StepScope,
  request: {
    buildRepairPrompt: (raw: string, errors: string[]) => string
    content: UserModelMessage['content']
    historyMessages?: ModelMessage[]
    onText?: (delta: string, text: string) => void | Promise<void>
    parse: ProtocolParser<T>
    outputSchema?: ZodType
    reuseCompleted?: boolean
    /** Usage of the first generation round (not of repairs): what the request itself cost to read. */
    onUsage?: (usage: { inputTokens?: number | undefined; outputTokens?: number | undefined }) => void
    system: string
  },
): Promise<ProtocolCompletionResult<T>> => {
  scope = { ...scope, budget: scope.budget ?? new ModelCallBudget(PROTOCOL_LLM_MAX_ATTEMPTS) }
  if (request.reuseCompleted) scope.resumeKey = createHash('sha256').update(JSON.stringify([
    scope.stepId, request.system, request.content, request.historyMessages ?? [],
  ])).digest('hex')
  const generated = await generateProtocolText(
    deps,
    { ...scope, stepId: `${scope.stepId}.generate` },
    {
      content: request.content,
      ...(request.reuseCompleted ? { reuseCompleted: (raw: string) => request.parse(raw).ok } : {}),
      ...(request.outputSchema ?? request.parse.outputSchema ? { outputSchema: (request.outputSchema ?? request.parse.outputSchema)! } : {}),
      ...(request.historyMessages ? { historyMessages: request.historyMessages } : {}),
      ...(request.onText ? { onText: request.onText } : {}),
      ...(request.onUsage ? { onUsage: request.onUsage } : {}),
      system: request.system,
    },
  )
  return parseWithRepair(
    deps,
    { ...scope, stepId: `${scope.stepId}.repair` },
    {
      buildRepairPrompt: request.buildRepairPrompt,
      ...(request.historyMessages ? { historyMessages: request.historyMessages } : {}),
      parse: request.parse,
      ...(request.outputSchema ?? request.parse.outputSchema ? { outputSchema: (request.outputSchema ?? request.parse.outputSchema)! } : {}),
      raw: generated,
      system: request.system,
    },
  )
}
