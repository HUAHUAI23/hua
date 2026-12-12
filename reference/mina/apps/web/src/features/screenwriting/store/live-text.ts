import { create } from 'zustand'
import type { ScriptLiveText } from '@mina/contracts/modules/screenwriting'

interface LiveCall {
  documentId: string
  done: boolean
  text: string
}

interface ScriptLiveTextStore {
  /** Creative calls being written right now, by call id, in the order they started. */
  calls: Record<string, LiveCall>
  apply(packet: ScriptLiveText): void
  clear(): void
}

/**
 * Manuscript text as the model writes it, for reading along. The server sends each socket every
 * character once and in order; `offset: 0` starts a call's text over. Nothing here is saved: the
 * document that the step delivers replaces it.
 */
export const useScriptLiveTextStore = create<ScriptLiveTextStore>((set) => ({
  calls: {},
  apply: (packet) => set((state) => {
    const current = state.calls[packet.modelCallId]
    const done = packet.done === true
    if (packet.offset === 0) {
      return { calls: { ...state.calls, [packet.modelCallId]: { documentId: packet.documentId, done, text: packet.text } } }
    }
    // Text that does not continue what is shown is dropped; the next whole text restores it.
    if (!current || packet.offset !== current.text.length) {
      return current && done && !current.done ? { calls: { ...state.calls, [packet.modelCallId]: { ...current, done } } } : state
    }
    return { calls: { ...state.calls, [packet.modelCallId]: { ...current, done, text: current.text + packet.text } } }
  }),
  clear: () => set((state) => (Object.keys(state.calls).length ? { calls: {} } : state)),
}))

/** The text being written into one document: its calls' texts in the order they started. */
export const liveTextForDocument = (calls: Record<string, LiveCall>, documentId: string | undefined): string | undefined => {
  if (!documentId) return undefined
  const texts = Object.values(calls).filter((call) => call.documentId === documentId).map((call) => call.text)
  return texts.length ? texts.join('\n\n') : undefined
}

/** Re-renders only when this document's live text changes. */
export const useScriptLiveText = (documentId: string | undefined): string | undefined =>
  useScriptLiveTextStore((state) => liveTextForDocument(state.calls, documentId))
