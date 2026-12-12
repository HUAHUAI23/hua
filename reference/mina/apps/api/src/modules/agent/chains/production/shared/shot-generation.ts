import { extractReferences } from '@mina/contracts/modules/agent/reference'
import { taskKnowledgeFacts, withTargetKnowledge, knowledgeTargetKey } from '../../../core/runtime/knowledge-context'
import type { ModelMessage } from 'ai'
import { createHash } from 'node:crypto'

import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import type {
  ParsedShotProduction,
  ParsedStoryboardShot,
} from '../../../compiler/compiler-types'
import { parseShotProductionProtocol, parseStoryboardProtocol, readStoryboard } from '../../../compiler/envelope-parser'
import { shotReferenceAdvisories, sourceShotText, type ShotSource } from '../../../compiler/shot-fidelity'
import { shotTimingErrors } from '../../../compiler/shot-timing'
import type { ChainRuntimeDeps } from '../../../core/chain-module'
import { assemblePrompt } from '../../../core/prompting/assemble-prompt'
import { latestUserAttachmentContent, runLocale } from '../../../core/runtime/messages'
import {
  generateProtocolText,
  parseWithRepair,
  type ProtocolCompletionResult,
  type ProtocolParser,
} from '../../../core/runtime/protocol-completion'
import type { StepData } from '../../../core/runtime/step-events'
import { compileTexts } from '../../../compiler/compile-text'
import type { GeneratedPlanItem } from '../../shared/plan-result'
import { storyboardWritingChain } from '../../writing/storyboard/chain'

export type ProductionChainKey = 'production.single_shot' | 'production.storyboard_to_video'

/** A plan item representing a shot whose envelope could not be parsed. */
export const failedPlanItem = (
  input: GenerateAssistantMessageInput,
  shot: Pick<ParsedStoryboardShot, 'body' | 'index'>,
  generatedText: string,
  message: string,
  /** The reply did not attempt the shot (see ProtocolCompletionResult.unanswered). */
  unanswered = false,
): GeneratedPlanItem => {
  const title = compileTexts(runLocale(input)).shotTitle({ index: shot.index })
  return {
    generatedText,
    item: {
      edges: [],
      key: `shot-${shot.index}`,
      nodes: [],
      report: {
        adjustments: [],
        blockedRefs: [],
        issues: [{
          code: unanswered ? 'model_unanswered' : message.startsWith('shot.') ? 'shot_validation_failed' : 'envelope_parse_failed',
          message,
          params: {},
          severity: 'error',
        }],
      },
      status: 'failed',
      title,
    },
    sourceText: shot.body,
  }
}

/**
 * Everything a shot call is given before its own shot, ordered from
 * what every call in the run shares to what only this call needs:
 *
 *   [run context] [chain history] [this shot]
 *
 * The run context is byte-identical across the fan-out — style, the
 * reference budget, this pass's instruction — so
 * it is built once and sits at the front, where a provider's prompt
 * cache can reuse it across every shot instead of paying for it N
 * times.
 */
export const shotCallMessages = (
  runContextText: string | undefined,
  historyMessages: ModelMessage[] | undefined,
): ModelMessage[] => [
  ...(runContextText
    ? [{ content: [{ type: 'text' as const, text: runContextText }], role: 'user' as const }]
    : []),
  ...(historyMessages ?? []),
]

/**
 * Generate one shot's production text. Single-shot runs read attachments
 * here; storyboard runs share already validated visual context in history.
 */
const shotKnowledge = async <T extends Pick<ChainRuntimeDeps, 'modelFactory' | 'knowledgeRuntime' | 'knowledgeBinding' | 'knowledgeContext'>>(deps: T, input: { input: GenerateAssistantMessageInput; shotText: string; source?: ShotSource; targetModelId?: string; referenceAvailable?: boolean; chainKey: ProductionChainKey; system: string; assetManifestText: string; neighborWindow: string; runContextText?: string; historyMessages?: ModelMessage[] }) => {
  const refs = new Set(extractReferences(input.shotText).map(ref => ref.refKey)), assets = input.source?.assets.filter(asset => [asset.refKey, ...asset.variantRefKeys].some(ref => refs.has(ref)))
  const facts = taskKnowledgeFacts(input.input, { stage: 'video_prompt', targetKey: input.source?.shot.shotId ? `shot:${input.source.shot.shotId}` : knowledgeTargetKey('shot', input.shotText), sourceText: input.shotText, chainKey: input.chainKey,
    ...(input.source?.videoModel || input.targetModelId ? { modelId: input.source?.videoModel ?? input.targetModelId! } : {}),
    ...(input.referenceAvailable !== undefined ? { referenceAvailable: input.referenceAvailable } : {}),
    ...(input.source?.shot.duration?.kind === 'seconds' ? { durationSeconds: input.source.shot.duration.seconds } : input.source?.defaultDurationSeconds ? { durationSeconds: input.source.defaultDurationSeconds } : {}),
    ...(assets?.length ? { actorIds: assets.filter(asset => asset.assetType === 'character').map(asset => asset.id), assetBindings: assets.map(asset => ({ assetId: asset.id, referenceId: asset.refKey })) } : {}),
  })
  return withTargetKnowledge(deps, input.input, facts, [input.system, input.assetManifestText, input.neighborWindow, input.shotText, input.runContextText ?? '', JSON.stringify(input.historyMessages ?? [])].join('\n'))
}

