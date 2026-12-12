/** The canvas assistant's own UI state: the pinned target and each conversation's unsent text. */
import { create } from 'zustand'

import { useAgentChatUiStore } from '../agent-chat/store/agent-chat-ui-store'
import type { CanvasAssistantTarget } from './target'

interface CanvasAssistantState {
  pinned: CanvasAssistantTarget | undefined
  /** Unsent text by conversation scope, so switching targets never loses a draft. */
  drafts: Record<string, string>
  /** The canvas host's run action, so an accepted proposal can be run from the panel. */
  nodeRunner: ((nodeId: string) => void) | undefined
}

interface CanvasAssistantActions {
  pin(target: CanvasAssistantTarget | undefined): void
  setDraft(scopeKey: string, text: string): void
  reset(): void
  setNodeRunner(runner: ((nodeId: string) => void) | undefined): void
}

export const useCanvasAssistantStore = create<CanvasAssistantState & CanvasAssistantActions>((set) => ({
  drafts: {},
  nodeRunner: undefined,
  pinned: undefined,
  pin: (target) => set({ pinned: target }),
  reset: () => set({ drafts: {}, pinned: undefined }),
  setNodeRunner: (runner) => set({ nodeRunner: runner }),
  setDraft: (scopeKey, text) => set((state) => {
    if ((state.drafts[scopeKey] ?? '') === text) return state
    const drafts = { ...state.drafts }
    if (text) drafts[scopeKey] = text
    else delete drafts[scopeKey]
    return { drafts }
  }),
}))

/** Open the side panel, optionally pinned to a target (a node form's AI button pins its node). */
export const openCanvasAssistant = (pin?: CanvasAssistantTarget): void => {
  if (pin) useCanvasAssistantStore.getState().pin(pin)
  useAgentChatUiStore.getState().openChat()
}
