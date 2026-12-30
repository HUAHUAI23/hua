/** 视频封面与原视频分开加载，封面失败不会中断播放。 */
import { useEffect, useState } from 'react'

const delays = [1000, 3000, 10000] as const

/**
 * 对同一封面地址有限次重试。更换媒体或卸载时取消计时。
 * @param url - 同源封面地址。重试时沿用原地址，Host 不接受额外的查询参数。
 * @returns 图片的渲染键、加载状态与事件处理器。fallback 表示应直接展示视频首帧。
 */
export function useVideoPoster(url: string | undefined) {
  const [state, setState] = useState<{ url: string | undefined; attempt: number; status: 'loading' | 'waiting' | 'ready' | 'fallback' }>({
    url, attempt: 0, status: 'loading',
  })
  if (state.url !== url) setState({ url, attempt: 0, status: 'loading' })
  const { attempt, status } = state
  const delay = delays[attempt]
  useEffect(() => {
    if (status !== 'waiting' || delay === undefined) return
    const timer = setTimeout(() => { setState({ url, attempt: attempt + 1, status: 'loading' }) }, delay)
    return () => { clearTimeout(timer) }
  }, [url, attempt, status, delay])
  return {
    key: `${url ?? ''}:${attempt}`,
    status,
    onLoad: () => { setState({ url, attempt, status: 'ready' }) },
    onError: () => { setState({ url, attempt, status: delay === undefined ? 'fallback' : 'waiting' }) },
  }
}
