import type { AgentLlmCall } from '@mina/contracts/modules/agent/llm-trace'
import { createHash } from 'node:crypto'

import type { BillingService } from '../../billing/billing.service'
import { applicationFailure, ClassifiedChatAssistantError, toClassification } from '../../chat/chat-error-classifier'
import { CREDENTIAL_PROVIDER_FAILURE_MESSAGE } from '../../ai-credentials/credential-errors'
import type { PricingService } from '../../pricing/pricing.service'
import type { LlmCallTraceRecord, LlmCallTraceRecorder } from '../core/runtime/llm-trace'
import type { ModelCallBudgetPort } from '../../../lib/ai/model-call-budget'
import type { AgentLlmCallsRepository } from '../repositories/llm-calls.repository'
import { ModelCallError } from '../../../lib/ai/model-errors'
import { redactUpstreamText } from '../../../lib/ai/upstream-redaction'
import { SupersededAssistantRunError } from '../../chat/superseded-assistant-run'
import { traceVisibility } from '../core/runtime/trace-visibility'
import { HttpError } from '../../../lib/http/http-error'
import { InsufficientCreditsError } from '../../billing/billing.repository'
import { estimateTokenCharge, splitTokenUsage } from '../../pricing/token-charge'

const stableBillingCallKey = (record: LlmCallTraceRecord): string => {
  const parts = [
    record.accountId,
    record.runId,
    record.threadId,
    record.messageId,
    record.stepId,
    record.purpose,
    String(record.attempt),
    record.modelId ?? 'default',
    record.providerName,
    record.startedAt.toISOString(),
  ]
  const digest = createHash('sha256').update(parts.join('\u0000')).digest('hex')
  return `ai_call:${digest}:charge`
}

/**
 * Pending reservations and completed results are required durable state.
 * Failed-call diagnostics remain best effort so they cannot mask the original failure.
 */
/** Where a BYOK call's token spend is counted against the membership quota. */
export interface TokenUsageRecorder {
  enabled(): boolean
  /** Settles a finished call's spend; resolves once counted and never rejects. */
  recordTokens(accountId: string, tokens: number | undefined, callId?: string): Promise<void>
}

export class LlmTraceService implements LlmCallTraceRecorder {
  constructor(
    private readonly repository: AgentLlmCallsRepository,
    private readonly pricingService?: PricingService,
    private readonly billingService?: BillingService,
    /** Membership token quota; BYOK calls are counted here instead of billed. */
    private readonly tokenQuota?: TokenUsageRecorder,
    private readonly objectiveBudget?: ModelCallBudgetPort,
  ) {}
  async findCompleted(input: { accountId: string; runId: string; threadId?: string; requestHash: string }): Promise<string | undefined> {
    return this.repository.findCompleted?.(input)
  }

  async begin(record: LlmCallTraceRecord): Promise<void> {
    await this.reserveObjectiveBudget(record)
    if (record.purpose.startsWith('knowledge_') && record.credentialSource !== 'user') {
      try {
        if (!this.pricingService || !this.billingService) throw new Error('Billing is unavailable.')
        const key = stableBillingCallKey(record)
        // A trace-write retry reuses its reservation, including the pinned price.
        const existing = await this.billingService.findUsageHold(record.accountId, key)
        if (existing && existing.status !== 'held') throw new Error('The call reservation is already settled.')
        if (!existing) {
          if (!await this.canUseKnowledgeModels(record.accountId)) throw new InsufficientCreditsError()
          const dimensions = { taskKind: 'ai_chat' as const, provider: record.providerName, model: record.modelId ?? 'default', billingMetric: 'token' as const }
          const pricing = await this.pricingService.estimate({ ...dimensions, usageAmount: (record.diagnostics?.estimatedInputTokens ?? 0) + (record.diagnostics?.maxOutputTokens ?? 0) })
          await this.billingService.reserveCredits({ ...dimensions, accountId: record.accountId, amount: pricing.estimatedCost, currency: pricing.currency, operationKey: key, sourceId: key, sourceType: 'ai_call', reason: 'knowledge_model_call', description: 'Knowledge retrieval credit reservation', metadata: { unitPrice: pricing.unitPrice, llmTraceId: record.callId, runId: record.runId, purpose: record.purpose, ...dimensions } })
        }
      } catch (error) {
        if (error instanceof InsufficientCreditsError) throw error
        const params = { provider: record.providerName, model: record.modelId ?? 'default' }
        if (error instanceof HttpError && error.code === 'PRICING_RULE_NOT_FOUND') {
          throw new ClassifiedChatAssistantError({
            ...toClassification('AI_BILLING_FAILED', error.message, { ...params, reason: 'pricing_rule_not_found' }),
            message: 'Knowledge retrieval pricing is not configured. Ask an administrator to configure model pricing, then start a new generation.',
            messageKey: 'chat_error_knowledge_pricing_missing',
          })
        }
        throw new ClassifiedChatAssistantError(toClassification('AI_BILLING_FAILED',
          error instanceof Error ? error.message : 'Knowledge retrieval credit reservation failed.',
          { ...params, reason: 'reservation_failed' }))
      }
    }
    await this.record({ ...record, finishReason: 'pending' })
  }

