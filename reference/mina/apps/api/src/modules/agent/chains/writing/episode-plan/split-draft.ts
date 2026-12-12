import type { ChainExecutor, ChainPrompts, ChainRuntimeDeps } from '../../../core/chain-module'
import { assembleSystemForChain } from '../../../core/prompting/assemble-prompt'
import { runProtocolCompletion } from '../../../core/runtime/protocol-completion'
import { DEFAULT_EPISODE_SECONDS, MAX_SCRIPT_BATCH_EPISODES } from '@mina/contracts/modules/series/script-source'
import { runLocale } from '../../../core/runtime/messages'
import { HttpError } from '../../../../../lib/http/http-error'
import { sourceNormalizationProtocol } from '../screenplay/source-normalization'
import { resolveSourceNormalization } from '../screenplay/source-boundaries'
import { generateSourceMetadata } from '../screenplay/source-metadata'

/** One request produces a lossless, reviewable split. It never creates production episodes. */
export const createSplitDraftExecutor = (deps: ChainRuntimeDeps, prompts: ChainPrompts): ChainExecutor => async input => {
  const intent = input.run?.runIntent
  const batchId = intent?.mode === 'plan_episodes' ? intent.batchId : undefined
  if (!batchId || intent?.mode !== 'plan_episodes' || !deps.scriptBatchesService || !input.thread?.projectId) throw new Error('A split draft requires a project batch.')
  if ((intent.episodeCount ?? 0) > MAX_SCRIPT_BATCH_EPISODES) throw new HttpError(422, 'SCRIPT_SPLIT_RANGE_EXCEEDED', {
    fallbackMessage: 'A single split plan supports at most 200 episodes. Use smaller batches or preserve the original episode headings.',
  })
  const batch = await deps.scriptBatchesService.get(input.accountId, batchId, input.thread.projectId)
  await deps.scriptBatchesService.requireEditable(input.accountId, batchId)
  const source = await deps.scriptBatchesService.originalContent(input.accountId, batchId)
  const instruction = [...input.history].reverse().find(message => message.role === 'user')?.parts
    .flatMap(part => part.type === 'text' ? [part.text] : []).join('\n') ?? ''
  const previousRules = batch.summary?.splittingRules ?? intent.instructions ?? ''
  // The length is the producer's import choice; the draft carries it so confirming the split can give it to each episode.
  const episodeSeconds = intent.episodeSeconds ?? batch.summary?.episodeSeconds ?? DEFAULT_EPISODE_SECONDS
  const normalization = await resolveSourceNormalization(deps, input, source, batch.startEpisodeNumber, {
    preserveEpisodeBoundaries: intent.initial === true && !previousRules.trim() && !intent.episodeCount, reviewDraft: true,
    importSnapshot: batch.importSnapshot,
  })
  if (normalization.fixedEpisodes.length) {
    const result = await generateSourceMetadata(deps, input, normalization)
    return { status: 'sent', parts: [
      { type: 'text', text: result.summary.changeSummary! },
      { type: 'document', protocol: 'markdown', text: result.script, outline: result.outline,
        batch: { id: batch.id, index: batch.batchIndex, label: batch.label, summary: { ...result.summary, episodeSeconds } } },
    ] }
  }
  const draftPrompts: ChainPrompts = { ...prompts,
    systemProtocol: () => 'You organize an imported screenplay into an episode split draft for the producer to review. A submitted adjustment means redo this batch using the latest plan and cumulative rules. Preserve all source dialogue and action verbatim. Never claim the producer has confirmed the draft or that production episodes have been created.',
    outputProtocol: () => '',
  }
  const system = await assembleSystemForChain(deps, input, 'writing.episode_plan', draftPrompts) + '\n\n' + sourceNormalizationProtocol
    + '\nFor this draft, also include splittingRules (the complete cumulative rules, empty for defaults) and changeSummary (a short, concrete explanation of changes relative to the supplied currentPlan, in the producer\'s language). Describe only meaningful changes to episode cuts, count or arrangement in changeSummary. Never include JSON field names, parameter names, line indexes, internal validation rules or implementation details. Do not repeat the complete script. Later explicit instructions supersede earlier ones; preserve all unaffected cuts. The source is immutable; currentPlan is the previous draft, not a second copy of the screenplay.'
  const previous = await deps.scriptBatchesService.previousBatchContext(input.accountId, batchId, runLocale(input))
  const messages = [
    ...(previous ? [{ role: 'user' as const, content: previous }] : []),
    { role: 'user' as const, content: JSON.stringify({ locale: runLocale(input), instruction, splittingRules: previousRules,
      episodeSeconds, episodeCount: intent.episodeCount,
      currentPlan: batch.summary?.episodes ?? [], source: JSON.parse(normalization.sourceMessage) }) },
  ]
  const parsed = await runProtocolCompletion(deps, { input, stepId: 'chain', data: { chainKey: 'writing.episode_plan' } }, {
    content: messages.at(-1)!.content, system, historyMessages: messages.slice(0, -1), parse: normalization.parse,
    buildRepairPrompt: (text, errors) => `${messages.at(-1)!.content}\nCorrect the JSON split plan using the original source line numbers. Preserve all source text. ${errors.join('\n')}\n${text}`,
  })
  input.publishStep?.({ kind: 'compile', status: 'start', stepId: 'document.validate' })
  if (!parsed.value) throw new HttpError(422, 'SCRIPT_SPLIT_PLAN_INVALID', { fallbackMessage: 'The split draft could not be validated. The previous draft has been preserved.' })
  if (parsed.value.script.length > 500_000) throw new HttpError(422, 'SCRIPT_SPLIT_PLAN_TOO_LARGE', { fallbackMessage: 'This batch is too large to save as a split draft.' })
  input.publishStep?.({ kind: 'compile', status: 'complete', stepId: 'document.validate' })
  return { status: 'sent', parts: [
    { type: 'text', text: parsed.value.summary.changeSummary! },
    { type: 'document', protocol: 'markdown', text: parsed.value.script, outline: parsed.value.outline,
      batch: { id: batch.id, index: batch.batchIndex, label: batch.label, summary: { ...parsed.value.summary, episodeSeconds } } },
  ] }
}
