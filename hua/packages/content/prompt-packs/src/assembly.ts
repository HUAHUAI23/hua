import type { PromptAssemblyInput, PromptPreview } from './types.ts'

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
  return previewPrompt(input).prompt
}

/** 三段均包含实际标题，按空行拼接即可还原模型的 system 消息。 */
export function previewPrompt(input: PromptAssemblyInput): PromptPreview {
  const labels = frame(input.locale)
  const system = [labels.rootTitle, labels.systemProtocol, input.protocols.system.trim()].join('\n\n')
  const modules = [labels.modules, renderModules(input, labels)].join('\n\n')
  const output = [labels.outputProtocol, input.protocols.output.trim()].join('\n\n').trimEnd()
  return { system, modules, output, prompt: [system, modules, output].join('\n\n') }
}
