import type { ChatThread } from '@mina/contracts/modules/chat'

/** Resolve the label shown for a thread, falling back to the untitled placeholder. */
export const threadLabel = (thread: ChatThread, untitledLabel: string): string =>
  thread.title ?? untitledLabel

/**
 * Filter threads by a free-text query against their visible label. An empty
 * query returns the list unchanged so callers can render the full history.
 */
export const filterThreadsByQuery = (
  threads: readonly ChatThread[],
  query: string,
  untitledLabel: string,
): ChatThread[] => {
  const normalized = query.trim().toLowerCase()
  if (!normalized) {
    return [...threads]
  }
  return threads.filter((thread) => threadLabel(thread, untitledLabel).toLowerCase().includes(normalized))
}
