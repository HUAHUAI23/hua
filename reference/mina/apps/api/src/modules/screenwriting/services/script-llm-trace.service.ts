import { createHash } from 'node:crypto'

import { and,asc,eq,sql } from 'drizzle-orm'

import type { MinaDbClient } from '../../../db/client'
import { scriptLlmCallPayloads, scriptLlmCallResults, scriptLlmCalls } from '../../../db/schema'
import { lockAccountForScriptWrite } from '../document-write-lock'
import { readableDiagnostics } from '../../../lib/ai/call-diagnostics'
import type { BillingService } from '../../billing/billing.service'
import type { TokenUsageRecorder } from '../../agent/services/llm-trace.service'
import type { PricingService } from '../../pricing/pricing.service'
import type { ScriptLlmTraceSink } from '../capability/ai-sdk-model-gateway'
import { CREDENTIAL_PROVIDER_FAILURE_MESSAGE } from '../../ai-credentials/credential-errors'
import { redactUpstreamText } from '../../../lib/ai/upstream-redaction'
import type { ScriptUsageReader } from './scripts.service'
import { DrizzleScreenwritingValidationRuntimeRepository } from '../validation-runtime.drizzle-repository'
import type { ScriptModelTraceRef } from '../capability/model-gateway'
import type { ScriptCallPurpose } from '@mina/contracts/modules/screenwriting'
import { estimateTokenCharge } from '../../pricing/token-charge'

const stableChargeKey = (input: Parameters<ScriptLlmTraceSink['record']>[0]): string => {
  const identity = input.trace.stepRunId
    ? `${input.trace.stepRunId}:${input.trace.attempt}:${input.trace.purpose}:${input.trace.callId ?? "default"}`
    : input.trace.callId ? `${input.trace.scriptId}:${input.trace.purpose}:${input.trace.callId}`
    : `${input.trace.scriptId}:${input.trace.attempt}:${input.trace.purpose}:${createHash('sha256').update(input.requestUser).digest('hex')}`
  return `script_ai_call:${createHash('sha256').update(identity).digest('hex')}:charge`
}

/** The round usage a step-owned call books to; calls outside a step's delivery have none. */
const stepUsagePurpose = (purpose: ScriptModelTraceRef['purpose']): ScriptCallPurpose | undefined =>
  purpose === 'creative' || purpose === 'author_reply' || purpose === 'router' || purpose === 'step' ? purpose : undefined

export class ScriptLlmTraceService implements ScriptLlmTraceSink, ScriptUsageReader {
  constructor(
    private readonly db: MinaDbClient,
    private readonly pricing?: PricingService,
    private readonly billing?: BillingService,
    /** Membership token quota; BYOK calls are counted here instead of billed. */
    private readonly tokenQuota?: TokenUsageRecorder,
  ) {}

  async usage(accountId: string, scriptId: string) {
    const [row] = await this.db.select({
      cachedTokens: sql<number>`coalesce(sum(${scriptLlmCalls.cachedTokens}), 0)::int`,
      callCount: sql<number>`count(*)::int`,
      completionTokens: sql<number>`coalesce(sum(${scriptLlmCalls.outputTokens}), 0)::int`,
      promptTokens: sql<number>`coalesce(sum(${scriptLlmCalls.inputTokens}), 0)::int`,
    }).from(scriptLlmCalls).where(and(
      eq(scriptLlmCalls.accountId, accountId),
      eq(scriptLlmCalls.scriptId, scriptId),
    ))
    const promptTokens = row?.promptTokens ?? 0
    const cachedTokens = row?.cachedTokens ?? 0
    return {
      cachedTokens,
      cacheHitRate: promptTokens > 0 ? Math.min(cachedTokens / promptTokens, 1) : 0,
      callCount: row?.callCount ?? 0,
      completionTokens: row?.completionTokens ?? 0,
      promptTokens,
    }
  }

