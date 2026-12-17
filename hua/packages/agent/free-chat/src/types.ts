/** 自由对话的会话选择，供 Host 和 Typert 客户端共用。 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CollectionId } from '@hua/knowledge/types'
import type { PromptPresetId } from '@hua/prompt-presets/types'

/** 套用时一次性渲染，后续编辑模板不改变已选内容。 */
export interface PresetSelection {
  readonly id: PromptPresetId
  readonly values: Readonly<Record<string, string>>
}

/** 两个选项独立，null 表示关闭。 */
export interface FreeChatBinding {
  readonly collectionId: CollectionId | null
  readonly preset: { readonly id: PromptPresetId; readonly text: string } | null
}

/** 只操作已打开的会话。写入失败时保留原选择。 */
export interface FreeChat {
  /** 读取当前选择。 */
  getBinding(sessionId: SessionId): FreeChatBinding
  /** 切换或解绑检索集合，保留预设。 */
  setCollection(sessionId: SessionId, collectionId: CollectionId | null): FreeChatBinding
  /** 套用或取消预设，保留集合。 */
  setPreset(sessionId: SessionId, selection: PresetSelection | null): FreeChatBinding
}
