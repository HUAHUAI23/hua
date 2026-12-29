/** 在当前会话的输入区逐个填写，确认后仅写入可继续编辑的普通文本。 */
import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PromptPreset } from '@hua/prompt-presets/types'
import { Button } from '@hua/ui-kit/client'
import { fillTemplate, type StartTemplate } from './domain.ts'
import type { FreeChatLocaleKey } from './locales.ts'
import css from './free-chat.module.css'

interface Props {
  readonly id: SessionId
  readonly inputActions: Pick<PropsRuntime<'conversation.input.dock'>['inputActions'], 'captureInsertion' | 'insertText'>
  readonly disabled: boolean
  readonly editors: Map<string, StartTemplate>
  readonly t: (key: FreeChatLocaleKey) => string
  readonly binding: (id: SessionId) => Promise<string | undefined>
  readonly clear: (id: SessionId) => Promise<void>
  readonly focus: (id: SessionId) => void
}

interface Fill {
  readonly item: PromptPreset
  readonly index: number
  readonly values: ReadonlyMap<string, string>
}

/** 已有会话可解除旧的长期绑定，新选择一律只插入草稿。 */
export function TemplateDock({ id, inputActions, disabled, editors, binding, clear, focus, t }: Props) {
  const [fill, setFill] = useState<Fill>()
  const [bound, setBound] = useState<string>()
  const [error, setError] = useState<FreeChatLocaleKey>()
  useEffect(() => {
    let live = true
    void binding(id).then(value => { if (live) setBound(value) }, () => { if (live) setBound(undefined) })
    return () => { live = false }
  }, [binding, id])
  useLayoutEffect(() => {
    const start: StartTemplate = (item, span) => {
      if (fill || !inputActions.insertText('', span)) return false
      setError(undefined)
      setFill({ item, index: 0, values: new Map() })
      return true
    }
    editors.set(id, start)
    return () => { if (editors.get(id) === start) editors.delete(id) }
  }, [editors, fill, id, inputActions])
  const close = useCallback(() => {
    setFill(undefined)
    setError(undefined)
    focus(id)
  }, [focus, id])
  const clearBound = useCallback(() => {
    void clear(id).then(() => { setBound(undefined); setError(undefined) }, () => { setError('clearError') })
  }, [clear, id])
  const back = useCallback(() => {
    setError(undefined)
    setFill(prev => prev && { ...prev, index: prev.index - 1 })
  }, [])
  const advance = useCallback(() => {
    if (!fill || disabled) return
    const { item, index, values } = fill
    const key = item.variables[index]
    if (key === undefined || !values.get(key)?.trim()) return
    if (index < item.variables.length - 1) {
      setFill({ item, values, index: index + 1 })
      return
    }
    const text = fillTemplate(item.template, values)
    if (text === undefined) {
      setError('tooLong')
      return
    }
    const span = inputActions.captureInsertion()
    if (!inputActions.insertText(text, { ...span, start: span.end })) {
      setError('retry')
      return
    }
    close()
  }, [close, disabled, fill, inputActions])
  if (!fill) return bound ? <div className={css.dock}>
    <span title={bound}>{t('bound')} · {bound}</span>
    <Button onClick={clearBound}>{t('clear')}</Button>
    {error && <span role="alert">{t(error)}</span>}
  </div> : null
  const { item, index, values } = fill
  const key = item.variables[index]
  if (key === undefined) return null
  const value = values.get(key) ?? ''
  const last = index === item.variables.length - 1
  return <div className={css.dock}>
    <span title={item.name}>{item.name} · {index + 1}/{item.variables.length}</span>
    <div className={css.actions}>
      <Button variant="ghost" onClick={close}>{t('cancel')}</Button>
      {index > 0 && <Button onClick={back}>{t('back')}</Button>}
      <Button variant="primary" disabled={!value.trim() || disabled} onClick={advance}>{t(last ? 'insert' : 'next')}</Button>
    </div>
    <label>{key}
      <textarea autoFocus key={key} rows={2} value={value} onChange={event => {
        setError(undefined)
        setFill({ ...fill, values: new Map(values).set(key, event.target.value) })
      }} onKeyDown={event => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') close()
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          event.stopPropagation()
          advance()
        }
      }} />
    </label>
    {error && <span role="alert">{t(error)}</span>}
  </div>
}
