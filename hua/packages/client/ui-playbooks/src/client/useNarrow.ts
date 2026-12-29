import { useLayoutEffect, useState } from 'react'

/**
 * @param element - 被测量的容器，未挂载时为 null。
 * @param width - 判定宽度，单位为像素。
 * @returns 容器宽度不超过判定宽度。
 */
export function useNarrow(element: HTMLElement | null, width: number): boolean {
  const [narrow, setNarrow] = useState(false)
  useLayoutEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      const size = entry?.contentRect.width ?? 0
      // 切到其他面板时宽度为 0，保留原来的布局。
      if (size > 0) setNarrow(size <= width)
    })
    observer.observe(element)
    return () => { observer.disconnect() }
  }, [element, width])
  return narrow
}
