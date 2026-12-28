/** 自由对话的会话选择，供 Host 和 Typert 客户端共用。 */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CollectionId } from '@hua/knowledge/types'
import type { PromptPresetId } from '@hua/prompt-presets/types'

/** 套用时一次性渲染，后续编辑模板不改变已选内容。 */
export interface PresetSelection {
  readonly id: PromptPresetId
  readonly values: Readonly<Record<string, string>>
}

/** collectionId 仅供读取历史事件，当前会话始终返回 null。 */
export interface FreeChatBinding {
  readonly collectionId: CollectionId | null
  readonly preset: { readonly id: PromptPresetId; readonly text: string } | null
}

/** 只操作已打开的会话。写入失败时保留原选择。 */
export interface FreeChat {
  /** 读取当前选择。 */
  getBinding(sessionId: SessionId): FreeChatBinding
  /** 套用或取消预设。 */
  setPreset(sessionId: SessionId, selection: PresetSelection | null): FreeChatBinding
}