export const generateShotProduction = async (
  deps: ChainRuntimeDeps,
  input: {
    assetManifestText: string
    chainKey: ProductionChainKey
    /** Prior thread messages for chains that converse over shots. */
    historyMessages?: ModelMessage[]
    includeAttachments: boolean
    input: GenerateAssistantMessageInput
    neighborWindow: string
    /**
     * Lets a completed answer to this exact request be taken from the thread's call record
     * instead of asked for again, when it still passes this parser. The request is identified
     * by everything the model was given, so a changed shot, asset, setting or instruction asks anew.
     */
    reuse?: ProtocolParser<ParsedShotProduction>
    /** Shared by every shot of the run; see {@link shotCallMessages}. */
    runContextText?: string
    shotText: string
    source?: ShotSource
    targetModelId?: string
    referenceAvailable?: boolean
    stepData?: StepData
    stepId: string
    system: string
  },
): Promise<string> => {
  deps = await shotKnowledge(deps, input)
  const text = [
    input.assetManifestText,
    input.neighborWindow,
    sourceShotText(input.shotText, input.source),
  ].filter(Boolean).join('\n\n')
  const attachmentContent = input.includeAttachments
    ? await latestUserAttachmentContent(deps, input.input)
    : []
  const precedingMessages = shotCallMessages(input.runContextText, input.historyMessages)
  const reuse = input.reuse
  return generateProtocolText(
    deps,
    { data: { chainKey: input.chainKey, ...(input.stepData ?? {}) }, input: input.input, stepId: input.stepId,
      ...(reuse ? { resumeKey: createHash('sha256').update(JSON.stringify([input.chainKey, text, precedingMessages])).digest('hex') } : {}) },
    {
      ...(reuse ? { reuseCompleted: (raw: string) => reuse(raw).ok } : {}),
      content: [{ type: 'text' as const, text }, ...attachmentContent],
      ...(precedingMessages.length > 0 ? { historyMessages: precedingMessages } : {}),
      system: input.system,
    },
  )
}

export const shotProductionParser = (requirePlan: boolean, source?: ShotSource): ProtocolParser<ParsedShotProduction> =>
  (raw) => {
    const parsed = parseShotProductionProtocol(raw, { requirePlan })
    if (!parsed.ok || !parsed.value) return { ok: false, errors: parsed.errors.map(error => error.message) }
    // The source duration wins when it is numeric (see mergeStoryboardDuration), so a different
    // number in the reply is simply overridden; only the model's real limit is an error.
    const value = mergeStoryboardDurationIfKnown(parsed.value, source?.shot)
    const errors = source?.videoModel ? shotTimingErrors({
      ...source.shot,
      ...mergeStoryboardDuration(value, source.shot),
    }, source.videoModel, source.locale, source.defaultDurationSeconds) : []
    if (errors.length) return { ok: false, errors }
    const advisories = source ? shotReferenceAdvisories(value, source) : []
    return { ok: true, value, ...(advisories.length ? { advisories } : {}) }
  }

const storyboardParser: ProtocolParser<ParsedStoryboardShot[]> = (raw) => {
  const parsed = parseStoryboardProtocol(raw)
  return parsed.ok && parsed.value
    ? { ok: true, value: parsed.value }
    : { ok: false, errors: parsed.errors.map((error) => error.message) }
}

