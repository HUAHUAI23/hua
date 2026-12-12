import { useEffect, useState } from 'react'
import type { InfiniteQueryObserverResult } from '@tanstack/react-query'
import type { PaginationState } from '@tanstack/react-table'

interface CursorPage<TItem> {
  items: TItem[]
  nextCursor?: string | undefined
}

interface CursorPageQuery<TItem> {
  data: { pages: Array<CursorPage<TItem>> } | undefined
  fetchNextPage(): Promise<InfiniteQueryObserverResult<unknown, Error>>
  hasNextPage: boolean
  isFetching: boolean
}

export interface CursorPageResult<TItem> {
  canNextPage: boolean
  canPreviousPage: boolean
  goNextPage(): void
  goPreviousPage(): void
  items: TItem[]
  pageCount: number
  pagination: PaginationState
  setPagination(value: PaginationState): void
}

/**
 * Turns a cursor-paged infinite query into the previous/next page controls a
 * table needs. A cursor list cannot jump, so "next" fetches only when the
 * operator walks past the last page already loaded, and stepping back is a
 * cheap move through pages the cache already holds.
 *
 * `resetKey` is the serialized filter: a narrowed filter can leave the reader
 * past the last page of the new result, so the page index returns to the top
 * whenever the query behind it changes.
 */
export const useCursorPage = <TItem>(
  query: CursorPageQuery<TItem>,
  pageSize: number,
  resetKey: unknown,
): CursorPageResult<TItem> => {
  const [pagination, setPagination] = useState<PaginationState>({ pageIndex: 0, pageSize })
  const page = query.data?.pages[pagination.pageIndex]
  const loadedPageCount = query.data?.pages.length ?? 0
  const canNextPage = Boolean(page?.nextCursor || pagination.pageIndex < loadedPageCount - 1)

  useEffect(() => {
    setPagination({ pageIndex: 0, pageSize })
  }, [pageSize, resetKey])

  return {
    canNextPage,
    canPreviousPage: pagination.pageIndex > 0,
    goNextPage: () => {
      if (!canNextPage || query.isFetching) {
        return
      }
      const nextPageIndex = pagination.pageIndex + 1
      if (nextPageIndex >= loadedPageCount && query.hasNextPage) {
        void query.fetchNextPage().then((result) => {
          if (!result.isError) {
            setPagination((current) => ({
              ...current,
              pageIndex: Math.max(current.pageIndex, nextPageIndex),
            }))
          }
        })
        return
      }
      setPagination((current) => ({ ...current, pageIndex: nextPageIndex }))
    },
    goPreviousPage: () => {
      if (pagination.pageIndex === 0 || query.isFetching) {
        return
      }
      setPagination((current) => ({ ...current, pageIndex: Math.max(0, current.pageIndex - 1) }))
    },
    items: page?.items ?? [],
    pageCount: page?.nextCursor || query.hasNextPage ? loadedPageCount + 1 : Math.max(loadedPageCount, 1),
    pagination,
    setPagination,
  }
}
