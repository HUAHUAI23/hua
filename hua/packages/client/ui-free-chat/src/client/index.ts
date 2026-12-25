/** Client plugin registering the free-chat knowledge base and prompt preset toolbar controls. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import freeChatRemote from '@hua/free-chat/remote'
import knowledgeRemote from '@hua/knowledge/remote'
import promptPresetsRemote from '@hua/prompt-presets/remote'
import { FreeChatToolbar } from './FreeChatToolbar.tsx'
import { en, formatMessage, zh, type FreeChatLocaleKey } from './locales.ts'
import type { FreeChatToolbarActions, FreeChatTranslator } from './types.ts'

export {
  FreeChatToolbar,
  resolveToolbarDensity,
  TOOLBAR_FULL_FALLBACK_WIDTH,
  TOOLBAR_ICON_MIN_WIDTH,
  TOOLBAR_ICON_ROW_MAX_WIDTH,
  type FreeChatToolbarDensity,
  type FreeChatToolbarProps,
} from './FreeChatToolbar.tsx'
export {
  KnowledgePicker,
  KnowledgePopoverContent,
  type KnowledgePickerProps,
  type KnowledgePopoverContentProps,
} from './KnowledgePicker.tsx'
export {
  PresetManagerModal,
  type PresetManagerModalProps,
} from './PresetManagerModal.tsx'
export {
  PresetPicker,
  PresetPopoverContent,
  type PresetPickerProps,
  type PresetPopoverContentProps,
} from './PresetPicker.tsx'
export { PopoverPortal, type PopoverPortalProps } from './PopoverPortal.tsx'
export {
  buildPresetVariableValues,
  errorMessage,
  extractTemplateVariables,
  filterCollections,
  groupPresetsByCategory,
  validateCollectionName,
  validateImportForm,
  validatePresetForm,
  type PresetCategoryGroup,
  type QuickImportFormValues,
  type TemplateVariableParseResult,
} from './domain.ts'
export { en, formatMessage, zh, type FreeChatLocaleKey } from './locales.ts'
export type { FreeChatToolbarActions, FreeChatTranslator } from './types.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'hua.freeChat': FreeChatLocaleKey }
}

/** Slot entry id registered in `conversation.input.left`. */
export const HUA_FREE_CHAT_TOOLBAR_SLOT_ID = 'hua-free-chat-toolbar'

const NS = 'hua.freeChat'

/** Required Client services for slot registration, localization, and Host remotes. */
export const inject = ['slots', 'locale', 'remote']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) {
    const error = new Error(result.error.message) as Error & { code?: string }
    error.code = result.error.code
    throw error
  }
  return result.value
}

/**
 * Mount the free-chat, knowledge, and prompt-preset remotes and register the composer toolbar controls.
 * @param ctx - Client Cordis context.
 * @returns Cleanup releasing mounted remote descriptors.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposeFreeChat = await ctx.remote.$mount(freeChatRemote)
  try {
    const disposeKnowledge = await ctx.remote.$mount(knowledgeRemote)
    try {
      const disposePresets = await ctx.remote.$mount(promptPresetsRemote)
      try {
        ctx.inject(['remote.freeChat', 'remote.knowledge', 'remote.promptPresets'], register)
        return async () => {
          await Promise.all([disposeFreeChat(), disposeKnowledge(), disposePresets()])
        }
      } catch (error) {
        await disposePresets()
        throw error
      }
    } catch (error) {
      await disposeKnowledge()
      throw error
    }
  } catch (error) {
    await disposeFreeChat()
    throw error
  }
}

function register(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-free-chat: locales')
  const rawT = ctx.locale.bind(NS) as (key: FreeChatLocaleKey) => string
  const t: FreeChatTranslator = (key, params) => formatMessage(rawT(key), params)

  const actions: FreeChatToolbarActions = {
    getBinding: sessionId => ctx.remote.freeChat.getBinding(sessionId).then(unwrap),
    setCollection: (sessionId, collectionId) => ctx.remote.freeChat.setCollection(sessionId, collectionId).then(unwrap),
    setPreset: (sessionId, selection) => ctx.remote.freeChat.setPreset(sessionId, selection).then(unwrap),
    listCollections: () => ctx.remote.knowledge.listCollections().then(unwrap),
    createCollection: name => ctx.remote.knowledge.createCollection(name).then(unwrap),
    importEntry: request => ctx.remote.knowledge.importEntry(request).then(unwrap),
    listPresets: () => ctx.remote.promptPresets.list(undefined).then(unwrap),
    createPreset: input => ctx.remote.promptPresets.create(input).then(unwrap),
    updatePreset: (id, patch) => ctx.remote.promptPresets.update(id, patch).then(unwrap),
    deletePreset: id => ctx.remote.promptPresets.delete(id).then(unwrap),
  }

  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: HUA_FREE_CHAT_TOOLBAR_SLOT_ID,
    order: 10,
    inject: () => ({ actions, t }),
  }, FreeChatToolbar))
}
