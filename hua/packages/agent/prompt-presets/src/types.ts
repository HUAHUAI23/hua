/** 自由对话模板的 Host 与 Remote 共用类型。 */
import type { Branded } from '@deepseek-ai/dsh-brand'

/** 内置目录标识或用户模板 UUIDv7。 */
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
  /** 仅未修改的出厂版本为 true。个人版本保留 builtin: 标识。 */
  readonly builtin: boolean
  readonly variables: readonly string[]
}

/** 自由对话提示词目录。 */
export interface PromptPresets {
  /** 省略分类时列出全部，内置优先。 */
  list(category?: string): readonly PromptPreset[]
  /** 按标识读取未删除的模板。 */
  get(id: PromptPresetId): PromptPreset
  /** 创建一条可备份的用户模板。 */
  create(input: PromptPresetInput): PromptPreset
  /** 修改内置模板时保存个人版本。传入 expected 时仅覆盖内容未变的模板。 */
  update(id: PromptPresetId, patch: PromptPresetPatch, expected?: PromptPresetInput): PromptPreset
  /** 删除用户模板，或恢复内置默认值。传入 expected 时检查原内容。 */
  delete(id: PromptPresetId, expected?: PromptPresetInput): void
  /** 原样填入每个变量的值。 */
  render(id: PromptPresetId, values: Readonly<Record<string, string>>): string
}