/**
 * The shots of a storyboard. Whatever can be read is used as it is: a damaged block is reported
 * alongside, never a reason to rewrite or refuse the shots around it. Only text in which no shot
 * can be read at all is put into the protocol by the writing.storyboard prompt surface, and that
 * repair adds the envelope around the person's words without rewriting them.
 */
export const parseStoryboardWithRepair = async (
  deps: ChainRuntimeDeps,
  input: {
    chainKey: ProductionChainKey
    historyMessages?: ModelMessage[]
    input: GenerateAssistantMessageInput
    runContextText?: string
    sourceText: string
  },
): Promise<ProtocolCompletionResult<ParsedStoryboardShot[]>> => {
  const read = readStoryboard(input.sourceText)
  if (read.shots.length) {
    const problems = read.errors.map(error => `line ${error.line}: ${error.message}`)
    return { errors: [], raw: input.sourceText, value: read.shots, ...(problems.length ? { warnings: problems } : {}) }
  }
  const modules = await deps.promptModulesService.listActiveModules(input.input.accountId, 'writing.storyboard', runLocale(input.input))
  return parseWithRepair(
    deps,
    { data: { chainKey: input.chainKey }, input: input.input, stepId: 'storyboard.repair' },
    {
      buildRepairPrompt: (raw, errors) => [
        'Put the user storyboard into the storyboard protocol: add a "#shot <n>" header, an optional duration line and a "---" line around each shot. Keep every word of the shot text exactly as written; do not rewrite, shorten, merge or add content.',
        `Parser errors:\n${errors.map((error) => `- ${error}`).join('\n')}`,
        `Original input:\n${raw}`,
      ].join('\n\n'),
      historyMessages: shotCallMessages(input.runContextText, input.historyMessages),
      parse: storyboardParser,
      raw: input.sourceText,
      system: assemblePrompt({
        locale: runLocale(input.input),
        modules: modules.items,
        prompts: storyboardWritingChain.prompts,
      }),
    },
  )
}

export const parseShotProductionWithRepair = async (
  deps: Pick<ChainRuntimeDeps, 'llmTrace' | 'modelFactory' | 'timeoutMs' | 'knowledgeContext' | 'knowledgeRuntime' | 'knowledgeBinding' | 'replyTriage' | 'credentialBinding'>,
  input: {
    assetManifestText: string
    chainKey: ProductionChainKey
    generatedText: string
    historyMessages?: ModelMessage[]
    input: GenerateAssistantMessageInput
    neighborWindow: string
    requirePlan: boolean
    /** Shared by every shot of the run; see {@link shotCallMessages}. */
    runContextText?: string
    shotText: string
    source?: ShotSource
    targetModelId?: string
    referenceAvailable?: boolean
    stepData?: StepData
    stepId: string
    system: string
  },
): Promise<ProtocolCompletionResult<ParsedShotProduction> & { repairAttempts: number }> => {
  deps = await shotKnowledge(deps, input)
  const precedingMessages = shotCallMessages(input.runContextText, input.historyMessages)
  let repairAttempts = 0
  return parseWithRepair(
    deps,
    { data: { chainKey: input.chainKey, ...(input.stepData ?? {}) }, input: input.input, stepId: input.stepId },
    {
      buildRepairPrompt: (raw, errors) => { repairAttempts++; return [
        input.assetManifestText,
        input.neighborWindow,
        sourceShotText(input.shotText, input.source),
        `Invalid output:\n${raw}`,
        `Parser errors:\n${errors.map((error) => `- ${error}`).join('\n')}`,
        'Rewrite the output using ONLY the current source shot. Correct the listed problems and the output protocol, and keep everything else as it was. Preserve source dialogue, speakers, duration and the @refs that still stand for this shot\'s facts.',
      ].filter(Boolean).join('\n\n') },
      ...(precedingMessages.length > 0 ? { historyMessages: precedingMessages } : {}),
      parse: shotProductionParser(input.requirePlan, input.source),
      raw: input.generatedText,
      system: input.system,
    },
  ).then(result => ({ ...result, repairAttempts }))
}

const mergeStoryboardDurationIfKnown = (production: ParsedShotProduction, shot: ParsedStoryboardShot | undefined): ParsedShotProduction =>
  shot ? mergeStoryboardDuration(production, shot) : production

export const mergeStoryboardDuration = (
  production: ParsedShotProduction,
  shot: ParsedStoryboardShot,
): ParsedShotProduction => ({
  ...production,
  ...(shot.duration && (shot.duration.kind === 'seconds' || !production.duration) ? { duration: shot.duration } : {}),
})