  async trace(accountId: string, scriptId: string, stepRunId: string) {
    const rows = await this.db.select({ call: scriptLlmCalls, payload: scriptLlmCallPayloads, result: scriptLlmCallResults }).from(scriptLlmCalls)
      .leftJoin(scriptLlmCallPayloads, eq(scriptLlmCallPayloads.callId, scriptLlmCalls.id))
      .leftJoin(scriptLlmCallResults, eq(scriptLlmCallResults.callId, scriptLlmCalls.id)).where(and(
      eq(scriptLlmCalls.accountId, accountId),
      eq(scriptLlmCalls.scriptId, scriptId),
      eq(scriptLlmCalls.stepRunId, stepRunId),
    )).orderBy(asc(scriptLlmCalls.startedAt), asc(scriptLlmCalls.id))
    return {
      items: rows.map(({ call: row, payload, result }) => ({ row, payload, result, diagnostics: readableDiagnostics(row.diagnostics) }))
        .map(({ row, payload, result, diagnostics }) => ({
        id: row.id,
        ...(row.requestDetailsExpiredAt ? { requestDetailsExpiredAt: row.requestDetailsExpiredAt.toISOString() } : {}),
        ...(row.diagnosticDetailsExpiredAt ? { diagnosticDetailsExpiredAt: row.diagnosticDetailsExpiredAt.toISOString() } : {}),
        ...(row.stepRunId ? { stepRunId: row.stepRunId } : {}),
        purpose: row.purpose,
        attempt: row.attempt,
        credentialSource: row.credentialSource,
        modelTier: row.modelTier,
        providerName: row.providerName,
        ...(row.modelId ? { modelId: row.modelId } : {}),
        requestSystem: row.requestDetailsExpiredAt ? '' : (payload?.requestSystem ?? row.requestSystem),
        requestMessages: row.requestDetailsExpiredAt ? [] : (payload?.requestMessages ?? row.requestMessages),
        responseText: result?.responseText ?? payload?.responseText ?? row.responseText,
        ...(row.finishReason ? { finishReason: row.finishReason } : {}),
        ...(diagnostics ? { diagnostics } : {}),
        ...(row.inputTokens !== null ? { inputTokens: row.inputTokens } : {}),
        ...(row.cachedTokens !== null ? { cachedTokens: row.cachedTokens } : {}),
        ...(row.outputTokens !== null ? { outputTokens: row.outputTokens } : {}),
        durationMs: row.durationMs,
        ...(row.errorCode ? { errorCode: row.errorCode } : {}),
        ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}),
        startedAt: row.startedAt.toISOString(),
        finishedAt: row.finishedAt.toISOString(),
      })),
    }
  }

  async record(input: Parameters<ScriptLlmTraceSink['record']>[0]): Promise<void> {
    const stepPurpose = stepUsagePurpose(input.trace.purpose)
    const id = input.trace.stepRunId && stepPurpose
      ? `script_llm_call_${createHash('sha256').update(`${input.trace.stepRunId}:${input.trace.attempt}:${input.trace.purpose}:${input.trace.callId ?? "default"}`).digest('hex')}`
      : input.trace.callId ? `script_llm_call_${createHash('sha256').update(`${input.trace.accountId}:${input.trace.scriptId}:${input.trace.purpose}:${input.trace.callId}`).digest('hex')}`
      : `script_llm_call_${crypto.randomUUID()}`
    try {
      await this.db.transaction(async (tx) => {
        // Account first, as stage operations and restores do: a reply recorded after delivery runs
        // beside the author's own operations, and the trace row's foreign keys must not reach for
        // the account while this transaction already holds the stage.
        await lockAccountForScriptWrite(tx as unknown as MinaDbClient, input.trace.accountId)
        if (input.trace.stepRunId && stepPurpose) {
          await new DrizzleScreenwritingValidationRuntimeRepository(tx as unknown as MinaDbClient, true).recordUsage({
            accountId: input.trace.accountId, stepRunId: input.trace.stepRunId, purpose: stepPurpose,
            ...(input.trace.callId ? { callId: input.trace.callId } : {}), usage: input.usage, timestamp: input.finishedAt.toISOString(),
          })
        }
        const [written] = await tx.insert(scriptLlmCalls).values({
          accountId: input.trace.accountId,
          attempt: input.trace.attempt,
          credentialSource: input.credentialSource ?? 'system',
          credentialVersionId: input.credentialVersionId ?? null,
          cachedTokens: input.diagnostics?.usageKnown === false ? null : input.usage.cachedTokens,
          createdAt: input.startedAt,
          durationMs: input.durationMs,
          errorCode: input.errorCode ?? null,
          // An upstream's words about a person's own connection are not kept; Mina's own refusal is.
          errorMessage: input.credentialSource === 'user' && input.errorMessage && input.errorOrigin !== 'application'
            ? input.diagnostics?.failurePhase === 'preflight' && /^SCRIPT_[A-Z_]+$/.test(input.errorCode ?? '')
              ? input.errorCode
              : CREDENTIAL_PROVIDER_FAILURE_MESSAGE
            : input.errorMessage ? redactUpstreamText(input.errorMessage) : null,
          finishedAt: input.finishedAt,
          finishReason: input.finishReason ?? null,
          diagnostics: input.trace.episodeNumber ? { ...input.diagnostics, targetEpisode: input.trace.episodeNumber } : input.diagnostics ?? null,
          id,
          inputTokens: input.diagnostics?.usageKnown === false ? null : input.usage.promptTokens,
          modelId: input.modelId ?? null,
          modelTier: input.modelTier,
          outputTokens: input.diagnostics?.usageKnown === false ? null : input.usage.completionTokens,
          providerName: input.providerName,
          purpose: input.trace.purpose,
          requestMessages: [],
          requestSystem: '',
          responseText: '',
          scriptId: input.trace.scriptId,
          startedAt: input.startedAt,
          stepRunId: input.trace.stepRunId ?? null,
          updatedAt: input.finishedAt,
        }).onConflictDoUpdate({ target: scriptLlmCalls.id, set: {
          inputTokens: sql`greatest(coalesce(${scriptLlmCalls.inputTokens}, 0), ${input.usage.promptTokens})`,
          outputTokens: sql`greatest(coalesce(${scriptLlmCalls.outputTokens}, 0), ${input.usage.completionTokens})`,
          cachedTokens: sql`greatest(coalesce(${scriptLlmCalls.cachedTokens}, 0), ${input.usage.cachedTokens})`,
        } }).returning({ expiredAt: scriptLlmCalls.requestDetailsExpiredAt })
        if (!written?.expiredAt) await tx.insert(scriptLlmCallPayloads).values({ callId: id,
          requestMessages: [{ content: input.requestUser, role: 'user' }], requestSystem: input.requestSystem,
          responseText: '',
          createdAt: input.startedAt, updatedAt: input.finishedAt,
        }).onConflictDoNothing()
        // Match the original ledger's first-write body semantics. A repeated
        // receipt may increase measured usage, but cannot replace its response
        // or original request with a late/partial/failed retry.
        await tx.insert(scriptLlmCallResults).values({ callId: id,
          responseText: input.credentialSource === 'user' && input.errorCode ? '' : input.responseText,
          createdAt: input.startedAt, updatedAt: input.finishedAt,
        }).onConflictDoNothing()
      })
    } catch (error) {
      // A lost receipt must surface; never bill a call whose durable trace failed.
      throw error
    }
    if (input.credentialSource === 'user') {
      if (this.tokenQuota?.enabled()) await this.tokenQuota.recordTokens(input.trace.accountId, input.usage.promptTokens + input.usage.completionTokens, id)
      return
    }
    const tokens = input.usage.promptTokens + input.usage.completionTokens
    if (!this.pricing || !this.billing || input.errorCode || tokens <= 0) return
    const model = input.modelId ?? 'default'
    // Input and output tokens each at their own price; one price for both when only one is set.
    const charge = await estimateTokenCharge(this.pricing, {
      provider: input.providerName, model, inputTokens: input.usage.promptTokens, outputTokens: input.usage.completionTokens,
    })
    if (charge.amount <= 0) return
    const idempotencyKey = stableChargeKey(input)
    await this.billing.chargeUsage({
      accountId: input.trace.accountId,
      amount: charge.amount,
      billingMetric: 'token',
      currency: charge.currency,
      description: 'Screenwriting AI token usage',
      idempotencyKey,
      metadata: {
        inputCost: charge.inputCost,
        outputCost: charge.outputCost,
        inputUnitPrice: charge.inputUnitPrice,
        outputUnitPrice: charge.outputUnitPrice,
        cachedTokens: input.usage.cachedTokens,
        inputTokens: input.usage.promptTokens,
        llmTraceId: id,
        outputTokens: input.usage.completionTokens,
        purpose: input.trace.purpose,
        scriptId: input.trace.scriptId,
        stepRunId: input.trace.stepRunId,
      },
      model,
      provider: input.providerName,
      sourceId: idempotencyKey,
      sourceType: 'ai_call',
      taskKind: 'ai_chat',
    })
  }
}
