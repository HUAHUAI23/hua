/** 画布和稿件共用的会话引用条。 */
import { useLayoutEffect, useRef } from 'react'
import css from './topic.module.css'

/**
 * @param props - 引用内容、可选字数、移除操作及发送前的处理。接管发送时由调用方取消事件。
 * @returns 仅作用于所在会话输入框的引用按钮。
 */
export function TopicButton({ label, count, removeLabel, dismiss, onSend }: {
  label: string
  count?: string
  removeLabel: string
  dismiss: () => void
  onSend: (event: Event) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const seat = host.current?.closest<HTMLElement>('[data-composer-seat]')
    if (!seat) return
    // 与主输入框 keymap 一致，Safari 确认候选词的 Enter 可能晚于 compositionend。
    let composing = false
    let composingUntil = 0
    const start = () => { composing = true }
    const end = () => { composing = false; composingUntil = Date.now() + 10 }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || event.repeat || event.shiftKey || event.altKey || event.defaultPrevented) return
      if (event.getModifierState('AltGraph') || (event.ctrlKey && event.metaKey)) return
      // 部分输入法只用旧键码 229 标记选词。
      // oxlint-disable-next-line typescript/no-deprecated
      if (event.isComposing || event.keyCode === 229 || composing || Date.now() < composingUntil) return
      if (!(event.target instanceof HTMLElement) || !event.target.matches('[data-composer-input]')) return
      if (seat.querySelector('[data-composer-card] button[aria-busy]:disabled')) return
      const menu = seat.querySelector('[data-composer-overlay] [role=listbox]')
      if (menu && (!menu.closest('[data-trigger-menu]') || menu.hasAttribute('aria-activedescendant'))) return
      onSend(event)
    }
    const click = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-composer-card] button[aria-busy=false]:enabled')) onSend(event)
    }
    seat.addEventListener('compositionstart', start, true)
    seat.addEventListener('compositionend', end, true)
    seat.addEventListener('keydown', key, true)
    seat.addEventListener('click', click, true)
    return () => {
      seat.removeEventListener('compositionstart', start, true)
      seat.removeEventListener('compositionend', end, true)
      seat.removeEventListener('keydown', key, true)
      seat.removeEventListener('click', click, true)
    }
  }, [onSend])
  return <div className={css.topic} ref={host}>
    <button type="button" onClick={dismiss} aria-label={removeLabel} title={label}>
      <span>{label}</span>{count && <span>{count}</span>}<span aria-hidden="true">×</span>
    </button>
  </div>
}
