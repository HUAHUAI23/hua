import type { ChatRunStepKind } from '@mina/contracts/modules/chat'

import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import { ClassifiedChatAssistantError, classifyChatAssistantError } from '../../../chat/chat-error-classifier'
import { SupersededAssistantRunError } from '../../../chat/superseded-assistant-run'

export type StepData = Record<string, string | number | boolean | null>

export const chainRunId = (input: GenerateAssistantMessageInput): string =>
  input.run?.id ?? 'chat_assistant_run_unknown'

export const publishStep = (
  input: GenerateAssistantMessageInput,
  stepId: string,
  kind: ChatRunStepKind,
  status: 'start' | 'delta' | 'complete' | 'failed',
  extra?: { data?: StepData; preview?: string },
): void => {
  if (input.control?.signal.aborted) return
  input.publishStep?.({
    ...(extra?.data ? { data: extra.data } : {}),
    kind,
    ...(extra?.preview !== undefined ? { preview: extra.preview } : {}),
    status,
    stepId,
  })
}

/**
 * Run a unit of chain work as one timeline step: start before, fail
 * (with chat-level error classification) or complete after. The
 * standard wrapper for non-LLM steps; LLM steps get their lifecycle
 * (including streaming previews) from `streamChainText`.
 */
export const withStep = async <T>(
  input: GenerateAssistantMessageInput,
  stepId: string,
  kind: ChatRunStepKind,
  data: StepData | undefined,
  work: () => Promise<T>,
): Promise<T> => {
  await input.control?.assertActive()
  publishStep(input, stepId, kind, 'start', { ...(data ? { data } : {}) })
  try {
    const result = await work()
    await input.control?.assertActive()
    publishStep(input, stepId, kind, 'complete', { ...(data ? { data } : {}) })
    return result
  } catch (error) {
    publishStep(input, stepId, kind, 'failed', { ...(data ? { data } : {}) })
    throw error instanceof ClassifiedChatAssistantError || error instanceof SupersededAssistantRunError
      ? error
      : new ClassifiedChatAssistantError(classifyChatAssistantError(error))
  }
}
