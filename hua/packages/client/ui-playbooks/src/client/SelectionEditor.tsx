/** 原位选段建议。助手只返回文字，写入仍复用作者的稿件编辑与版本操作。 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Button, TopicButton } from '@hua/ui-kit/client'
import { passageChanges } from '@hua/playbooks/types'
import { PassageDock } from './conversationDock.tsx'
import { selectionMessage, selectionRule, suggestedText, type SelectionIntent } from './selectionMessage.tsx'
import { formatMessage, type TranslateFn } from './locales.ts'
import type { PlaceStore } from './place.ts'
import { selectedPassage, selectionReply, selectionTurn, type Passage, type SelectionConversation } from './selection.ts'
import { PassagePreview } from './PassagePreview.tsx'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

interface Request {
  prompt: string
  after: number
  steeringOffset?: number
  intent: SelectionIntent
}

/** 版本只绑定当前稿件、原文及选区，不会应用到同名作品或后来的稿件。 */
export interface Review extends Passage {
  key: string
  source: string
  /** 可见文字与原文不同时，仅用于恢复引用预览。 */
  visibleText?: string
  instruction: string
  /** 仅针对当前版本已处理的差异。 */
  decisions?: Record<number, boolean> | undefined
  versions: string[]
  resultKeys?: string[]
  index: number
  pending?: Request | undefined
  unchanged?: boolean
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
    () => selectionReply(chat.getSnapshot(), request.prompt, request.after, request.steeringOffset),
  )
  useEffect(() => {
    if (reply !== undefined) finish(request, reply)
  }, [finish, reply, request])
  return null
}

const actions = ['polish', 'expandPassage', 'shorten', 'rephrase'] as const

/** @param props - 当前稿件及对应作品会话。
 * @returns 编辑器、聊天框引用条与逐处处理的原位建议。
 */
