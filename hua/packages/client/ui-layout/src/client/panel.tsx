import { useCallback, useEffect, useRef, useState } from 'react'
import type { SubmitEvent } from 'react'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CanvasMeta } from '@hua/canvas/types'
import type { CanvasId, NodeId } from '@hua/ids'
import type { CanvasListValue, CanvasView } from '@hua/canvas-yjs/types'
import type { CanvasLocaleKey } from './locales.ts'
import css from './panel.module.css'

type Translate = PropsLocale<'huaCanvas'>['t']
type Props = PropsRuntime<'main'> & PropsRenderSlots<'hua.canvas.conversation' | 'hua.canvas.surface'> & PropsLocale<'huaCanvas'> & { readonly actions: CanvasPanelInjected }

export interface CanvasFocus {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
}

/** Client actions that coordinate the Canvas service and Session Controller. */
export interface CanvasPanelInjected {
  readonly onNavigate: (listener: (focus: CanvasFocus) => void) => () => void
  readonly onReset: (refresh: () => void) => () => void
  readonly listCanvases: () => Promise<CanvasListValue>
  readonly saveView: (view: CanvasView) => Promise<void>
  readonly createCanvas: (title: string) => Promise<{ readonly id: CanvasId }>
  readonly ensureMainSession: (canvasId: CanvasId) => Promise<{ readonly sessionId: SessionId }>
  readonly retain: (sessionId: SessionId) => SessionReference
  readonly openConversation: () => void
}

/** Home list and canvas-first workspace with an embedded Conversation. */
export function CanvasHome(props: Props) {
  const { actions, t } = props
  const [canvases, setCanvases] = useState<readonly CanvasMeta[]>([])
  const [views, setViews] = useState<readonly CanvasView[]>([])
  const [loading, setLoading] = useState(true)
  const [failure, setFailure] = useState<'createError' | 'error' | null>(null)
  const [activeId, setActiveId] = useState<CanvasId | null>(null)
  const [focus, setFocus] = useState<CanvasFocus>()
  const activeCanvas = canvases.find(canvas => canvas.id === activeId) ?? null

  const generation = useRef(0)
  const reload = useCallback(async (): Promise<void> => {
    const current = ++generation.current
    setLoading(true)
    setFailure(null)
    try {
      const result = await actions.listCanvases()
      if (current !== generation.current) return
      setCanvases(result.items)
      setViews(result.views)
    } catch {
      if (current === generation.current) setFailure('error')
    } finally {
      if (current === generation.current) setLoading(false)
    }
  }, [actions])
  const refresh = useCallback(() => { void reload() }, [reload])
  const goHome = useCallback(() => { setActiveId(null); void reload() }, [reload])
  useEffect(() => {
    refresh()
    return actions.onReset(refresh)
  }, [actions, refresh])

  useEffect(() => actions.onNavigate(target => {
    setFocus(target)
    setActiveId(target.canvasId)
    setFailure(null)
    if (!loading && !canvases.some(item => item.id === target.canvasId)) refresh()
  }), [actions, canvases, loading, refresh])

  const open = (canvas: CanvasMeta): void => {
    setFocus(undefined)
    setActiveId(canvas.id)
    setFailure(null)
  }

  const createCanvas = useCallback(async (): Promise<void> => {
    setLoading(true)
    try {
      const created = await actions.createCanvas(t('title') + ' ' + String(canvases.length + 1))
      await reload()
      setFocus(undefined)
      setActiveId(created.id)
    } catch {
      setLoading(false)
      setFailure('createError')
    }
  }, [actions, canvases.length, reload, t])
  const create = useCallback(() => { void createCanvas() }, [createCanvas])

  if (activeCanvas === null) return <main className={css.home}>
    <header className={css.homeHeader}><h1>{t('home')}</h1><button disabled={loading} onClick={create}>{t('newCanvas')}</button></header>
    {loading ? <p role="status">{t('loading')}</p> : failure ? <Failure t={t} message={failure} retry={failure === 'error' ? refresh : create} /> : null}
    {!loading && !failure && canvases.length === 0 ? <p>{t('empty')}</p> : null}
    <ul className={css.canvasList}>{canvases.map(canvas => <li key={canvas.id}>
      <button className={css.canvasCard} onClick={() => { open(canvas) }}><span>{canvas.title}</span><small>{t('open')}</small></button>
    </li>)}</ul>
  </main>

  return <>
    {failure && <Failure t={t} message={failure} retry={refresh} />}
    <Workspace key={activeCanvas.id} {...props} focus={focus} initial={views.find(view => view.canvasId === activeCanvas.id)} canvas={activeCanvas} home={goHome} />
  </>
}

