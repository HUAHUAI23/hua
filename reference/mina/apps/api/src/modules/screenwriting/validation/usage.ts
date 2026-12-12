import type { ScriptCallPurpose, ScriptGenerationRoundRecord } from '@mina/contracts/modules/screenwriting'

/** Router calls choose modules; everything else is the step's own writing and counts toward it. */
const countsTowardStep = (purpose: ScriptCallPurpose) => purpose !== 'router'

/** 按调用身份累加使用量，重放只补记增量。 */
export const accountScriptRoundTokens = (
  round: ScriptGenerationRoundRecord,
  input: { stepRunId: string; purpose: ScriptCallPurpose; callId?: string; tokens: number;
    usage?: { promptTokens: number; completionTokens: number; cachedTokens: number } },
): Pick<ScriptGenerationRoundRecord, 'tokensUsed' | 'callUsage'> => {
  if (!Number.isSafeInteger(input.tokens) || input.tokens < 0) throw new Error('SCRIPT_MODEL_USAGE_INVALID')
  const callUsage = [...(round.callUsage ?? [])]
  // 旧式步骤汇总不能重复计入已经按目标记录的调用。
  if (!input.callId && countsTowardStep(input.purpose) && callUsage.some(call => call.stepRunId === input.stepRunId && countsTowardStep(call.purpose) && call.callId)) return { callUsage, tokensUsed: round.tokensUsed }
  const index = callUsage.findIndex(call => call.stepRunId === input.stepRunId && call.purpose === input.purpose && call.callId === input.callId)
  const previous = index < 0 ? undefined : callUsage[index]
  const tokens = Math.max(previous?.tokens ?? 0, input.tokens)
  const receipt = { ...previous, stepRunId: input.stepRunId, purpose: input.purpose, tokens,
    ...(input.callId ? { callId: input.callId } : {}),
    ...(input.usage ? {
      promptTokens: Math.max(previous?.promptTokens ?? 0, input.usage.promptTokens),
      completionTokens: Math.max(previous?.completionTokens ?? 0, input.usage.completionTokens),
      cachedTokens: Math.max(previous?.cachedTokens ?? 0, input.usage.cachedTokens),
    } : {}) }
  if (index < 0) callUsage.push(receipt)
  else callUsage[index] = receipt
  return { callUsage, tokensUsed: round.tokensUsed + (countsTowardStep(input.purpose) ? tokens - (previous?.tokens ?? 0) : 0) }
}

/** Everything one step spent, module routing included: this is what the author sees on the turn. */
export const scriptStepUsage = (round: ScriptGenerationRoundRecord, stepRunId: string) =>
  round.callUsage.filter(call => call.stepRunId === stepRunId).reduce((sum, call) => ({
    promptTokens: sum.promptTokens + (call.promptTokens ?? 0), completionTokens: sum.completionTokens + (call.completionTokens ?? 0),
    cachedTokens: sum.cachedTokens + (call.cachedTokens ?? 0),
  }), { promptTokens: 0, completionTokens: 0, cachedTokens: 0 })
