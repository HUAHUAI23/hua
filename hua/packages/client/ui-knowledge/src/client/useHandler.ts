import { useCallback, useLayoutEffect, useRef } from 'react'

/**
 * 只用于事件回调，渲染期间不得调用。
 * @param handler - 本次渲染的回调。
 * @returns 引用不变的回调，触发时执行最近一次渲染的 `handler`。
 */
export function useHandler<Args extends readonly unknown[], Result>(handler: (...args: Args) => Result): (...args: Args) => Result {
  const latest = useRef(handler)
  useLayoutEffect(() => { latest.current = handler })
  return useCallback((...args: Args) => latest.current(...args), [])
}