function Workspace({ actions, t, SessionProvider, renderSlot, canvas, home, initial, focus }: Props & { focus: CanvasFocus | undefined; initial: CanvasView | undefined; canvas: CanvasMeta; home: () => void }) {
  const [activeSession, setActiveSession] = useState<SessionReference | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [mode, setMode] = useState<CanvasView['mode']>(initial?.mode ?? 'docked')
  const [conversationWidth, setConversationWidth] = useState(initial?.width ?? 360)
  const [saveFailed, setSaveFailed] = useState(false)
  const revision = useRef(0)
  const collapsed = mode === 'collapsed' || mode === 'canvas'
  const full = mode === 'conversation'
  const save = useCallback((next: CanvasView['mode'], width = conversationWidth) => {
    setMode(next)
    setSaveFailed(false)
    const current = ++revision.current
    void actions.saveView({ canvasId: canvas.id, width, mode: next }).catch(() => {
      if (current === revision.current) setSaveFailed(true)
    })
  }, [actions, canvas.id, conversationWidth])
  useEffect(() => {
    if (focus) setMode(current => current === 'conversation' ? 'docked' : current)
  }, [focus])
  const retrySave = useCallback(() => { save(mode) }, [save, mode])
  const retainRef = useRef<ReturnType<CanvasPanelInjected['retain']> | null>(null)
  const [failure, setFailure] = useState(false)
  // A reconnect can expose a binding before the first prompt has been accepted.
  const [boundOnOpen] = useState(canvas.sessionId !== undefined)
  const [restoring, setRestoring] = useState(boundOnOpen)
  const [retry, setRetry] = useState(0)
  const drag = useRef<{ x: number; width: number } | null>(null)
  const mounted = useRef(false)
  const isMounted = () => mounted.current
  const form = useRef<HTMLFormElement>(null)
  const retrySession = useCallback(() => {
    if (form.current) {
      form.current.requestSubmit()
      return
    }
    setFailure(false)
    setRetry(value => value + 1)
  }, [])
  const empty = useCallback(() => <div className={css.conversationEmpty}>{t('conversation')}</div>, [t])
  const resize = (width: number) => {
    const next = Math.round(Math.max(280, Math.min(640, width)))
    setConversationWidth(next)
    if (!drag.current) save(mode, next)
  }

  useEffect(() => {
    mounted.current = true
    let disposed = false
    if (boundOnOpen) {
      setRestoring(true)
      void actions.ensureMainSession(canvas.id).then(async ({ sessionId }) => {
        if (disposed) return
        const reference = actions.retain(sessionId)
        retainRef.current = reference
        await reference.ready
        if (retainRef.current === reference) setActiveSession(reference)
      }).catch(() => {
        if (!disposed) setFailure(true)
      }).finally(() => {
        if (!disposed) setRestoring(false)
      })
    }
    return () => {
      disposed = true
      mounted.current = false
      retainRef.current?.release()
      retainRef.current = null
    }
  }, [actions, boundOnOpen, canvas.id, retry])

  const submit = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (draft.trim() === '' || sending) return
    setSending(true)
    setFailure(false)
    try {
      const { sessionId } = await actions.ensureMainSession(canvas.id)
      if (!isMounted()) return
      const reference = actions.retain(sessionId)
      retainRef.current = reference
      const binding = await reference.ready
      if (!isMounted()) return
      const result = await binding.session.prompt([{ type: 'text', text: draft }], 'queue')
      if (!result.ok) throw new Error(result.error.message)
      if (!isMounted()) return
      setActiveSession(reference)
      setDraft('')
    } catch {
      if (!isMounted()) return
      retainRef.current?.release()
      retainRef.current = null
      setFailure(true)
    } finally {
      if (mounted.current) setSending(false)
    }
  }

  return <main className={css.workspace} data-collapsed={collapsed} data-mode={mode} onKeyDown={event => { if (event.key === 'Escape' && (full || mode === 'canvas')) save('docked') }} style={{ '--conversation-width': String(conversationWidth) + 'px' } as React.CSSProperties}>
    <section className={css.canvasArea} inert={full}>
      <header className={css.canvasHeader}>
        <button disabled={sending} onClick={home}>{t('home')}</button>
        <h1>{canvas.title}</h1>
        <button aria-expanded={!collapsed} onClick={() => { save(collapsed ? 'docked' : 'collapsed') }}>{t(collapsed ? 'expand' : 'collapse')}</button>
        <button onClick={() => { save(mode === 'canvas' ? 'docked' : 'canvas') }}>{t(mode === 'canvas' ? 'restore' : 'canvasFull')}</button>
        <button disabled={sending} onClick={actions.openConversation}>{t('conversation')}</button>
      </header>
      <div className={css.canvasPlaceholder} aria-label={canvas.title}>{renderSlot('hua.canvas.surface', { canvasId: canvas.id, ...(focus && { focus }) })}</div>
      {restoring && <p role="status">{t('loading')}</p>}
      {failure && <Failure t={t} message={boundOnOpen ? 'sessionError' : 'sendError'} retry={retrySession} />}
      {activeSession === null && !boundOnOpen ? <form ref={form} className={css.draft} onSubmit={event => { void submit(event) }}>
        <textarea disabled={sending} aria-label={t('message')} value={draft} onChange={event => { setDraft(event.currentTarget.value) }} placeholder={t('message')} />
        <button disabled={sending || draft.trim() === ''}>{sending ? t('loading') : t('send')}</button>
      </form> : null}
    </section>
    {!collapsed ? <>
      <button className={css.resize} aria-label={t('resize')} onPointerDown={event => {
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, width: conversationWidth }
      }} onLostPointerCapture={() => { drag.current = null; save(mode) }} onPointerMove={event => {
        if (drag.current) resize(drag.current.width + drag.current.x - event.clientX)
      }} onKeyDown={event => {
        if (event.key === 'ArrowLeft') resize(conversationWidth + 20)
        if (event.key === 'ArrowRight') resize(conversationWidth - 20)
      }} />
      <aside className={css.conversation}>
        <header className={css.tools}>
          {!full && <button onClick={() => { save(mode === 'floating' ? 'docked' : 'floating') }}>{t(mode === 'floating' ? 'dock' : 'float')}</button>}
          <button aria-pressed={full} onClick={() => { save(full ? 'docked' : 'conversation') }}>{t(full ? 'restore' : 'fullscreen')}</button>
        </header>
        <SessionProvider session={activeSession ?? undefined} empty={empty}>
          {renderSlot('hua.canvas.conversation', {})}
        </SessionProvider>
      </aside>
    </> : null}
    {saveFailed && <Failure t={t} message="saveError" retry={retrySave} />}
  </main>
}

function Failure({ t, retry, message }: { readonly message: CanvasLocaleKey; readonly t: Translate; readonly retry: () => void }) {
  return <p role="alert">{t(message)} <button onClick={retry}>{t('retry')}</button></p>
}