export function SelectionEditor({ children, identity, title, source, free, disabled, place, conversation, apply, live = false, t }: Props) {
  const editor = useRef<HTMLDivElement>(null)
  const toolbar = useRef<HTMLDivElement>(null)
  const dock = useContext(PassageDock)
  const target = dock?.target
  const setHint = dock?.setHint
  const [reviews, setReviews] = useState(() => place.read().reviews)
  const state = reviews?.[identity]
  // 流式正文仍会增长。提问只保留选中的文字，不把整份实时稿写入本机记录。
  const [transientReview, setQuoteReview] = useState<Review>()
  const quoteReview = transientReview?.key === identity ? transientReview : undefined
  const current = quoteReview ?? (state?.key === identity && state.source === source ? state : undefined)
  const [saving, setSaving] = useState(false)
  const readOnly = live || !!quoteReview || disabled
  const [failed, fail] = useState(false)
  const decisions = current?.decisions ?? {}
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
  const submission = useSyncExternalStore(
    listener => conversation?.submission.subscribe(listener) ?? (() => {}),
    () => conversation?.submission.getSnapshot(),
  )
  const sendDisabled = busy || !ready || submission !== 'ready'

  function update(review?: Review, transient = !!quoteReview, accepted?: Review) {
    setQuoteReview(transient ? review : undefined)
    fail(false)
    if (transient && !state) return
    const { [identity]: _, ...others } = place.read().reviews ?? {}
    const next = review && !transient ? { ...others, [identity]: review } : others
    setReviews(next)
    const ended = !review || review.versions.length === 0 ? state : undefined
    if (ended?.resultKeys) {
      const selectionResults = { ...place.read().selectionResults }
      ended.resultKeys.forEach((key, index) => {
        if (key) selectionResults[key] = accepted?.index === index ? 'applied' : 'discarded'
      })
      place.write({ reviews: next, selectionResults })
    } else place.write({ reviews: next })
  }
  const close = useHandler(() => {
    update()
    const range = window.getSelection()
    if (range?.anchorNode && editor.current?.contains(range.anchorNode)) range.collapseToEnd()
  })
  const focusChat = useHandler(() => {
    target?.element.closest('[data-composer-seat]')?.querySelector<HTMLElement>('[data-composer-input]')?.focus()
  })
  const remove = useHandler(() => {
    focusChat()
    close()
  })
  const select = useHandler((clearCollapsed = false) => {
    if (!editor.current || pending || preview) return
    const range = selectedPassage(editor.current, source, free)
    const quote = range && 'quote' in range ? range.quote : undefined
    const selected = quote ?? source
    const passage = range && selected.slice(range.start, range.end)
    if (!range || !passage?.trim()) {
      // 聚焦聊天框或切窗也会折叠浏览器选区。只有稿件里的光标操作才能取消引用。
      if (current && clearCollapsed) update()
      return
    }
    const transient = quote !== undefined
    if (range.start === current?.start && range.end === current.end && current.source === selected && !!quoteReview === transient) return
    update({
      key: identity, source: selected, start: range.start, end: range.end, instruction: '', versions: [], index: 0,
      ...('visibleText' in range && range.visibleText !== passage && { visibleText: range.visibleText }),
    }, transient)
  })

  const finish = useHandler((request: Request, reply: string) => {
    const review = quoteReview ?? place.read().reviews?.[identity]
    if (!review || request !== review.pending || (!quoteReview && review.source !== source) || review.key !== identity) return
    const next = { ...review, pending: undefined }
    const replacement = request.intent === 'auto' ? suggestedText(reply) : request.intent === 'rewrite' ? reply : undefined
    if (!reply || replacement === '') {
      update(next)
      fail(true)
    } else if (replacement === undefined || replacement === original || replacement === proposal) {
      update({ ...next, unchanged: replacement !== undefined })
    } else {
      const instruction = selectionRule.match(request.prompt, 0)?.data.instruction ?? review.instruction
      const turn = selectionTurn(conversation?.chat.getSnapshot(), request.prompt, request.after, request.steeringOffset)
      const key = turn !== undefined && conversation?.sessionId ? conversation.sessionId + ':' + String(turn) : ''
      const resultKeys = [...(review.resultKeys ?? review.versions.map(() => '')), key]
      update({ ...next, instruction, decisions: undefined, resultKeys, versions: [...review.versions, replacement], index: review.versions.length, unchanged: false })
    }
  })
  type Register = SelectionConversation['registerMessageReference']
  const registration = useRef<ReturnType<Register> | undefined>(undefined)
  const register = conversation?.registerMessageReference
  const prepare: Parameters<Register>[0] = useHandler(({ text, fixed, mode }) => {
    if (!current || busy || (fixed && readOnly)) return
    if (!quoteReview && place.read().reviews?.[identity] !== current) return
    const snapshot = conversation?.chat.getSnapshot()
    if (!snapshot) return
    let intent: SelectionIntent = readOnly ? 'ask' : 'auto'
    if (fixed) intent = 'rewrite'
    const prompt = selectionMessage(t, { title, original, proposal, instruction: text, intent })
    const after = snapshot.navigation.items().at(-1)?.turn ?? -1
    const request = {
      prompt, intent, after,
      ...mode === 'steer' && after >= 0 && { steeringOffset: snapshot.nodes.turnDataSource(after, 'steering').getSnapshot().length },
    }
    return {
      text: prompt,
      onSubmit: () => {
        update({ ...current, pending: request, unchanged: false })
        return () => { finish(request, '') }
      },
    }
  })
  useLayoutEffect(() => {
    if (!current || !register) return
    const handle = register(prepare)
    registration.current = handle
    return () => {
      registration.current = undefined
      handle.dispose()
    }
  }, [current, register, prepare])

  function resolve(choices: Record<number, boolean>) {
    if (!current || busy || readOnly || !apply) return
    let result = source
    for (let i = changes.length - 1; i >= 0; i--) {
      const change = changes[i]
      if (!change || choices[i] === false) continue
      const start = current.start + change.beforeStart
      result = result.slice(0, start) + change.afterText + result.slice(start + change.beforeText.length)
    }
    if (result === source) { close(); return }
    const saved = apply(result)
    if (!saved) { update(undefined, false, current); return }
    setSaving(true)
    void saved.then(ok => {
      setSaving(false)
      if (ok && place.read().reviews?.[identity] === current) update(undefined, false, current)
    })
  }
  function choose(index: number, accept: boolean) {
    if (!current || busy || readOnly) return
    const next = { ...decisions, [index]: accept }
    if (Object.keys(next).length === changes.length) resolve(next)
    else update({ ...current, decisions: next })
  }
  const hint = current && t(readOnly ? 'askHint' : 'selectionPlaceholder')
  useLayoutEffect(() => {
    if (!hint) return
    setHint?.(hint)
    return () => { setHint?.(undefined) }
  }, [hint, setHint])
  useLayoutEffect(() => {
    if (preview) toolbar.current?.scrollIntoView({ block: 'nearest' })
  }, [preview, proposal])
  const shortcut = useHandler((event: KeyboardEvent) => {
    // 兼容只报告 229 的输入法，避免确认候选时接受修改。
    // oxlint-disable-next-line typescript/no-deprecated
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || saving) return
    if (event.target instanceof Element && event.target.closest('[data-composer-seat]')) {
      if (target?.element.closest('[data-composer-seat]')?.querySelector('[data-composer-overlay] [role=listbox]')) return
      if (event.key !== 'Escape') return
    }
    const modifier = event.ctrlKey !== event.metaKey && !event.altKey && !event.shiftKey && !event.getModifierState('AltGraph')
    if (event.key === 'Escape' || (preview && modifier && event.key === 'Backspace')) {
      event.preventDefault()
      event.stopPropagation()
      close()
    } else if (preview && modifier && event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      resolve(decisions)
    }
  })
  useLayoutEffect(() => {
    if (!current) return
    const root = editor.current?.closest('[data-writing-workspace]') ?? editor.current
    if (!(root instanceof HTMLElement)) return
    root.addEventListener('keydown', shortcut, true)
    return () => { root.removeEventListener('keydown', shortcut, true) }
  }, [current, shortcut])

  const previousVersion = useHandler(() => { if (current) update({ ...current, decisions: undefined, index: current.index - 1 }) })
  const nextVersion = useHandler(() => { if (current) update({ ...current, decisions: undefined, index: current.index + 1 }) })
  const accept = useHandler(() => { resolve(decisions) })
  const regenerate = useHandler(() => { if (current) registration.current?.submit(current.instruction) })
  const quick = useHandler((event: React.MouseEvent<HTMLButtonElement>) => { registration.current?.submit(event.currentTarget.value) })
  const acceptOne = useHandler((event: React.MouseEvent<HTMLButtonElement>) => { choose(Number(event.currentTarget.value), true) })
  const discardOne = useHandler((event: React.MouseEvent<HTMLButtonElement>) => { choose(Number(event.currentTarget.value), false) })
  const tools = current && preview && (
    <div ref={toolbar} className={styles.inlineTools}>
      <div className={styles.toolbar}>
        {current.versions.length > 1 && <>
          <Button disabled={busy || current.index === 0} aria-label={t('earlierSuggestion')} onClick={previousVersion}>‹</Button>
          <span>{current.index + 1} / {current.versions.length}</span>
          <Button disabled={busy || current.index + 1 === current.versions.length} aria-label={t('laterSuggestion')} onClick={nextVersion}>›</Button>
        </>}
        <Button disabled={busy || readOnly} variant="primary" onClick={accept}>{t(changes.length > 1 ? 'acceptAll' : 'acceptPassage')}</Button>
        <Button disabled={busy} onClick={close}>{t('dropPassage')}</Button>
        <Button disabled={sendDisabled || readOnly} onClick={regenerate}>{t('anotherSuggestion')}</Button>
      </div>
    </div>
  )
  const host = target?.element ?? dock?.fallback
  const text = current?.visibleText ?? original
  const bar = current && (
    <div className={styles.selection} aria-label={t('selectionTitle')} role="group">
      <TopicButton label={text} count={formatMessage(t('previewChars'), { count: Array.from(text).length })}
        removeLabel={t('selectionRemove')} dismiss={remove} />
      {!readOnly && <div className={styles.toolbar}>{actions.map(action =>
        <Button key={action} disabled={sendDisabled} value={t(action)} onClick={quick}>{t(action)}</Button>)}</div>}
      {current.unchanged && <span role="status">{t('noPassageChanges')}</span>}
      {saving ? <span role="status">{t('selectionSaving')}</span>
        : readOnly && <span role="status">{t(live ? 'selectionLive' : quoteReview ? 'selectionUnmapped' : 'selectionLocked')}</span>}
      {!pending && !ready && <span role="status">{t('selectionLoading')}</span>}
      {pending && <span role="status">{t('waitingSelection')}</span>}
      {pending && conversation && <Waiting conversation={conversation} request={pending} finish={finish} />}
      {failed && <span role="alert">{t('selectionFailed')}</span>}
    </div>
  )
  return <div ref={editor} className={styles.selectionEditor} onSelect={event => {
    if (event.currentTarget.contains(document.activeElement)) select()
  }} onMouseUp={event => {
    if (event.button === 0 && event.currentTarget.contains(event.target as Node)) select(true)
  }} onKeyUp={event => {
    if (!event.currentTarget.contains(event.target as Node)) return
    if (event.shiftKey || event.key.startsWith('Arrow') || event.key === 'Home' || event.key === 'End') select(true)
  }} onKeyDown={event => {
    if (event.nativeEvent.isComposing || !event.currentTarget.contains(event.target as Node)) return
    const modifier = event.ctrlKey || event.metaKey
    if (modifier && event.key.toLowerCase() === 'j') {
      event.preventDefault()
      select()
      requestAnimationFrame(focusChat)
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
    {bar && (host ? createPortal(bar, host) : !dock && bar)}
  </div>
}