  async canUseKnowledgeModels(accountId: string): Promise<boolean> {
    if (!this.billingService) return false
    try { await this.billingService.requirePositiveBalance(accountId); return true }
    catch (error) { if (error instanceof HttpError && error.code === 'INSUFFICIENT_CREDITS') return false; throw error }
  }

  async record(record: LlmCallTraceRecord): Promise<void> {
    const id = record.callId ?? `agent_llm_call_${crypto.randomUUID()}`
    const billingCallKey = stableBillingCallKey(record)
    // An upstream's words about a person's own connection are not kept; Mina's own refusal is.
    const safeRecord = record.credentialSource === 'user' && record.errorCode && record.errorOrigin !== 'application'
      ? {
          ...record,
          errorMessage: CREDENTIAL_PROVIDER_FAILURE_MESSAGE,
          responseText: '',
        }
      // A platform channel's key is scrubbed from error bodies at fetch; credential-shaped text from
      // anywhere else (a stream error, a relay's echo) is masked here, where the trace is kept.
      : record.errorMessage ? { ...record, errorMessage: redactUpstreamText(record.errorMessage) } : record
    try {
      await this.repository.insert({
        ...safeRecord,
        visibility: traceVisibility(safeRecord),
        id,
      })
    } catch (error) {
      if (error instanceof ModelCallError || error instanceof SupersededAssistantRunError) throw error
      console.error('agent llm trace write failed', error)
      if (record.finishReason === 'pending' || !record.errorCode) throw error
    }

    if (record.finishReason !== 'pending') await this.settleObjectiveBudget(record)

    if (record.credentialSource === 'user' && record.finishReason !== 'pending' && this.tokenQuota?.enabled()) {
      await this.tokenQuota.recordTokens(record.accountId, record.totalTokens ?? (record.inputTokens ?? 0) + (record.outputTokens ?? 0), id)
    }
    if (record.purpose.startsWith('knowledge_') && record.credentialSource !== 'user' && record.finishReason !== 'pending') return this.settleKnowledgeUsage(record)
    if (record.finishReason === 'pending'
      || record.credentialSource === 'user'
      || !this.billingService
      || !this.pricingService
      || record.errorCode
      || !record.totalTokens
      || record.totalTokens <= 0) {
      return
    }

    try {
      const model = record.modelId ?? 'default'
      const provider = record.providerName
      // Input and output tokens each at their own price; one price for both when only one is set.
      const charge = await estimateTokenCharge(this.pricingService, {
        provider, model, inputTokens: record.inputTokens, outputTokens: record.outputTokens, totalTokens: record.totalTokens,
      })
      if (charge.amount <= 0) {
        return
      }
      await this.billingService.chargeUsage({
        accountId: record.accountId,
        amount: charge.amount,
        billingMetric: 'token',
        currency: charge.currency,
        description: record.purpose === 'knowledge_planning' ? 'Knowledge retrieval planning token usage'
          : record.purpose === 'knowledge_reranking' ? 'Knowledge retrieval reranking token usage' : 'AI assistant token usage',
        idempotencyKey: billingCallKey,
        metadata: {
          chainKey: record.chainKey,
          llmTraceId: id,
          inputCost: charge.inputCost,
          outputCost: charge.outputCost,
          inputUnitPrice: charge.inputUnitPrice,
          outputUnitPrice: charge.outputUnitPrice,
          inputTokens: record.inputTokens,
          modelId: record.modelId,
          outputTokens: record.outputTokens,
          providerName: record.providerName,
          purpose: record.purpose,
          runId: record.runId,
          stepId: record.stepId,
          totalTokens: record.totalTokens,
        },
        model,
        provider,
        sourceId: billingCallKey,
        sourceType: 'ai_call',
        taskKind: 'ai_chat',
      })
    } catch (error) {
      console.error('agent llm billing write failed', error)
      throw new ClassifiedChatAssistantError(toClassification(
        'AI_BILLING_FAILED',
        error instanceof Error ? error.message : 'AI usage billing failed.',
      ))
    }
  }

