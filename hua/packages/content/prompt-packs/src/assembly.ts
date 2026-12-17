import type { PromptAssemblyInput } from './types.ts'

function frame(locale: PromptAssemblyInput['locale']): {
  readonly modules: string
  readonly noEnabledModules: string
  readonly outputProtocol: string
  readonly rootTitle: string
  readonly systemProtocol: string
} {
  return locale === 'zh-Hans'
    ? {
        modules: '## 2. 可插拔提示词模块',
        noEnabledModules: '没有启用的用户提示词模块。',
        outputProtocol: '## 3. 输出协议',
        rootTitle: '# Hua 链提示词',
        systemProtocol: '## 1. 系统协议',
      }
    : {
        modules: '## 2. Prompt modules',
        noEnabledModules: 'No enabled user prompt modules.',
        outputProtocol: '## 3. Output protocol',
        rootTitle: '# Hua chain prompt',
        systemProtocol: '## 1. System protocol',
      }
}

function renderModules(input: PromptAssemblyInput, labels: ReturnType<typeof frame>): string {
  const enabled = input.modules.filter(module => module.isEnabled)
  if (enabled.length === 0) return labels.noEnabledModules
  return enabled.map((module, index) => `### ${index + 1}. ${module.name}\n${module.content.trim()}`).join('\n\n')
}

/**
 * Assemble the code-owned protocol ends and the ordered editable middle layer.
 * @param input - Locale, resolved modules and immutable protocol text.
 * @returns The deterministic three-layer prompt sent to a chain model.
 */
export function assemblePrompt(input: PromptAssemblyInput): string {
  const labels = frame(input.locale)
  return [
    labels.rootTitle,
    labels.systemProtocol,
    input.protocols.system.trim(),
    labels.modules,
    renderModules(input, labels),
    labels.outputProtocol,
    input.protocols.output.trim(),
  ].join('\n\n').trim()
}
