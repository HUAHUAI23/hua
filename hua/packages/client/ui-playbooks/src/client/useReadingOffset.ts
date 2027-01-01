/** 一次稿件访问中，各阅读区域独立保存滚动位置。 */
import { useCallback } from 'react'

/**
 * @param offsets - 跳转前保留在返回记录中的位置表。
 * @param key - 阅读区域和版本。正文尚未载入时省略，避免按空容器高度截断滚动位置。
 * @returns 绑定滚动容器的引用。
 */
export function useReadingOffset(offsets: Map<string, number>, key: string | undefined) {
  return useCallback((element: HTMLElement | null) => {
    if (!element || key === undefined) return
    element.scrollTop = offsets.get(key) ?? 0
    return () => { offsets.set(key, element.scrollTop) }
  }, [key, offsets])
}
