/** 原位选段建议。助手只返回文字，写入仍复用作者的稿件编辑与版本操作。 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button, SegmentedControl } from '@hua/ui-kit/client'
import { passageChanges } from '@hua/playbooks/types'
import { selectionMessage } from './selectionMessage.tsx'
import type { TranslateFn } from './locales.ts'
import type { PlaceStore } from './place.ts'
import { selectedPassage, selectionReply, type Passage, type SelectionConversation } from './selection.ts'
import { PassagePreview } from './PassagePreview.tsx'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

interface Request {
  prompt: string
  after: number
  ask: boolean
}

/** 版本只绑定当前稿件、原文及选区，不会应用到同名作品或后来的稿件。 */
export interface Review extends Passage {
  key: string
  source: string
  /** 可见文字与原文不同时，仅用于恢复工具条预览。 */
  visibleText?: string
  instruction: string
  versions: string[]
  index: number
  pending?: Request | undefined
  answer?: string | undefined
}

interface Props {
  children: ReactNode
  identity: string
  title: string
  source: string
  free: boolean
  disabled: boolean
  place: PlaceStore
  conversation: SelectionConversation | undefined
  apply?: (value: string) => void | Promise<boolean>
  live?: boolean
  t: TranslateFn
}

function Waiting({ conversation, request, finish }: {
  conversation: SelectionConversation
  request: Request
  finish: (request: Request, reply: string) => void
}) {
  const { chat } = conversation
  const reply = useSyncExternalStore(
    listener => chat.subscribe(listener),
    () => selectionReply(chat.getSnapshot(), request.prompt, request.after),
  )
  useEffect(() => {
    if (reply !== undefined) finish(request, reply)
  }, [finish, reply, request])
  return null
}

const actions = ['polish', 'expandPassage', 'shorten', 'rephrase'] as const

/** @param props - 当前稿件及对应作品会话。
 * @returns 编辑器、贴近选区的操作条与逐处处理的原位建议。
 */
