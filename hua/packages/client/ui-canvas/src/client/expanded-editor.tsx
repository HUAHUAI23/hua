/** Canvas text and prompt editors share the inline field's draft and save path. */
import { IconFullscreenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, Dialog, TextArea } from '@hua/ui-kit/client'
import { useCallback, useRef, useState, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react'
import { useAssetNames, usePromptAssets } from './asset-names.ts'
import type { CanvasTranslate } from './node-registry.ts'
import css from './surface.module.css'

interface EditorProps {
  t: CanvasTranslate
  kind: 'text' | 'prompt'
  description?: string | undefined
  disabled?: boolean | undefined
  value: string
  onChange: (value: string) => void
  conflict?: ReactNode
}

/**
 * Replace the current selection with a readable asset reference, separated from adjacent words.
 * @param value - Displayed draft.
 * @param token - Reference including the leading @.
 * @param selection - Caret or selected range, defaulting to the end.
 * @returns The updated draft and caret after the inserted reference.
 */
export function insertReference(value: string, token: string, selection?: { start: number; end: number }) {
  const before = value.slice(0, selection?.start ?? value.length)
  const after = value.slice(selection?.end ?? value.length)
  const lead = before && !/\s$/u.test(before) ? ' ' : ''
  const trail = after && !/^\s/u.test(after) ? ' ' : ''
  const prefix = before + lead + token + trail
  return { shown: prefix + after, caret: prefix.length }
}

/**
 * Open the editor from the field toolbar or from a text card's title.
 * @param props - Field binding and optional card or composer visibility state.
 * @returns The expand action and its modal while open.
 */
export function ExpandEditor({ visibility, ...props }: EditorProps & {
  visibility?: { open: boolean; change: (open: boolean) => void }
}) {
  const [localOpen, setLocalOpen] = useState(false)
  const change = visibility?.change ?? setLocalOpen
  const close = useCallback(() => { change(false) }, [change])
  const label = props.t(props.kind === 'prompt' ? 'expandPrompt' : 'expandText')
  return <>
    <button type="button" className={`${css.promptActionButton} nodrag nopan`} data-action={`expand-${props.kind}`}
      aria-label={label} title={label} disabled={props.disabled} onClick={() => { change(true) }}>
      <IconFullscreenOutlineRegular size={14} aria-hidden="true" />
    </button>
    {(visibility?.open ?? localOpen) && <EditorDialog {...props} close={close} />}
  </>
}

function EditorDialog({ t, kind, description, value, onChange, disabled, conflict, close }: EditorProps & { close: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null)
  const names = useAssetNames()
  const assets = usePromptAssets()
  const prompt = kind === 'prompt'
  const label = t(prompt ? 'prompt' : 'body')
  const choices = prompt ? names.encode(value).choices : []
  const [copy, setCopy] = useState<'copiedText' | 'copyFailed'>()
  // Asset insertions and typing use the same undo stack. Accepting an external version resets it.
  const [history, setHistory] = useState({ entries: [value], index: 0 })
  if (history.entries[history.index] !== value) setHistory({ entries: [value], index: 0 })
  const edit = useCallback((next: string) => {
    if (next === value) return
    const entries = [...history.entries.slice(0, history.index + 1), next].slice(-100)
    setHistory({ entries, index: entries.length - 1 })
    setCopy(undefined)
    onChange(next)
  }, [history, onChange, value])
  const restore = useCallback((index: number) => {
    const next = history.entries[index]
    if (disabled || next === undefined) return
    setHistory({ ...history, index })
    setCopy(undefined)
    onChange(next)
    field.current?.focus()
  }, [disabled, history, onChange])
  const undo = useCallback(() => { restore(history.index - 1) }, [history.index, restore])
  const change = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => { edit(event.target.value) }, [edit])
  const historyShortcut = useCallback((event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || !(event.ctrlKey || event.metaKey)) return
    const key = event.key.toLowerCase()
    if (key !== 'z' && key !== 'y') return
    event.preventDefault()
    event.stopPropagation()
    restore(history.index + (key === 'y' || event.shiftKey ? 1 : -1))
  }, [history.index, restore])
  const copyAll = useCallback(() => {
    async function write() {
      try {
        await navigator.clipboard.writeText(value)
        setCopy('copiedText')
      } catch {
        setCopy('copyFailed')
      }
    }
    void write()
  }, [value])
  return <Dialog title={label} description={description} t={t} size="lg" onClose={close}
    footer={<>
      <span className={css.editorCount}>{t('characterCount', { count: Array.from(value).length })}</span>
      {copy && <span role={copy === 'copyFailed' ? 'alert' : 'status'}>{t(copy)}</span>}
      <Button disabled={disabled || history.index === 0} onClick={undo}>{t('keyboard_guide_edit_undo')}</Button>
      <Button disabled={!value} onClick={copyAll}>{t('copyAll')}</Button>
      <Button variant="primary" onClick={close}>{t('close')}</Button>
    </>}>
    {conflict}
    {prompt && !!assets?.length && <div className={css.promptDialogAssets} role="group" aria-label={t('insertAssetRef')}>
      {assets.map(asset => {
        const token = names.display('@' + asset.refKey)
        return <button type="button" key={asset.refKey} className={css.promptActionButton} disabled={disabled} onClick={() => {
          const input = field.current
          if (!input) return
          const insertion = input.selectionEnd === value.length ? token + ' ' : token
          const { shown, caret } = insertReference(value, insertion, { start: input.selectionStart, end: input.selectionEnd })
          edit(shown)
          requestAnimationFrame(() => {
            input.focus({ preventScroll: true })
            input.setSelectionRange(caret, caret)
          })
        }}>{token}</button>
      })}
    </div>}
    {choices.length > 0 && <p role="alert">{t('ambiguousAsset')} {choices.join(' / ')}</p>}
    <TextArea ref={field} className={css.editorText} data-modal-autofocus="" aria-label={label} disabled={disabled}
      value={value} onChange={change} onKeyDown={historyShortcut} />
  </Dialog>
}
