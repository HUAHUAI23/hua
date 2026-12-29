/** 正文中的填空是不可拆开的标签，读写时保留旧模板的原始占位符。 */
import { useCallback, useLayoutEffect, useRef, useState, type ClipboardEvent } from 'react'
import { Button } from '@hua/ui-kit/client'
import type { KnowledgeTranslate } from './types.ts'
import css from './templates.module.css'

const fieldName = /^[\p{L}_][\p{L}\p{N}_]{0,63}$/u

function parse(text: string) {
  const fragment = document.createDocumentFragment()
  for (const part of text.split(/(\{\{[^{}]+\}\})/gu)) {
    if (!part) continue
    const name = part.slice(2, -2).trim()
    if (!part.startsWith('{{') || !part.endsWith('}}') || !fieldName.test(name)) {
      fragment.append(part)
      continue
    }
    const element = document.createElement('span')
    element.contentEditable = 'false'
    element.dataset.token = part
    element.textContent = name
    fragment.append(element)
  }
  return fragment
}

function selectedRange(root: HTMLElement) {
  const selection = window.getSelection()
  if (!selection?.rangeCount) return
  const range = selection.getRangeAt(0)
  if (root.contains(range.commonAncestorContainer)) return range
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
  const valid = fieldName.test(field?.trim() ?? '')
  useLayoutEffect(() => {
    const root = editor.current
    if (!root) return
    root.replaceChildren(parse(initial))
    caret.current = null
    setField(undefined)
  }, [initial])
  const open = useCallback(() => { setField('') }, [])
  const close = useCallback(() => { setField(undefined) }, [])
  function insertAt(root: HTMLElement, range: Range, content: DocumentFragment) {
    const last = content.lastChild
    if (!last) return
    range.deleteContents()
    range.insertNode(content)
    range.setStartAfter(last)
    range.collapse(true)
    root.focus()
    window.getSelection()?.removeAllRanges()
    window.getSelection()?.addRange(range)
    change(serialize(root))
  }
  function insert() {
    const root = editor.current
    if (!root || !valid || !field || disabled) return
    const range = caret.current ?? document.createRange()
    if (!root.contains(range.commonAncestorContainer)) {
      range.selectNodeContents(root)
      range.collapse(false)
    }
    insertAt(root, range, parse('{{' + field.trim() + '}}'))
    setField(undefined)
  }
  function copySelection(event: ClipboardEvent<HTMLDivElement>) {
    const root = event.currentTarget
    const range = selectedRange(root)
    if (!range || range.collapsed || disabled) return
    const selected = range.cloneContents()
    if (!selected.querySelector('[data-token]')) return
    event.preventDefault()
    event.clipboardData.setData('text/plain', serialize(selected))
    if (event.type === 'cut') {
      range.deleteContents()
      change(serialize(root))
    }
  }
  function paste(event: ClipboardEvent<HTMLDivElement>) {
    const root = event.currentTarget
    const range = selectedRange(root)
    if (!range || disabled) return
    const text = event.clipboardData.getData('text/plain')
    if (!text.includes('{{')) return
    const content = parse(text)
    if (!content.childElementCount) return
    event.preventDefault()
    insertAt(root, range, content)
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
      onBlur={event => { caret.current = selectedRange(event.currentTarget)?.cloneRange() ?? null }}
      onCopy={copySelection} onCut={copySelection} onPaste={paste}
      onInput={event => { change(serialize(event.currentTarget)) }} />
  </>
}
