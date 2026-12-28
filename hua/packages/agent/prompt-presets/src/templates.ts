/** 内置创作目录和无表达式求值的文本占位符。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { PromptPreset, PromptPresetId, PromptPresetInput } from './types.ts'

/** 提示词错误只包含修正建议，不包含提示词正文。 */
export class PromptPresetError extends HarnessError {
  constructor(reason: 'INVALID' | 'NOT_FOUND' | 'READ_ONLY' | 'CONFLICT' | 'CORRUPT', message: string) {
    super(message, `HUA_PROMPT_PRESET_${reason}`)
    this.name = 'PromptPresetError'
  }
}

const maxBytes = 64 * 1024
const placeholder = /\{\{([^{}]*)\}\}|\{\{|\}\}/gu
const variable = /^[\p{L}_][\p{L}\p{N}_]{0,63}$/u

/** 校验模板并提取去重后的变量。 */
export function preset(id: PromptPresetId, input: PromptPresetInput, builtin = false): PromptPreset {
  const variables = new Set<string>()
  if (Buffer.byteLength(input.template) > maxBytes) throw new PromptPresetError('INVALID', '模板不能超过 64 KiB。')
  for (const match of input.template.matchAll(placeholder)) {
    const key = match[1]?.trim()
    if (!key || !variable.test(key)) throw new PromptPresetError('INVALID', '请使用 {{变量名}} 格式的占位符。')
    variables.add(key)
  }
  return Object.freeze({ id, ...input, builtin, variables: Object.freeze([...variables]) })
}

/** 在拼接前限制重复变量的展开总量。 */
export function renderTemplate(item: PromptPreset, values: Readonly<Record<string, string>>): string {
  if (Object.keys(values).length !== item.variables.length || item.variables.some(key => !Object.hasOwn(values, key))) {
    throw new PromptPresetError('INVALID', '请按模板的变量列表填写所有变量，移除多余变量。')
  }
  let bytes = 0
  const result = item.template.replace(placeholder, (_token, name: string) => {
    const value = values[name.trim()]
    if (typeof value !== 'string') throw new PromptPresetError('INVALID', '变量必须为文本。')
    bytes += Buffer.byteLength(value)
    if (bytes > maxBytes) {
      throw new PromptPresetError('INVALID', '变量必须为文本，渲染结果不能超过 64 KiB。')
    }
    return value
  })
  if (Buffer.byteLength(result) > maxBytes) throw new PromptPresetError('INVALID', '渲染结果不能超过 64 KiB。')
  return result
}

function builtin(key: string, category: string, name: string, template: string): PromptPreset {
  return preset(brandString<PromptPresetId>(`builtin:${key}`), { category, name, template }, true)
}

/** 固定标识独立于可调整的标题、分类和正文。 */
export const builtins: readonly PromptPreset[] = [
  builtin('synopsis', '故事', '故事梗概', '围绕“{{主题}}”写一段故事梗概。交代主角的目标、阻碍、转折和最后的选择。'),
  builtin('outline', '故事', '分集细纲', '将以下梗概拆成 {{集数}} 集，每集列出核心冲突、关键行动和结尾悬念。\n{{梗概}}'),
  builtin('character', '剧本', '人物小传', '根据以下故事为{{角色}}写人物小传，用具体行动体现其动机、弱点和变化。\n{{故事}}'),
  builtin('scene', '剧本', '场景对白', '把以下情节改写成剧本，标明场次、时间、地点，用动作和对白表现冲突。\n{{情节}}'),
  builtin('shots', '分镜', '镜头拆解', '按叙事顺序将以下场景拆成镜头，逐镜列出景别、画面、运镜和声音。\n{{场景}}'),
]
