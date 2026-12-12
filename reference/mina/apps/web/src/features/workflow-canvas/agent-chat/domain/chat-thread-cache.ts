import type { InfiniteData } from '@tanstack/react-query'
import type { ChatThread, ChatThreadListResponse } from '@mina/contracts/modules/chat'

export type AgentChatThreadListCache = InfiniteData<ChatThreadListResponse, string | undefined> | undefined

interface UpsertChatThreadOptions {
  insertIfMissing?: boolean
}

/**
 * Insert a newly-created thread or replace an existing cached row without
 * moving page boundaries. Infinite thread pages carry opaque server cursors,
 * so existing rows must stay in their loaded page until the query refetches.
 */
export const upsertChatThread = (
  cache: AgentChatThreadListCache,
  thread: ChatThread,
  options: UpsertChatThreadOptions = {},
): NonNullable<AgentChatThreadListCache> => {
  const insertIfMissing = options.insertIfMissing ?? true
  if (!cache) {
    return {
      pageParams: [undefined],
      pages: [{ items: insertIfMissing ? [thread] : [] }],
    }
  }

  let found = false
  const pages = cache.pages.map((page) => ({
    ...page,
    items: page.items.map((item) => {
      if (item.id !== thread.id) {
        return item
      }
      found = true
      return thread
    }),
  }))

  if (!found && insertIfMissing) {
    const [firstPage, ...restPages] = pages
    pages.splice(0, pages.length, {
      ...(firstPage ?? { items: [] }),
      items: [thread, ...(firstPage?.items ?? [])],
    }, ...restPages)
  }

  return {
    pageParams: cache.pageParams,
    pages,
  }
}
