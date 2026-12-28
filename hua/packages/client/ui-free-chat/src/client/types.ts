/** Shared action and translator interfaces for `@hua/ui-free-chat` components. */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { FreeChatBinding, PresetSelection } from '@hua/free-chat/types'
import type {
  PromptPreset,
  PromptPresetId,
  PromptPresetInput,
  PromptPresetPatch,
} from '@hua/prompt-presets/types'
import type { FreeChatLocaleKey } from './locales.ts'

/** Localized lookup function for `hua.freeChat` keys with optional `{param}` interpolation. */
export type FreeChatTranslator = (
  key: FreeChatLocaleKey,
  params?: Readonly<Record<string, string | number>>,
) => string

/** Async Host service bridge consumed by free-chat toolbar and modal components. */
export interface FreeChatToolbarActions {
  /** Read the current session's prompt preset binding. */
  readonly getBinding: (sessionId: SessionId) => Promise<FreeChatBinding>
  /** Apply or clear a prompt preset for a session. */
  readonly setPreset: (sessionId: SessionId, selection: PresetSelection | null) => Promise<FreeChatBinding>
  /** List all built-in and custom prompt presets. */
  readonly listPresets: () => Promise<readonly PromptPreset[]>
  /** Create a new custom prompt preset. */
  readonly createPreset: (input: PromptPresetInput) => Promise<PromptPreset>
  /** Update an existing custom prompt preset. */
  readonly updatePreset: (id: PromptPresetId, patch: PromptPresetPatch) => Promise<PromptPreset>
  /** Delete an existing custom prompt preset. */
  readonly deletePreset: (id: PromptPresetId) => Promise<void>
}
