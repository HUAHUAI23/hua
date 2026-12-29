/** 内容增长时停在末尾，读者向上翻看后不再滚动。移植 mina DocumentPanel 的跟随滚动。 */
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useHandler } from './useHandler.ts'

/** 距末尾不足此像素时继续跟随。 */
const FOLLOW_DISTANCE = 48

/** 滚动容器及跟随状态。 */
export interface FollowScroll<Element extends HTMLElement> {
  readonly container: RefObject<Element | null>
  readonly following: boolean
  readonly onScroll: () => void
  /** 回到末尾并继续跟随。 */
  readonly latest: () => void
}

/**
 * @param content - 容器显示的内容，变化后检查滚动位置。
 * @returns 供容器使用的引用、滚动回调和当前状态。
 */
export function useFollowScroll<Element extends HTMLElement>(content: string): FollowScroll<Element> {
  const container = useRef<Element>(null)
  const top = useRef(0)
  const [following, setFollowing] = useState(true)
  useLayoutEffect(() => {
    const element = container.current
    if (!element || !following) return
    element.scrollTop = element.scrollHeight
    top.current = element.scrollTop
  }, [content, following])
  const onScroll = useHandler(() => {
    const element = container.current
    if (!element) return
    const { scrollTop, scrollHeight, clientHeight } = element
    const remaining = scrollHeight - clientHeight - scrollTop
    // 向上翻动即停止跟随。内容重写变短时也会上移，此时仍在末尾。
    setFollowing(scrollTop < top.current ? following && remaining < 2 : following || remaining < FOLLOW_DISTANCE)
    top.current = scrollTop
  })
  const latest = useHandler(() => { setFollowing(true) })
  return { container, following, onScroll, latest }
}
