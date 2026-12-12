import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { AgentPromptModule, PromptModuleInput } from '@mina/contracts/modules/agent/prompt-module'
import type { MinaLocale } from '@mina/i18n'

import type { WebMessages } from '../../../lib/i18n-messages'

export interface EditableModule {
  content: string
  id?: string
  isEnabled: boolean
  name: string
}

interface PromptPreviewFrameText {
  modules: string
  noEnabledModules: string
  outputProtocol: string
  rootTitle: string
  systemProtocol: string
}

export interface PromptModulesAutoSavePayload {
  chainKey: ChainKey
  items: PromptModuleInput[]
  locale: MinaLocale
  packageId: string
}

const promptPreviewFrameText = (m: WebMessages): PromptPreviewFrameText => ({
  modules: m.agent_settings_prompt_preview_modules(),
  noEnabledModules: m.agent_settings_prompt_preview_no_enabled_modules(),
  outputProtocol: m.agent_settings_prompt_preview_output_protocol(),
  rootTitle: m.agent_settings_prompt_preview_root_title(),
  systemProtocol: m.agent_settings_prompt_preview_system_protocol(),
})

const textBetween = (value: string, startMarker: string, endMarker: string): string | undefined => {
  const startIndex = value.indexOf(startMarker)
  const endIndex = value.indexOf(endMarker)
  if (startIndex < 0 || endIndex < 0 || endIndex <= startIndex) {
    return undefined
  }
  return value.slice(startIndex + startMarker.length, endIndex).trim()
}

const textAfter = (value: string, marker: string): string | undefined => {
  const markerIndex = value.indexOf(marker)
  if (markerIndex < 0) {
    return undefined
  }
  return value.slice(markerIndex + marker.length).trim()
}

export const enabledPromptModules = (modules: EditableModule[]): EditableModule[] =>
  modules.filter((module) => module.isEnabled && module.name.trim() && module.content.trim())

export const renderPromptModulesForPreview = (modules: EditableModule[], m: WebMessages): string => {
  const activeModules = enabledPromptModules(modules)
  if (activeModules.length === 0) {
    return promptPreviewFrameText(m).noEnabledModules
  }
  return activeModules
    .map((module, index) => `### ${index + 1}. ${module.name.trim()}\n${module.content.trim()}`)
    .join('\n\n')
}

export const renderPromptPreviewText = (
  prompt: string | undefined,
  modules: EditableModule[],
  m: WebMessages,
): string | undefined => {
  if (prompt === undefined) {
    return undefined
  }
  const frame = promptPreviewFrameText(m)
  const systemProtocol = textBetween(prompt, frame.systemProtocol, frame.modules)
  const outputProtocol = textAfter(prompt, frame.outputProtocol)
  if (systemProtocol === undefined || outputProtocol === undefined) {
    return prompt
  }
  return [
    frame.rootTitle,
    frame.systemProtocol,
    systemProtocol,
    frame.modules,
    renderPromptModulesForPreview(modules, m),
    frame.outputProtocol,
    outputProtocol,
  ].join('\n\n').trim()
}

export const promptModulesPayload = (items: EditableModule[]) => ({
  items: items
    .filter((module) => module.name.trim() && module.content.trim())
    .map((module) => ({
      content: module.content,
      ...(module.id ? { id: module.id } : {}),
      isEnabled: module.isEnabled,
      name: module.name,
    })),
})

export const toEditable = (modules: AgentPromptModule[]): EditableModule[] =>
  modules.map((module) => ({
    content: module.content,
    id: module.id,
    isEnabled: module.isEnabled,
    name: module.name,
  }))
