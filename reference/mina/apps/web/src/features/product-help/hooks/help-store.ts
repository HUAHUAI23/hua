/** The help card's own state: open or not, which conversation, and an error to ask about. */
import { create } from 'zustand'

export interface HelpErrorContext { code: string; message?: string | undefined }

interface HelpState {
  open: boolean
  view: 'chat' | 'history'
  conversationId: string | undefined
  /** A model picked before the conversation exists. */
  model: string | undefined
  /** The error the card was opened about; sent as a fact with the next message. */
  error: HelpErrorContext | undefined
  article: string | undefined
  setOpen(open: boolean): void
  setView(view: 'chat' | 'history'): void
  select(conversationId: string | undefined): void
  setModel(model: string | undefined): void
  setError(error: HelpErrorContext | undefined): void
  readArticle(key: string | undefined): void
}

export const useHelpStore = create<HelpState>(set => ({
  open: false,
  view: 'chat',
  conversationId: undefined,
  model: undefined,
  error: undefined,
  article: undefined,
  setOpen: open => set({ open }),
  setView: view => set({ view }),
  select: conversationId => set({ conversationId, view: 'chat', model: undefined }),
  setModel: model => set({ model }),
  setError: error => set({ error }),
  readArticle: article => set({ article }),
}))

/** Opens the card from anywhere, optionally about an error the person just saw. */
export const openHelp = (input: { error?: HelpErrorContext } = {}): void => {
  useHelpStore.setState(state => ({ open: true, view: 'chat', ...(input.error ? { error: input.error, conversationId: undefined } : {}), error: input.error ?? state.error }))
}
