/** 正文中的填空是不可拆开的标签，读写时保留旧模板的原始占位符。 */
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@hua/ui-kit/client'
import type { KnowledgeTranslate } from './types.ts'
import css from './templates.module.css'

function chip(token: string) {
  const element = document.createElement('span')
  element.contentEditable = 'false'
  element.dataset.token = token
  element.textContent = token.slice(2, -2).trim()
  return element
}

function serialize(node: Node): string {
  if (node instanceof HTMLElement && node.dataset.token) return node.dataset.token
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? ''
  if (node instanceof HTMLBRElement) return node.nextSibling ? '\n' : ''
  return Array.from(node.childNodes, serialize).join('')
}

interface Props {
  readonly t: KnowledgeTranslate
  readonly initial: string
  readonly disabled: boolean
  readonly change: (text: string) => void
}

/** 在上一次光标位置插入填空，输入法组合期间不重建编辑器。 */
export function TemplateBody({ t, initial, change, disabled }: Props) {
  const editor = useRef<HTMLDivElement>(null)
  const caret = useRef<Range | null>(null)
  const [field, setField] = useState<string>()
  const valid = /^[\p{L}_][\p{L}\p{N}_]{0,63}$/u.test(field?.trim() ?? '')
  useLayoutEffect(() => {
    const root = editor.current
    if (!root) return
    root.replaceChildren(...initial.split(/(\{\{[^{}]+\}\})/gu).map((part, i) => i % 2 ? chip(part) : part))
    caret.current = null
    setField(undefined)
  }, [initial])
  const open = useCallback(() => { setField('') }, [])
  const close = useCallback(() => { setField(undefined) }, [])
  function insert() {
    if (!valid || !field) return
    const root = editor.current
    if (!root) return
    const range = caret.current ?? document.createRange()
    if (!root.contains(range.commonAncestorContainer)) {
      range.selectNodeContents(root)
      range.collapse(false)
    }
    const element = chip('{{' + field.trim() + '}}')
    range.deleteContents()
    range.insertNode(element)
    range.setStartAfter(element)
    range.collapse(true)
    root.focus()
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    change(serialize(root))
    setField(undefined)
  }
  return <>
    <div className={css.bar}>
      <span>{t('templateBody')}</span>
      {field === undefined
        ? <Button onClick={open} disabled={disabled}>{t('insertBlank')}</Button>
        : <form className={css.field} onSubmit={event => { event.preventDefault(); insert() }}>
          <input autoFocus aria-label={t('blankName')} placeholder={t('blankName')} value={field}
            onChange={event => { setField(event.target.value) }} onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) setField(undefined)
            }} />
          <Button type="submit" disabled={!valid || disabled}>{t('insert')}</Button>
          <Button type="button" variant="ghost" onClick={close}>{t('cancelTemplate')}</Button>
        </form>}
    </div>
    {field?.trim() && !valid && <span role="alert">{t('invalidBlank')}</span>}
    <div ref={editor} className={css.body} role="textbox" aria-label={t('templateBody')} aria-multiline="true"
      contentEditable={disabled ? false : 'plaintext-only'} suppressContentEditableWarning
      onBlur={() => {
        const selection = window.getSelection()
        if (selection?.rangeCount && editor.current?.contains(selection.getRangeAt(0).commonAncestorContainer)) {
          caret.current = selection.getRangeAt(0).cloneRange()
        }
      }}
      onInput={event => { change(serialize(event.currentTarget)) }} />
  </>
}
