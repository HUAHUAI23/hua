/** 账单列表共用的分页读取。 */
import { useCallback, useEffect, useRef, useState } from 'react'

interface Page<T> { readonly items: readonly T[]; readonly nextCursor: string | null }

/** 分页列表的当前内容与操作。 */
export interface Pages<T> {
  readonly items: readonly T[]
  readonly loading: boolean
  /** 最近一次读取的错误，已读到的内容仍然保留。 */
  readonly error: unknown
  readonly hasMore: boolean
  /** 读取下一页；上一次失败时重试同一页。 */
  readonly more: () => void
  /** 从第一页重新读取。 */
  readonly reload: () => void
}

/**
 * 从第一页开始读取，`load` 变化时丢弃旧结果重新读取。
 * @param load - 按 cursor 读取一页，筛选条件变化时传入新的函数。
 * @returns 已读到的内容与操作。
 */
export function usePages<T>(load: (cursor: string | undefined) => Promise<Page<T>>): Pages<T> {
  const [state, setState] = useState<{ items: readonly T[]; cursor: string | null; loading: boolean; error: unknown }>(
    { items: [], cursor: null, loading: true, error: null },
  )
  const revision = useRef(0)
  const read = useCallback((cursor: string | null) => {
    const current = ++revision.current
    setState(previous => ({ ...previous, ...(cursor === null ? { items: [], cursor: null } : {}), loading: true, error: null }))
    load(cursor ?? undefined).then(
      page => {
        if (current !== revision.current) return
        setState(previous => ({
          items: cursor === null ? page.items : [...previous.items, ...page.items], cursor: page.nextCursor, loading: false, error: null,
        }))
      },
      (error: unknown) => { if (current === revision.current) setState(previous => ({ ...previous, loading: false, error })) },
    )
  }, [load])
  useEffect(() => {
    read(null)
    return () => { revision.current++ }
  }, [read])
  return {
    items: state.items, loading: state.loading, error: state.error, hasMore: state.cursor !== null,
    more: () => { read(state.cursor) },
    reload: () => { read(null) },
  }
}
