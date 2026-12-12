import { create } from 'zustand'

export interface ComposerReference {
  outputId: string
  name: string
  /** Size, for the token hint before sending. */
  preview?: string | undefined
  charCount?: number | undefined
  /** Set when the output lives in another conversation; sending takes a copy in. */
  conversationTitle?: string | undefined
}

interface Draft { text: string; references: ComposerReference[]; focus: number }

interface ComposerState {
  drafts: Record<string, Draft>
  setText(key: string, text: string): void
  insert(key: string, text: string): void
  addReference(key: string, reference: ComposerReference): void
  removeReference(key: string, outputId: string): void
  clear(key: string): void
}

const STORAGE_PREFIX = 'mina.freeChat.draft.'
const empty = (key: string): Draft => {
  let text = ''
  try { text = localStorage.getItem(STORAGE_PREFIX + key) ?? '' } catch { /* drafts are a convenience */ }
  return { text, references: [], focus: 0 }
}
const persist = (key: string, text: string) => {
  try { if (text) localStorage.setItem(STORAGE_PREFIX + key, text); else localStorage.removeItem(STORAGE_PREFIX + key) } catch { /* ignore */ }
}

/** Unsent text and references per conversation; text survives a reload in this browser. */
export const useComposerStore = create<ComposerState>(set => {
  const update = (key: string, change: (draft: Draft) => Draft) => set(state => {
    const next = change(state.drafts[key] ?? empty(key))
    persist(key, next.text)
    return { drafts: { ...state.drafts, [key]: next } }
  })
  return {
    drafts: {},
    setText: (key, text) => update(key, draft => ({ ...draft, text })),
    insert: (key, text) => update(key, draft => ({ ...draft, text: draft.text ? `${draft.text.trimEnd()}\n\n${text}` : text, focus: draft.focus + 1 })),
    addReference: (key, reference) => update(key, draft => ({ ...draft, focus: draft.focus + 1,
      references: draft.references.some(item => item.outputId === reference.outputId) ? draft.references : [...draft.references, reference] })),
    removeReference: (key, outputId) => update(key, draft => ({ ...draft, references: draft.references.filter(item => item.outputId !== outputId) })),
    clear: key => update(key, () => ({ text: '', references: [], focus: 0 })),
  }
})

export const useDraft = (key: string): Draft => useComposerStore(state => state.drafts[key]) ?? emptyDraft(key)

const cache = new Map<string, Draft>()
const emptyDraft = (key: string): Draft => {
  const existing = cache.get(key)
  if (existing) return existing
  const draft = empty(key)
  cache.set(key, draft)
  return draft
}
