import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { AgentPromptModule, PromptModuleInput } from '@mina/contracts/modules/agent/prompt-module'
import type { MinaLocale } from '@mina/i18n'
import { withMandatoryOutputLanguage } from '../../../../lib/ai/output-language'

import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import type { ChainPrompts, ChainRuntimeDeps } from '../chain-module'
import { runLocale } from '../runtime/messages'

type PromptModuleForAssembly = AgentPromptModule | PromptModuleInput

export interface AssemblePromptInput {
  locale: MinaLocale
  modules: PromptModuleForAssembly[]
  prompts: ChainPrompts
}

const enabledModules = (modules: PromptModuleForAssembly[]): PromptModuleForAssembly[] =>
  modules
    .filter((module) => module.isEnabled)
    .sort((left, right) => {
      const leftOrder = 'sortOrder' in left ? left.sortOrder : modules.indexOf(left)
      const rightOrder = 'sortOrder' in right ? right.sortOrder : modules.indexOf(right)
      return leftOrder - rightOrder
    })

const promptFrameText = (locale: MinaLocale) =>
  locale === 'zh-Hans'
    ? {
        modules: '## 2. 插拔提示词模块',
        noEnabledModules: '没有启用的用户提示词模块。',
        outputProtocol: '## 3. 输出协议',
        rootTitle: '# Mina 智能体提示词',
        systemProtocol: '## 1. 系统协议',
      }
    : {
        modules: '## 2. Prompt modules',
        noEnabledModules: 'No enabled user prompt modules.',
        outputProtocol: '## 3. Output protocol',
        rootTitle: '# Mina agent prompt',
        systemProtocol: '## 1. System protocol',
      }

const renderModules = (modules: PromptModuleForAssembly[], locale: MinaLocale): string => {
  const active = enabledModules(modules)
  if (active.length === 0) {
    return promptFrameText(locale).noEnabledModules
  }
  return active
    .map((module, index) => `### ${index + 1}. ${module.name}\n${module.content.trim()}`)
    .join('\n\n')
}

/**
 * The fixed three-layer prompt: built-in system protocol, user-editable
 * pluggable modules, built-in output protocol. Protocol content comes
 * from the chain's own prompt surface. The platform language requirement
 * is appended after editable guidance for every chain and preview.
 */
export const assemblePrompt = (input: AssemblePromptInput): string => {
  const frameText = promptFrameText(input.locale)
  return withMandatoryOutputLanguage([
    frameText.rootTitle,
    frameText.systemProtocol,
    input.prompts.systemProtocol(input.locale),
    frameText.modules,
    renderModules(input.modules, input.locale),
    frameText.outputProtocol,
    input.prompts.outputProtocol(input.locale),
  ].join('\n\n').trim(), input.locale)
}

/**
 * The standard run-time path: fetch the account's pluggable modules
 * for the chain and assemble the three-layer prompt for this run's
 * locale. Chains with one prompt surface call this; chains with
 * several surfaces fetch modules once and call `assemblePrompt` per
 * surface.
 */
export const assembleSystemForChain = async (
  deps: Pick<ChainRuntimeDeps, 'promptModulesService'>,
  input: GenerateAssistantMessageInput,
  chainKey: ChainKey,
  prompts: ChainPrompts,
): Promise<string> => {
  const modules = await deps.promptModulesService.listActiveModules(input.accountId, chainKey, runLocale(input))
  return assemblePrompt({
    locale: runLocale(input),
    modules: modules.items,
    prompts,
  })
}
