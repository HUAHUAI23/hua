/** 自由对话预设的 Host 与 Remote 共用类型。 */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** 内置目录标识或用户预设 UUIDv7。 */
export type PromptPresetId = Branded<'HuaPromptPresetId'>

/** 可编辑的提示词内容。 */
export interface PromptPresetInput {
  readonly name: string
  readonly category: string
  readonly template: string
}

/** 省略或显式传入 undefined 的字段保留原值。 */
export type PromptPresetPatch = {
  [K in keyof PromptPresetInput]?: PromptPresetInput[K] | undefined
}

/** 变量按首次出现顺序排列，同名变量只需填写一次。 */
export interface PromptPreset extends PromptPresetInput {
  readonly id: PromptPresetId
  readonly builtin: boolean
  readonly variables: readonly string[]
}

/** 自由对话提示词目录。 */
export interface PromptPresets {
  /** 省略分类时列出全部，内置优先。 */
  list(category?: string): readonly PromptPreset[]
  /** 按标识读取未删除的预设。 */
  get(id: PromptPresetId): PromptPreset
  /** 创建一条可备份的用户预设。 */
  create(input: PromptPresetInput): PromptPreset
  /** 至少提供一个值为字符串的字段。 */
  update(id: PromptPresetId, patch: PromptPresetPatch): PromptPreset
  /** 删除用户预设并保留墓碑。 */
  delete(id: PromptPresetId): void
  /** 原样填入每个变量的值。 */
  render(id: PromptPresetId, values: Readonly<Record<string, string>>): string
}
