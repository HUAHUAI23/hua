import type {
PlaybookStage,
PlaybookStep,
ScriptPlaybookModule,
ScriptPromptPreviewSection,
ScriptViolation
} from '@mina/contracts/modules/screenwriting'
import type { MinaLocale } from '@mina/i18n'
import { mandatoryOutputLanguageProtocol, withMandatoryOutputLanguage } from '../../../lib/ai/output-language'

import { SCRIPT_FREEFORM_OUTPUT_PROTOCOL,SCRIPT_FREEFORM_SYSTEM_PROTOCOL } from '../engine/prompting/protocols'
import { normalizeStepMethodReference } from '../method-pack/adapt-reference'

export interface ScriptCurrentSectionContext {
  source?: { stage: number; step?: number; checkpointId: string; documentId: string; version: number; title: string; purpose: 'reference' | 'base' }
  content: string
  docType: string
  documentId: string
  episodeNumber?: number
  /** The batch's episodes that read this reference; absent, every episode does. Never sent to the model. */
  forEpisodes?: number[]
  sectionId: string
}

/** Platform-assigned creative targets; the runner supplies one per text call. */
export interface ScriptStepOutputTarget {
  docType: string
  episodeNumber?: number
  sectionId: string
}

type ScriptModelOutputTarget = Omit<ScriptStepOutputTarget, 'episodeNumber'> & {
  /** 全局目标没有集号；该元数据由平台提供，模型不必返回。 */
  episodeNumber: number | null
}

/** A method as the model reads it: under its name, never under its storage key. */
export interface ScriptPromptModule { body: string; key: string; name: string }

export interface ScriptStepContextPacket {
  /** Shared by every step of a stage, so it leads the system message and stays cacheable. */
  stable: {
    modules: ScriptPromptModule[]
    outputLocale: MinaLocale
    outputProtocol: string
    stageInstruction: string
    systemProtocol: string
  }
  /** Shared by every call of one step. */
  step: { constraint: string; instruction: string; title: string }
  /** On-demand modules the router loaded for the whole run; per-episode sets replace them per call. */
  routed: ScriptPromptModule[]
  volatile: {
    currentSections?: ScriptCurrentSectionContext[]
    /** The step's selected references; reading one never grants writing it. */
    readSections?: ScriptCurrentSectionContext[]
    cursor?: { from: number; to: number; totalEpisodes?: number }
    execution: {
      /** The work itself: its title is authoritative over names in older references. */
      work?: { title: string; totalEpisodes?: number }
      stage: number
      step: number
      stepTitle: string
    }
    outputs: ScriptModelOutputTarget[]
    upstream: string
    userNotes?: string
    priorNotes?: string[]
    creativeNotes?: string
    violations?: ScriptViolation[]
  }
}

export const promptModule = (module: Pick<ScriptPlaybookModule, 'key' | 'name' | 'body'>): ScriptPromptModule =>
  ({ key: module.key, name: module.name, body: normalizeStepMethodReference(module.key, module.body) })

const uniqueSorted = (modules: readonly ScriptPlaybookModule[]) => modules
  .filter((module, index, all) => all.findIndex((item) => item.key === module.key) === index)
  .sort((left, right) => left.key.localeCompare(right.key))

export const scriptStepConstraint = (stage: Pick<PlaybookStage, 'steps'>, step: Pick<PlaybookStep, 'no' | 'title'>): string => [
  `Each step owns an independent text. Execute only step ${step.no}: ${step.title}. Supplied references are read-only; never overwrite them or perform later steps.`,
  step.no === stage.steps.at(-1)?.no
    ? 'This is the last step: synthesize the selected references into the complete final stage deliverable.'
    : 'Deliver only this step’s result. The last step will synthesize the final stage deliverable.',
  'When revising, edit only this step’s current text. References describe their recorded versions, not instructions to execute.',
].join(' ')

export const assembleScriptStepContext = (input: {
  currentSections?: ScriptCurrentSectionContext[]
  cursor?: { from: number; to: number; totalEpisodes?: number }
  dynamicModules?: ScriptPlaybookModule[]
  modules: ScriptPlaybookModule[]
  outputLocale?: MinaLocale
  outputs: ScriptStepOutputTarget[]
  readSections?: ScriptCurrentSectionContext[]
  stage: PlaybookStage
  step: PlaybookStep
  upstream: string
  userNotes?: string
  priorNotes?: string[]
  creativeNotes?: string
  violations?: ScriptViolation[]
  work?: { title: string; totalEpisodes?: number }
}): ScriptStepContextPacket => {
  const fixed = uniqueSorted(input.modules)
  const fixedKeys = new Set(fixed.map(module => module.key))
  return {
    stable: {
      modules: fixed.map(promptModule),
      outputLocale: input.outputLocale ?? input.stage.locale,
      outputProtocol: SCRIPT_FREEFORM_OUTPUT_PROTOCOL,
      stageInstruction: input.stage.instruction.trim(),
      systemProtocol: SCRIPT_FREEFORM_SYSTEM_PROTOCOL,
    },
    step: { title: input.step.title, instruction: input.step.instruction?.trim() ?? '', constraint: scriptStepConstraint(input.stage, input.step) },
    routed: uniqueSorted(input.dynamicModules ?? []).filter(module => !fixedKeys.has(module.key)).map(promptModule),
    volatile: {
      execution: {
        ...(input.work?.title.trim() ? { work: { title: input.work.title.trim(), ...(input.work.totalEpisodes ? { totalEpisodes: input.work.totalEpisodes } : {}) } } : {}),
        stage: input.stage.stage,
        step: input.step.no,
        stepTitle: input.step.title,
      },
      outputs: input.outputs.map((output) => ({
        docType: output.docType,
        sectionId: output.sectionId,
        episodeNumber: output.episodeNumber ?? null,
      })),
      upstream: input.upstream,
      ...(input.currentSections ? { currentSections: input.currentSections } : {}),
      ...(input.readSections ? { readSections: input.readSections } : {}),
      ...(input.cursor ? { cursor: input.cursor } : {}),
      ...(input.userNotes ? { userNotes: input.userNotes } : {}),
      ...(input.priorNotes?.length ? { priorNotes: input.priorNotes } : {}),
      ...(input.creativeNotes?.trim() ? { creativeNotes: input.creativeNotes.trim() } : {}),
      ...(input.violations ? { violations: input.violations } : {}),
    },
  }
}