  private async reserveObjectiveBudget(record: LlmCallTraceRecord): Promise<void> {
    if (!this.objectiveBudget || !record.callId) return
    const inputTokens = record.diagnostics?.estimatedInputTokens
    const outputTokens = record.diagnostics?.maxOutputTokens
    let quote: Awaited<ReturnType<typeof estimateTokenCharge>> | undefined
    if (record.credentialSource !== 'user' && this.pricingService && inputTokens !== undefined && outputTokens !== undefined) {
      try {
        quote = await estimateTokenCharge(this.pricingService, {
          provider: record.providerName, model: record.modelId ?? 'default', inputTokens, outputTokens,
        })
        if (quote.currency !== 'credit') quote = undefined
      } catch { /* The budget port blocks active tasks when no usable price can be pinned. */ }
    }
    let result: Awaited<ReturnType<ModelCallBudgetPort['reserve']>>
    try {
      result = await this.objectiveBudget.reserve({
        callId: record.callId, runId: record.runId, accountId: record.accountId, threadId: record.threadId,
        runAttempt: record.attempt,
        ...(record.origin ? { origin: record.origin } : {}),
        ...(record.diagnostics?.logicalStepId ? { logicalStepId: record.diagnostics.logicalStepId } : {}),
        ...(record.diagnostics?.callAttempt ? { callAttempt: record.diagnostics.callAttempt } : {}),
        provider: record.providerName, model: record.modelId ?? 'default',
        platformBilled: record.credentialSource !== 'user',
        ...(quote ? { estimatedCredits: quote.amount, inputUnitPrice: quote.inputUnitPrice, outputUnitPrice: quote.outputUnitPrice } : {}),
        ...(inputTokens !== undefined ? { estimatedInputTokens: inputTokens } : {}),
        ...(outputTokens !== undefined ? { estimatedOutputTokens: outputTokens } : {}),
        leaseUntil: new Date(record.startedAt.getTime() + 5 * 60 * 60_000),
      })
    } catch (error) {
      throw new ClassifiedChatAssistantError(toClassification('AI_BILLING_FAILED',
        error instanceof Error ? error.message : 'The task model budget reservation failed.', { reason: 'objective_budget_reservation_failed' }))
    }
    if (result === 'exceeded') throw applicationFailure('AGENT_BUDGET_EXCEEDED', 'The objective model credit budget is exhausted.', { reason: 'credit_budget' })
    if (result === 'unpriced') throw applicationFailure('AGENT_BUDGET_UNAVAILABLE', 'The model request has no active credit price or token ceiling.')
    if (result === 'unresolved') throw applicationFailure('AGENT_BUDGET_UNAVAILABLE', 'The delegated model request has no verifiable owner.', { reason: 'model_delegation_unresolved' })
    if (result === 'not_reusable') throw new ClassifiedChatAssistantError(toClassification('AI_BILLING_FAILED', 'The task model budget reservation belongs to a different execution.', { reason: 'objective_budget_identity_mismatch' }))
    if (result === 'not_active') throw new ClassifiedChatAssistantError(toClassification('CHAT_RUN_CANCELLED', 'The delegated task was paused before the model request could start.'))
  }

  private async settleObjectiveBudget(record: LlmCallTraceRecord): Promise<void> {
    if (!this.objectiveBudget || !record.callId) return
    const rejectedOrNotSent = record.diagnostics?.providerRequestStarted === false
      || record.diagnostics?.requestOutcome === 'not_sent' || record.diagnostics?.requestOutcome === 'rejected'
    if (rejectedOrNotSent) {
      await this.objectiveBudget.settle({ callId: record.callId, status: 'released' })
      return
    }
    if (record.totalTokens !== undefined || record.inputTokens !== undefined && record.outputTokens !== undefined) {
      const usage = splitTokenUsage({ inputTokens: record.inputTokens, outputTokens: record.outputTokens, totalTokens: record.totalTokens })
      await this.objectiveBudget.settle({ callId: record.callId, status: 'settled', ...usage })
      return
    }
    await this.objectiveBudget.settle({ callId: record.callId, status: 'unknown' })
  }

  private async settleKnowledgeUsage(record: LlmCallTraceRecord): Promise<void> {
    try {
      if (!this.billingService) throw new Error('Billing is unavailable.')
      const hold = await this.billingService.findUsageHold(record.accountId, stableBillingCallKey(record))
      if (record.errorCode || record.totalTokens === undefined) {
        if (hold?.status === 'held') await this.billingService.releaseHold({ holdId: hold.id, reason: record.errorCode ?? 'usage_missing', description: 'Knowledge retrieval reservation released' })
        if (record.errorCode) return
        throw new Error('The retrieval provider did not return token usage.')
      }
      if (!hold || typeof hold.metadata?.unitPrice !== 'number') throw new Error('The retrieval credit reservation is unavailable.')
      await this.billingService.captureUsageHold({ holdId: hold.id, actualAmount: record.totalTokens * hold.metadata.unitPrice,
        description: record.purpose === 'knowledge_embedding' ? 'Knowledge query embedding token usage' : record.purpose === 'knowledge_planning' ? 'Knowledge retrieval planning token usage' : 'Knowledge retrieval reranking token usage',
        billingMetric: 'token', provider: record.providerName, model: record.modelId ?? 'default', taskKind: 'ai_chat',
        metadata: { llmTraceId: record.callId, runId: record.runId, purpose: record.purpose, inputTokens: record.inputTokens, outputTokens: record.outputTokens, totalTokens: record.totalTokens, unitPrice: hold.metadata.unitPrice },
      })
    } catch { throw new ClassifiedChatAssistantError(toClassification('AI_BILLING_FAILED', 'Knowledge retrieval usage could not be settled.')) }
  }

  async listMessageTrace(input: {
    accountId: string
    messageId: string
    threadId: string
  }, isAdmin = false): Promise<AgentLlmCall[]> {
    const calls = await this.repository.listByMessage(input)
    return isAdmin ? calls : calls.filter(call => traceVisibility(call) === 'user')
  }
}
