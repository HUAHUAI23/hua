import { z } from 'zod'
import { promptPackModules } from '../../prompt-pack'
import type { ChainModule, ChainPrompts } from '../../../core/chain-module'
import { assembleSystemForChain } from '../../../core/prompting/assemble-prompt'
import { configuredChainModelMessages, runLocale } from '../../../core/runtime/messages'
import { streamChainText } from '../../../core/runtime/llm-stream'
import { parseWithRepair } from '../../../core/runtime/protocol-completion'
import { jsonProtocolParser } from '../../../core/runtime/json-protocol'
import { createSplitDraftExecutor } from './split-draft'

const result = z.object({ reply: z.string().min(1).max(6000), instructions: z.string().max(8000) })
const prompts: ChainPrompts = {
  defaultModules: promptPackModules('writing.episode_plan'),
  systemProtocol: () => `You help a producer define episode splitting rules through conversation. Keep a cumulative, concise set of the user's confirmed rules. Support scene-based cuts, custom heading markers/separators, duration, episode count, and narrative beats. Later explicit changes supersede earlier rules. Questions alone do not change rules. If a request is ambiguous, ask a concise question and preserve the previous rules. Empty instructions means default rules: preserve existing episode headings; otherwise split at natural story beats, around the requested episode duration. Preserve all source dialogue and action verbatim. Never rewrite the script or claim episodes have been changed: this conversation only sets rules for the next explicitly submitted split. Existing episodes are not changed by discussing rules. Respond in the user's language.`,
  outputProtocol: () => 'Return only JSON: {"reply":"Conversational answer and a concise confirmation of any rule changes", "instructions":"Complete cumulative rules to use on the next split, or empty string for defaults"}. Do not include code fences.',
}

export const episodePlanChain: ChainModule = {
  definition: {
    key: 'writing.episode_plan', family: 'writing', resultKind: 'text',
    titleMessageKey: 'agent_chain_writing_episode_plan_title', descriptionMessageKey: 'agent_chain_writing_episode_plan_description',
    contextNeeds: { attachments: false, generationProfile: false, history: true, storyAssets: false, styleProfile: false },
  },
  prompts,
  createExecutor: deps => async (input, onDelta) => {
    if (input.run?.runIntent?.mode === 'plan_episodes' && input.run.runIntent.batchId && input.run.documentTarget?.docType === 'script_batch') {
      return createSplitDraftExecutor(deps, prompts)(input, onDelta)
    }
    const previous = input.history.flatMap(message => message.role === 'assistant' && message.status === 'sent'
      ? message.parts.filter(part => part.type === 'split_rules') : []).at(-1)
    const batchId = input.run?.runIntent?.mode === 'plan_episodes' ? input.run.runIntent.batchId : undefined
    const batch = batchId && input.thread?.projectId && deps.scriptBatchesService
      ? await deps.scriptBatchesService.get(input.accountId, batchId, input.thread.projectId) : undefined
    const system = await assembleSystemForChain(deps, input, 'writing.episode_plan', prompts)
    const history = await configuredChainModelMessages(deps, input, {
      chainKey: 'writing.episode_plan', defaultHistoryEnabled: true, scopeToChain: true, documentParts: 'reference', includeAttachments: false,
    })
    const messages = [{ role: 'user' as const, content: JSON.stringify({
      locale: runLocale(input), currentRules: previous?.instructions ?? '',
      ...(batch ? { batch: { label: batch.label, status: batch.status, episodes: batch.summary?.episodes } } : {}),
    }) }, ...history]
    const raw = await streamChainText(deps, input, { data: { chainKey: 'writing.episode_plan' }, messages, system, purpose: 'generate', stepId: 'chain.generate' })
    const parsed = await parseWithRepair(deps, { input, stepId: 'chain.repair', data: { chainKey: 'writing.episode_plan' } }, {
      raw, system, historyMessages: messages,
      parse: jsonProtocolParser(result),
      buildRepairPrompt: (text, errors) => `Correct the JSON only. ${errors.join(' ')}\n${text}`,
    })
    if (!parsed.value) throw new Error('The splitting rules could not be read. Please retry.')
    return { status: 'sent', parts: [{ type: 'text', text: parsed.value.reply }, { type: 'split_rules', instructions: parsed.value.instructions }] }
  },
}