export function SelectionEditor({ children, identity, title, source, free, disabled, place, conversation, apply, live = false, t }: Props) {
  const editor = useRef<HTMLDivElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [rect, anchor] = useState<DOMRect>()
  const [reviews, setReviews] = useState(() => place.read().reviews)
  const state = reviews?.[identity]
  // 流式正文仍会增长。提问只保留选中的文字，不把整份实时稿写入本机记录。
  const [quoteReview, setQuoteReview] = useState<Review>()
  const current = quoteReview ?? (state?.key === identity && state.source === source ? state : undefined)
  const [saving, setSaving] = useState(false)
  const readOnly = live || !!quoteReview || disabled
  const [mode, setMode] = useState<'edit' | 'ask'>('edit')
  const ask = readOnly || mode === 'ask'
  const [value, write] = useState('')
  const [failed, fail] = useState(false)
  const [decisions, decide] = useState<Record<number, boolean>>({})
  const original = current ? current.source.slice(current.start, current.end) : ''
  const proposal = current?.versions[current.index]
  const changes = useMemo(() => proposal === undefined ? [] : passageChanges(original, proposal), [original, proposal])
  const preview = changes.length > 0
  const pending = current?.pending
  const busy = saving || !!pending
  const ready = useSyncExternalStore(
    listener => conversation?.chat.subscribe(listener) ?? (() => {}),
    () => conversation?.chat.getSnapshot() !== undefined,
  )
  const sendDisabled = busy || !ready

  function update(review?: Review, transient = !!quoteReview) {
    setQuoteReview(transient ? review : undefined)
    decide({})
    fail(false)
    if (transient) return
    const { [identity]: _, ...others } = place.read().reviews ?? {}
    const next = review ? { ...others, [identity]: review } : others
    setReviews(next)
    place.write({ reviews: next })
  }
  const close = useHandler(() => {
    update()
    write('')
    requestAnimationFrame(() => editor.current?.querySelector<HTMLElement>('[contenteditable], textarea')?.focus({ preventScroll: true }))
  })
  const select = useHandler(() => {
    if (!editor.current || pending || preview) return
    const range = selectedPassage(editor.current, source, free)
    const quote = range && 'quote' in range ? range.quote : undefined
    const selected = quote ?? source
    const passage = range && selected.slice(range.start, range.end)
    if (!range || !passage?.trim()) {
      if (current && !current.answer && !value) update()
      return
    }
    anchor(range.rect)
    if (range.start === current?.start && range.end === current.end && current.source === selected) return
    setMode(disabled || quote !== undefined ? 'ask' : 'edit')
    write('')
    update({
      key: identity, source: selected, start: range.start, end: range.end, instruction: '', versions: [], index: 0,
      ...('visibleText' in range && range.visibleText !== passage && { visibleText: range.visibleText }),
    }, quote !== undefined)
  })

  const finish = useHandler((request: Request, reply: string) => {
    const review = quoteReview ?? place.read().reviews?.[identity]
    if (!review || request !== review.pending || (!quoteReview && review.source !== source) || review.key !== identity) return
    const next = { ...review, pending: undefined }
    if (!reply) {
      update(next)
      fail(true)
    } else if (request.ask || reply === original) {
      update({ ...next, answer: request.ask ? reply : t('noPassageChanges') })
    } else {
      update({ ...next, versions: [...review.versions, reply], index: review.versions.length, answer: undefined })
    }
  })
  const sending = useRef(false)
  async function send(instruction: string, question: boolean) {
    if (!current || busy || sending.current || (!question && readOnly) || !instruction.trim()) return
    const snapshot = conversation?.chat.getSnapshot()
    if (!conversation || !snapshot) return
    const prompt = selectionMessage(t, { title, original, proposal, instruction, ask: question })
    const request = { prompt, ask: question, after: snapshot.navigation.items().at(-1)?.turn ?? -1 }
    update({ ...current, pending: request, instruction: question ? current.instruction : instruction })
    write('')
    sending.current = true
    try {
      await conversation.send(prompt)
    } catch {
      finish(request, '')
      write(instruction)
    } finally {
      sending.current = false
    }
  }

  function resolve(choices: Record<number, boolean>) {
    if (!current || busy || readOnly || !apply) return
    let result = source
    for (let i = changes.length - 1; i >= 0; i--) {
      const change = changes[i]
      if (!change || choices[i] === false) continue
      const start = current.start + change.beforeStart
      result = result.slice(0, start) + change.afterText + result.slice(start + change.beforeText.length)
    }
    const saved = result !== source ? apply(result) : undefined
    if (!saved) { close(); return }
    setSaving(true)
    void saved.then(ok => {
      setSaving(false)
      if (ok && place.read().reviews?.[identity] === current) update()
    })
  }
  function choose(index: number, accept: boolean) {
    const next = { ...decisions, [index]: accept }
    if (Object.keys(next).length === changes.length) resolve(next)
    else decide(next)
  }
  useLayoutEffect(() => {
    if (!current || preview) return
    const panel = toolbar.current
    if (!panel) return
    const position = () => {
      const bounds = rect ?? editor.current?.getBoundingClientRect()
      if (!bounds) return
      const top = bounds.bottom + 8 + panel.offsetHeight <= window.innerHeight
        ? bounds.bottom + 8 : bounds.top - panel.offsetHeight - 8
      panel.style.left = String(Math.max(8, Math.min(bounds.left, window.innerWidth - panel.offsetWidth - 8))) + 'px'
      panel.style.top = String(Math.max(8, Math.min(top, window.innerHeight - panel.offsetHeight - 8))) + 'px'
    }
    position()
    window.addEventListener('resize', position)
    return () => { window.removeEventListener('resize', position) }
  }, [rect, current, preview, failed, ask, ready, readOnly])
  useLayoutEffect(() => {
    if (preview) {
      toolbar.current?.scrollIntoView({ block: 'nearest' })
      input.current?.focus({ preventScroll: true })
    }
  }, [preview, proposal])
  useEffect(() => {
    if (!current || preview) return
    function outside(event: PointerEvent) {
      if (!(event.target instanceof Node) || toolbar.current?.contains(event.target) || editor.current?.contains(event.target)) return
      if (!pending && !value) update()
    }
    document.addEventListener('pointerdown', outside)
    return () => { document.removeEventListener('pointerdown', outside) }
  }, [current, pending, preview, value])

  const previousVersion = useHandler(() => { if (current) update({ ...current, index: current.index - 1 }) })
  const nextVersion = useHandler(() => { if (current) update({ ...current, index: current.index + 1 }) })
  const accept = useHandler(() => { resolve(decisions) })
  const regenerate = useHandler(() => { if (current) void send(current.instruction, false) })
  const quick = useHandler((event: React.MouseEvent<HTMLButtonElement>) => { void send(event.currentTarget.value, false) })
  const submit = useHandler(() => { void send(value, ask) })
  const acceptOne = useHandler((event: React.MouseEvent<HTMLButtonElement>) => { choose(Number(event.currentTarget.value), true) })
  const discardOne = useHandler((event: React.MouseEvent<HTMLButtonElement>) => { choose(Number(event.currentTarget.value), false) })
  const tools = current && (
    <div ref={toolbar} className={preview ? styles.inlineTools : styles.selection} aria-label={t('selectionTitle')} role="group">
      {!preview && <div className={styles.selectionText}>{current.visibleText ?? original}</div>}
      {current.answer && <div className={styles.answer}>{current.answer}</div>}
      {preview && <div className={styles.toolbar}>
        {current.versions.length > 1 && <>
          <Button disabled={busy || current.index === 0} aria-label={t('earlierSuggestion')} onClick={previousVersion}>‹</Button>
          <span>{current.index + 1} / {current.versions.length}</span>
          <Button disabled={busy || current.index + 1 === current.versions.length} aria-label={t('laterSuggestion')} onClick={nextVersion}>›</Button>
        </>}
        <Button disabled={busy || readOnly} variant="primary" onClick={accept}>{t(changes.length > 1 ? 'acceptAll' : 'acceptPassage')}</Button>
        <Button disabled={busy} onClick={close}>{t('dropPassage')}</Button>
        <Button disabled={sendDisabled || readOnly} onClick={regenerate}>{t('anotherSuggestion')}</Button>
      </div>}
      {!preview && !ask && <div className={styles.toolbar}>{actions.map(action =>
        <Button key={action} disabled={sendDisabled} value={t(action)} onClick={quick}>{t(action)}</Button>)}</div>}
      <div className={styles.selectionInput}>
        <SegmentedControl aria-label={t('selectionTitle')} value={ask ? 'ask' : 'edit'} onChange={setMode}
          options={[{ value: 'edit', label: t('rewriteSelection'), disabled: readOnly || !ready }, { value: 'ask', label: t('discussSelection') }]} />
        <input ref={input} value={value} onChange={event => { write(event.target.value) }}
          placeholder={t(ask ? 'askHint' : 'editHint')} aria-label={t(ask ? 'askHint' : 'editHint')}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && !event.ctrlKey && !event.metaKey) {
              event.preventDefault()
              void send(value, ask)
            }
          }} />
        <Button disabled={sendDisabled || !value.trim()} onClick={submit}>{t('sendSelection')}</Button>
        <Button variant="ghost" aria-label={t('cancel')} onClick={close}>×</Button>
      </div>
      {saving ? <span role="status">{t('selectionSaving')}</span>
        : readOnly && <span role="status">{t(live ? 'selectionLive' : quoteReview ? 'selectionUnmapped' : 'selectionLocked')}</span>}
      {!pending && !ready && <span role="status">{t('selectionLoading')}</span>}
      {pending && <span role="status">{t('waitingSelection')}</span>}
      {pending && conversation && <Waiting conversation={conversation} request={pending} finish={finish} />}
      {failed && <span role="alert">{t('selectionFailed')}</span>}
    </div>
  )
  return <div ref={editor} className={styles.selectionEditor} onSelect={event => {
    if (!toolbar.current?.contains(event.target as Node)) select()
  }} onMouseUp={event => {
    if (event.button === 0 && !toolbar.current?.contains(event.target as Node)) select()
  }} onKeyUp={event => {
    if (event.shiftKey && !toolbar.current?.contains(event.target as Node)) select()
  }} onKeyDown={event => {
    if (event.nativeEvent.isComposing) return
    const modifier = event.ctrlKey || event.metaKey
    if (modifier && event.key.toLowerCase() === 'j') {
      event.preventDefault()
      select()
      requestAnimationFrame(() => input.current?.focus())
    }
    if (!current) return
    if (event.key === 'Escape' || (preview && modifier && event.key === 'Backspace')) {
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    if (preview && modifier && event.key === 'Enter') {
      event.preventDefault()
      resolve(decisions)
    }
  }}>
    <div className={styles.editorContent} hidden={preview}>{children}</div>
    {current && preview && <PassagePreview source={source} free={free} start={current.start} tools={tools}
      changes={changes} replacements={changes.map((change, i) => {
        if (decisions[i] !== undefined) return decisions[i] ? change.afterText : change.beforeText
        return <span key={change.beforeStart}>
          {change.beforeText && <del>{change.beforeText}</del>}
          {change.afterText && <ins>{change.afterText}</ins>}
          {changes.length > 1 && <span className={styles.pair}>
            <Button disabled={busy || readOnly} value={i} onClick={acceptOne}>{t('acceptPassage')}</Button>
            <Button disabled={busy || readOnly} value={i} onClick={discardOne}>{t('dropPassage')}</Button>
          </span>}
        </span>
      })} />}
    {!preview && tools && createPortal(tools, document.body)}
  </div>
}
