/** 普通、画布和写作会话共用的知识库开关。 */
import { useEffect, useRef, useState } from 'react'
import { Switch, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Button, CloseButton, KnowledgeCover, PopoverPortal } from '@hua/ui-kit/client'
import type { CollectionId, KnowledgeLibrary, KnowledgeOwner } from '@hua/knowledge/types'
import { SourceCount } from './LibraryHome.tsx'
import type { KnowledgeActions } from './types.ts'
import { useHandler } from './useHandler.ts'
import css from './conversation.module.css'

export interface Choices {
  readonly books: readonly KnowledgeLibrary[]
  readonly parent?: KnowledgeOwner
  readonly title?: string
  readonly defaults: ReadonlySet<CollectionId>
  readonly overrides: ReadonlyMap<CollectionId, boolean>
}

export interface PickerFace {
  readonly list: KnowledgeActions['list']
  readonly load: (session: SessionId) => Promise<Choices>
  readonly change: (owner: KnowledgeOwner, library: CollectionId, enabled: boolean | null) => Promise<void>
  readonly subscribe: (listener: () => void) => () => void
  readonly create: () => void
}

export function enabled(choices: Choices, library: CollectionId) {
  return choices.overrides.get(library) ?? choices.defaults.has(library)
}

type Props = PropsRuntime<'conversation.input.left'> & PropsLocale<'huaKnowledge'> & InjectFace<PickerFace>

/** @param props - 当前会话及其知识库操作。 */
export function Picker(props: Props) {
  return <SessionPicker key={props.sessionId} {...props}/>
}

function SessionPicker({ sessionId: id, useSession, t, load, list, change, subscribe, create }: Props) {
  const running = useSession(snapshot => snapshot.running)
  const [state, setState] = useState<Choices>()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [onlyChat, setOnlyChat] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const generation = useRef(0)
  const refresh = useHandler(() => {
    const key = ++generation.current
    void load(id).then(value => {
      if (key !== generation.current) return
      setState(value)
      setFailed(false)
    }, () => { if (key === generation.current) setFailed(true) })
  })
  useEffect(() => {
    refresh()
    const stop = subscribe(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      generation.current++
      stop()
      window.removeEventListener('focus', refresh)
    }
  }, [refresh, subscribe, running])
  const close = useHandler(() => { setOpen(false) })
  const writing = state?.parent?.kind === 'work'
  const editWork = writing && !onlyChat
  const selected = state?.books.filter(book => enabled(state, book.id)) ?? []
  const toggle = useHandler(async (library: CollectionId, checked: boolean) => {
    if (!state || busy) return
    setBusy(true)
    try {
      if (editWork) {
        await change(state.parent, library, checked)
      } else {
        await change({ kind: 'conversation', id }, library, checked === state.defaults.has(library) ? null : checked)
      }
      refresh()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  })
  const forWork = useHandler(() => { setOnlyChat(false) })
  const forChat = useHandler(() => { setOnlyChat(true) })
  const newBook = useHandler(() => { close(); create() })
  return <>
    <button type="button" ref={anchor} data-testid="knowledge-picker" aria-haspopup="dialog" aria-expanded={open}
      aria-label={selected.length ? t('panel') + ' ' + String(selected.length) : t('panel')}
      className={css.trigger} title={t('panel')} onClick={() => { if (!open) refresh(); setOpen(!open) }}>
      {selected.length ? <span className={css.stack}>{selected.slice(0, 3).map(book =>
        <KnowledgeCover key={book.id} cover={book.cover} width={16}/>)}</span> : <IconFolderOpenOutlineRegular size={16}/>}
      <span className={css.label}>{t('panel')}</span>{selected.length || null}
    </button>
    <PopoverPortal open={open} anchorRef={anchor} ariaLabel={t('pickBooks')} onClose={close}>
      <div className={css.picker}>
        <header><strong>{t('pickBooks')}</strong><CloseButton label={t('kitClose')} onClick={close}/></header>
        {writing && <div className={css.tabs}>
          <Button variant={editWork ? 'outline' : 'ghost'} aria-pressed={editWork} onClick={forWork}>{t('forWork')}</Button>
          <Button variant={!editWork ? 'outline' : 'ghost'} aria-pressed={!editWork} onClick={forChat}>{t('onlyChat')}</Button>
        </div>}
        {failed && <div role="alert">{t('loadFailed')} <Button onClick={refresh}>{t('retry')}</Button></div>}
        {!state && !failed && <p role="status">{t('loading')}</p>}
        {state?.books.length === 0 && <p>{t('noBooks')}</p>}
        {state?.books.map(book => {
          const inherited = state.defaults.has(book.id)
          const used = enabled(state, book.id)
          const parent = writing ? t('forWork') : t('fromWorkspace', {
            name: state.title && state.title !== 'default-workspace' ? state.title : t('defaultWorkspace'),
          })
          return <div className={css.choice} key={book.id}>
            <KnowledgeCover cover={book.cover} width={32}/>
            <div>{book.name}
              {!used && <SourceCount list={list} library={book} t={t}/>}
              {(used || inherited) && <small>{inherited ? parent : t('onlyChat')}{!used && t('excluded')}</small>}
            </div>
            <BookSwitch book={book} checked={editWork ? inherited : used} disabled={busy} toggle={toggle}/>
          </div>
        })}
        <Button variant="ghost" onClick={newBook}>＋ {t('newLibrary')}</Button>
      </div>
    </PopoverPortal>
  </>
}

function BookSwitch({ book, checked, disabled, toggle }: {
  book: KnowledgeLibrary
  checked: boolean
  disabled: boolean
  toggle: (id: CollectionId, checked: boolean) => Promise<void>
}) {
  const change = useHandler((value: boolean) => { void toggle(book.id, value) })
  return <Switch label={book.name} checked={checked} disabled={disabled} onChange={change}/>
}