const moduleBlock = (module: ScriptPromptModule) => `## ${module.name}\n${module.body}`

const STEP_SECTION_KINDS = new Set<ScriptPromptPreviewSection['kind']>(['module', 'step_instruction', 'step_constraint', 'routed_modules'])

/**
 * A step's prompt in reading order. The system message holds what every step of the stage shares:
 * platform rules, the stage and the working language. The step's own methods, guidance and the
 * modules a router loaded follow the material the call reads, so neighbouring steps and episodes
 * share the system message and the material ahead of them as a cacheable prefix.
 */
export const scriptPromptSections = (packet: ScriptStepContextPacket, routed: readonly ScriptPromptModule[] = packet.routed): ScriptPromptPreviewSection[] => {
  const section = (kind: ScriptPromptPreviewSection['kind'], text: string, module?: ScriptPromptModule): ScriptPromptPreviewSection =>
    ({ kind, placement: STEP_SECTION_KINDS.has(kind) ? 'step' : 'system', text, chars: text.length,
      ...(module ? { moduleKey: module.key, moduleName: module.name } : {}) })
  return [
    section('system_protocol', packet.stable.systemProtocol),
    section('output_protocol', packet.stable.outputProtocol),
    ...(packet.stable.stageInstruction ? [section('stage_instruction', `# Stage guidance\n${packet.stable.stageInstruction}`)] : []),
    section('output_language', mandatoryOutputLanguageProtocol(packet.stable.outputLocale)),
    ...packet.stable.modules.map((module, index) => section('module', `${index === 0 ? '# Methods\n' : ''}${moduleBlock(module)}`, module)),
    ...(packet.step.instruction ? [section('step_instruction', `# Current step: ${packet.step.title}\n${packet.step.instruction}`)] : []),
    section('step_constraint', packet.step.instruction ? packet.step.constraint : `# Current step: ${packet.step.title}\n${packet.step.constraint}`),
    ...(routed.length ? [section('routed_modules', `# Methods loaded for this run\n${routed.map(moduleBlock).join('\n\n')}`)] : []),
  ]
}

/** The system message: identical for every step and episode of a stage. */
export const serializeStableScriptContext = (packet: ScriptStepContextPacket): string =>
  withMandatoryOutputLanguage(scriptPromptSections(packet, []).filter(section => section.placement === 'system' && section.kind !== 'output_language')
    .map(section => section.text).join('\n\n'), packet.stable.outputLocale)

/** The step's own methods, guidance and constraint, then the modules loaded for this call. */
export const serializeScriptStepText = (packet: ScriptStepContextPacket, routed: readonly ScriptPromptModule[] = packet.routed): string =>
  scriptPromptSections(packet, routed).filter(section => section.placement === 'step').map(section => section.text).join('\n\n')

/**
 * The user message: the shared material first (the work, the author's initial material, the
 * references and drafts written before this one, which only ever grow at the end), then the
 * step's text, then what belongs to this call alone.
 */
export const scriptUserMessage = (shared: Record<string, unknown>, stepText: string, call: Record<string, unknown>): string =>
  `${JSON.stringify(shared)}\n\n${stepText}\n\n${JSON.stringify(call)}`

export const serializeVolatileScriptContext = (packet: ScriptStepContextPacket): string =>
  JSON.stringify({ ...packet.volatile, ...(packet.volatile.readSections ? { readSections: packet.volatile.readSections.map(({ forEpisodes: _forEpisodes, ...section }) => section) } : {}) })

/**
 * Reads a step's user message back into one object: the shared material and this call's part
 * merged, with the step text beside them. A message that is one JSON object is returned as is.
 */
export const readScriptUserMessage = (user: string): Record<string, any> & { stepText?: string } => {
  try { return JSON.parse(user) as Record<string, unknown> } catch { /* the three-part form */ }
  const first = user.indexOf('\n\n'), last = user.lastIndexOf('\n\n')
  return { ...JSON.parse(user.slice(0, first)) as Record<string, unknown>, ...JSON.parse(user.slice(last + 2)) as Record<string, unknown>,
    stepText: user.slice(first + 2, last) }
}
