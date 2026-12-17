/** Shared action and translator interfaces for `@hua/ui-free-chat` components. */

import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { FreeChatBinding, PresetSelection } from '@hua/free-chat/types'
import type { Collection, CollectionId, ImportRequest, ImportResult } from '@hua/knowledge/types'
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
  /** Read the current session's knowledge base and prompt preset binding. */
  getBinding(sessionId: SessionId): Promise<FreeChatBinding>
  /** Bind or clear the active knowledge collection for a session. */
  setCollection(sessionId: SessionId, collectionId: CollectionId | null): Promise<FreeChatBinding>
  /** Apply or clear a prompt preset for a session. */
  setPreset(sessionId: SessionId, selection: PresetSelection | null): Promise<FreeChatBinding>
  /** List all active local knowledge collections. */
  listCollections(): Promise<readonly Collection[]>
  /** Create (or return existing) local knowledge collection by name. */
  createCollection(name: string): Promise<Collection>
  /** Import one plain-text or Markdown entry into a collection. */
  importEntry(request: ImportRequest): Promise<ImportResult>
  /** List all built-in and custom prompt presets. */
  listPresets(): Promise<readonly PromptPreset[]>
  /** Create a new custom prompt preset. */
  createPreset(input: PromptPresetInput): Promise<PromptPreset>
  /** Update an existing custom prompt preset. */
  updatePreset(id: PromptPresetId, patch: PromptPresetPatch): Promise<PromptPreset>
  /** Delete an existing custom prompt preset. */
  deletePreset(id: PromptPresetId): Promise<void>
}
