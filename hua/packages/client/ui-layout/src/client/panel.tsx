import { createContext, useContext, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { ModelBilling } from '@hua/ui-settings-models/client'
import type { KeyboardEvent, ReactNode, SubmitEvent } from 'react'
import type { PropsLocale, PropsRenderSlots, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ReferenceInsert } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CanvasMeta } from '@hua/canvas/types'
import type { CanvasId, NodeId } from '@hua/ids'
import type { CanvasListValue, CanvasView } from '@hua/canvas-yjs/types'
import type { CanvasLocaleKey } from './locales.ts'
import { Divider, useCanvasSplit, useComposerHeight } from './split.tsx'
import css from './panel.module.css'

/** The selected node owns the recognition of explicit mentions, including earlier titles. */
export interface CanvasTopic {
  readonly nodeId: NodeId
  readonly reference: ReferenceInsert
  readonly mentionedIn: (draft: string) => boolean
}

interface Topic extends CanvasTopic {
  readonly dismiss: () => void
}

const TopicContext = createContext<Topic | undefined>(undefined)

function TopicButton({ topic, t, disabled }: { topic: Topic; disabled: boolean } & PropsLocale<'huaCanvas'>) {
  const label = t('topic') + topic.reference.label
  return <div className={css.topic}>
    <button type="button" disabled={disabled} onClick={topic.dismiss} aria-label={t('removeTopic')} title={label}>
      <span>{label}</span><span aria-hidden="true">×</span>
    </button>
  </div>
}

/** Attach the canvas subject only to an ordinary send, preserving the editor's draft and explicit references.
 * @param props - Input state and commands for the mounted conversation.
 * @returns A removable subject above the message field.
 */
export function CanvasTopicDock({ input, inputActions, t }: PropsRuntime<'conversation.input.dock'> & PropsLocale<'huaCanvas'>) {
  const topic = useContext(TopicContext)
  const host = useRef<HTMLDivElement>(null)
  const token = topic?.reference.clipboardText
  const implicit = topic && input.phase === 'plain' && !topic.mentionedIn(input.draft)
  useLayoutEffect(() => {
    const seat = host.current?.closest<HTMLElement>('[data-composer-seat]')
    if (!seat || !implicit || !token || (!input.draft.trim() && !input.attachmentIds.length)) return
    const attach = (event: Event) => {
      if (!inputActions.insertText(token + ' ', { start: 0, end: 0, draftRev: input.draftRev })) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const key = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Enter' || event.isComposing || event.shiftKey || event.altKey || event.defaultPrevented) return
      if (!(event.target instanceof HTMLElement) || !event.target.matches('[data-composer-input]')) return
      if (seat.querySelector('[data-composer-overlay] [role=listbox]')) return
      attach(event)
    }
    const click = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-composer-card] button[aria-busy=false]:enabled')) attach(event)
    }
    seat.addEventListener('keydown', key, true)
    seat.addEventListener('click', click, true)
    return () => {
      seat.removeEventListener('keydown', key, true)
      seat.removeEventListener('click', click, true)
    }
  }, [implicit, token, input, inputActions])
  if (!topic || !implicit) return null
  return <div ref={host} className={css.topicSeat}><TopicButton topic={topic} t={t} disabled={false} /></div>
}

const draftCommands = ['screenplay', 'style', 'assetsExtract', 'storyboard', 'shotsCompile', 'review', 'watch'] as const

type Translate = PropsLocale<'huaCanvas'>['t']
type SharedProps = PropsRenderFactories & PropsLocale<'huaCanvas'> & { readonly actions: CanvasPanelInjected; readonly billing?: ModelBilling | undefined }
type Props = SharedProps & PropsRenderSlots<'hua.canvas.inspector' | 'hua.canvas.conversation'>

export interface CanvasFocus {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly pinned?: boolean | undefined
}

/** Target conversation message or tool call requested from a canvas node badge. */
export interface ConversationLocateTarget {
  readonly canvasId: CanvasId
  readonly nodeId: string
  readonly author: 'agent' | 'plan'
  readonly sessionId?: string
  readonly callId?: string
  readonly planRunId?: string
}

/** Result of attempting to locate a source message in the conversation pane. */
export type ConversationLocateResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'no-handler' | 'not-found' | 'session-failed' }

/** One canvas node target requested for insertion into the main conversation composer. */
export interface CanvasNodeReferenceItem {
  readonly nodeId: NodeId
  readonly title: string
  readonly nodeType?: string
  readonly reference?: ReferenceInsert
}

/** Request to insert one or more canvas node references into the main conversation composer. */
export interface CanvasNodeReferenceRequest {
  /** Result cards belong to the displayed Session even when its canvas is closed. */
  readonly sessionId?: SessionId
  readonly canvasId: CanvasId
  readonly nodes: readonly CanvasNodeReferenceItem[]
}

/** Result of inserting canvas node references into the main conversation composer. */
export type CanvasNodeReferenceResult =
  | { readonly ok: true; readonly count: number; readonly expanded: boolean }
  | { readonly ok: false; readonly reason: 'no-handler' | 'empty' | 'canvas-mismatch' | 'session-failed' | 'insert-unavailable' }

/** Client actions that coordinate the Canvas service and Session Controller. */
export interface CanvasPanelInjected {
  readonly onNavigate: (listener: (focus: CanvasFocus) => void) => () => void
  readonly onLocateConversation?: (listener: (target: ConversationLocateTarget) => Promise<ConversationLocateResult>) => () => void
  readonly onReferenceNodes?: (listener: (request: CanvasNodeReferenceRequest) => Promise<CanvasNodeReferenceResult>) => () => void
  readonly insertReferences?: (sessionId: SessionId, references: readonly ReferenceInsert[]) => boolean
  readonly onReset: (refresh: () => void) => () => void
  readonly listCanvases: () => Promise<CanvasListValue>
  readonly saveView: (view: CanvasView) => Promise<void>
  readonly createCanvas: (title: string) => Promise<{ readonly id: CanvasId }>
  readonly ensureMainSession: (canvasId: CanvasId) => Promise<{ readonly sessionId: SessionId }>
  readonly openSessionCanvas?: (sessionId: SessionId) => Promise<CanvasId>
  readonly retain: (sessionId: SessionId) => SessionReference
  /** Collapse the app navigation sidebar to its rail while the editor is open; returns the release function. */
  readonly collapseNavigation?: () => () => void
}

function toFallbackNodeReference(item: CanvasNodeReferenceItem): ReferenceInsert {
  if (item.reference) return item.reference
  const cleaned = item.title
    .replace(/\s+/gu, ' ')
    .replaceAll('[', '(')
    .replaceAll(']', ')')
    .trim()
  const label = cleaned.length > 0 ? cleaned : item.nodeId
  const mention = `@[${label}](node:${item.nodeId})`
  return {
    source: 'canvasNode',
    ref: mention,
    label,
    clipboardText: mention,
  }
}

function escapeCssAttr(value: string): string {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&')
}

const MAX_HISTORY_LOAD_PAGES = 50
const REVEAL_TIMEOUT_MS = 600
const REVEAL_STEP_WAIT_MS = 120

function isHiddenDetailsAncestor(details: HTMLDetailsElement, target: HTMLElement): boolean {
  if (details.open) return false
  const summary = details.querySelector(':scope > summary')
  return !(summary instanceof HTMLElement && summary.contains(target))
}

function collectAncestorsToRoot(root: HTMLElement, target: HTMLElement): HTMLElement[] {
  const chain: HTMLElement[] = []
  let current: HTMLElement | null = target
  while (current) {
    chain.push(current)
    if (current === root) break
    current = current.parentElement
  }
  chain.reverse()
  return chain
}

function isElementVisible(root: HTMLElement, element: HTMLElement): boolean {
  if (!element.isConnected || !root.contains(element)) return false
  const chain = collectAncestorsToRoot(root, element)
  for (const node of chain) {
    if (node.hasAttribute('hidden')) return false
    if (node instanceof HTMLDetailsElement && isHiddenDetailsAncestor(node, element)) return false
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(node)
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
        return false
      }
    }
  }
  if (typeof element.checkVisibility === 'function') {
    return element.checkVisibility({ checkVisibilityCSS: true })
  }
  return true
}

function waitForRevealChange(target: HTMLElement, root: HTMLElement, timeoutMs: number): Promise<void> {
  return new Promise(resolve => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      observer?.disconnect()
      clearTimeout(timer)
      resolve()
    }
    const observer = typeof MutationObserver === 'function'
      ? new MutationObserver(() => {
        if (!target.hasAttribute('hidden')) finish()
      })
      : null
    observer?.observe(root, { attributes: true, attributeFilter: ['hidden', 'open', 'style', 'class'], subtree: true, childList: true })
    const timer = setTimeout(finish, timeoutMs)
  })
}

async function revealConversationMessage(
  getRoot: () => HTMLElement | null,
  target: ConversationLocateTarget,
  initial: HTMLElement,
  isMounted: () => boolean,
  timeoutMs = REVEAL_TIMEOUT_MS,
): Promise<HTMLElement | null> {
  const deadline = Date.now() + timeoutMs
  let element: HTMLElement = initial

  while (isMounted()) {
    const root = getRoot()
    if (!root) return null
    if (!element.isConnected || !root.contains(element)) {
      const refreshed = findConversationMessage(root, target)
      if (!refreshed) return null
      element = refreshed
    }
    if (isElementVisible(root, element)) return element

    const remaining = deadline - Date.now()
    if (remaining <= 0) return null

    const chain = collectAncestorsToRoot(root, element)
    let revealedNode: HTMLElement | null = null
    let openedDetails = false

    for (const node of chain) {
      if (node instanceof HTMLDetailsElement && isHiddenDetailsAncestor(node, element)) {
        node.open = true
        openedDetails = true
      }
      if (node.getAttribute('hidden') === 'until-found') {
        node.dispatchEvent(new Event('beforematch', { bubbles: false, cancelable: false }))
        revealedNode = node
        // Reveal one hidden="until-found" layer at a time from outer to inner so outer turn
        // expansion commits before inner step-group disclosure state is toggled.
        break
      }
    }

    if (revealedNode) {
      await waitForRevealChange(revealedNode, root, Math.min(REVEAL_STEP_WAIT_MS, remaining))
      continue
    }
    if (openedDetails) {
      await new Promise(resolve => setTimeout(resolve, Math.min(20, remaining)))
      continue
    }
    return isElementVisible(root, element) ? element : null
  }
  return null
}

function findConversationMessage(root: ParentNode, target: ConversationLocateTarget): HTMLElement | null {
  const selectors: string[] = []
  if (target.callId) {
    const escaped = escapeCssAttr(target.callId)
    selectors.push(
      `[data-call-id="${escaped}"]`,
      `[data-chat-call-id="${escaped}"]`,
      `[data-chat-anchor-key="call:${escaped}"]`,
      `[title="${escaped}"]`,
    )
  }
  if (target.planRunId) {
    const escaped = escapeCssAttr(target.planRunId)
    selectors.push(
      `[data-plan-card="${escaped}"]`,
      `[data-plan-run-id="${escaped}"]`,
      `[data-run-id="${escaped}"]`,
      `[title="${escaped}"]`,
    )
  }
  if (!selectors.length) return null
  const found = root.querySelector(selectors.join(', '))
  return found instanceof HTMLElement ? found : null
}

function waitForConversationMessage(
  getRoot: () => HTMLElement | null,
  target: ConversationLocateTarget,
  timeoutMs = 400,
): Promise<HTMLElement | null> {
  const root = getRoot()
  const immediate = root ? findConversationMessage(root, target) : null
  if (immediate) return Promise.resolve(immediate)
  if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return Promise.resolve(null)
  return new Promise(resolve => {
    let settled = false
    const finish = (element: HTMLElement | null) => {
      if (settled) return
      settled = true
      observer.disconnect()
      clearTimeout(timer)
      resolve(element)
    }
    const check = () => {
      const currentRoot = getRoot()
      if (!currentRoot) return
      const match = findConversationMessage(currentRoot, target)
      if (match) finish(match)
    }
    const observer = new MutationObserver(check)
    observer.observe(root ?? document.body, { childList: true, subtree: true, attributes: true })
    const timer = setTimeout(() => {
      const currentRoot = getRoot()
      finish(currentRoot ? findConversationMessage(currentRoot, target) : null)
    }, timeoutMs)
    queueMicrotask(check)
  })
}

/** Canvas list and its local conversation. */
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

interface Standalone {
  readonly sessionId: SessionId | undefined
  readonly content: ReactNode
  readonly hero: boolean
}

interface RetainedCanvas {
  readonly id: CanvasId
  readonly reopen: () => void
}

/** Leave embedded conversations alone. The main scroll body keeps the original Conversation factory context. */
export function SessionCanvas({ usePanelInfo, useSessions, children, hero, ...props }: PropsRuntime<'conversation.hero.frame'> & SharedProps & { children: ReactNode }) {
  const main = usePanelInfo(info => info.activePanelId === null)
  const sessionId = useSessions(state => Object.values(state.byId).find(item => (item.retainedBy.mainView ?? 0) > 0)?.id)
  if (!main) return children
  return <SessionWorkspace {...props} standalone={{ sessionId, content: children, hero }} />
}

function SessionWorkspace({ standalone, ...props }: SharedProps & { standalone: Standalone }) {
  const { sessionId } = standalone
  const { actions } = props
  const [opened, setOpened] = useState<{ session: SessionId; canvas: CanvasMeta; view: CanvasView | undefined; focus: CanvasFocus | undefined }>()
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const generation = useRef(0)
  const current = opened?.session === sessionId ? opened : undefined
  const open = useCallback(async (target?: CanvasFocus, retained?: RetainedCanvas) => {
    if (!sessionId || !actions.openSessionCanvas) return
    const request = ++generation.current
    setFailed(false)
    setLoading(true)
    try {
      const id = target?.canvasId ?? await actions.openSessionCanvas(sessionId)
      if (request !== generation.current) return
      if (retained?.id === id) {
        retained.reopen()
        return
      }
      const { items, views } = await actions.listCanvases()
      if (request !== generation.current) return
      const canvas = items.find(item => item.id === id)
      if (!canvas) { setFailed(true); return }
      setOpened({ session: sessionId, canvas, view: views.find(view => view.canvasId === id), focus: target })
    } catch {
      if (request === generation.current) setFailed(true)
    } finally {
      if (request === generation.current) setLoading(false)
    }
  }, [actions, sessionId])

  useEffect(() => {
    setOpened(undefined)
    setFailed(false)
    setLoading(false)
    const release = sessionId && actions.onNavigate(target => { void open(target) })
    return () => { generation.current++; if (release) release() }
  }, [actions, open, sessionId])

  const requestOpen = useCallback((retained?: RetainedCanvas) => { void open(undefined, retained) }, [open])
  return <Workspace {...props} standalone={standalone} canvas={current?.canvas} initial={current?.view} focus={current?.focus}
    open={requestOpen} opening={loading} openFailed={failed} />
}

const noBilling = () => undefined
const noSubscription = () => () => {}

function Workspace(props: (Props | (SharedProps & { standalone: Standalone })) & {
  canvas: CanvasMeta | undefined
  initial: CanvasView | undefined
  focus: CanvasFocus | undefined
  home?: () => void
  open?: (retained?: RetainedCanvas) => void
  opening?: boolean
  openFailed?: boolean
}) {
  const { actions, billing, t, renderFactorySlot, canvas, home, initial, focus, open, opening } = props
  const standalone = 'standalone' in props ? props.standalone : undefined
  const status = useSyncExternalStore(billing?.subscribe ?? noSubscription, billing?.get ?? noBilling)
  const blocked = status && (status.failed || !status.sources.llm || (status.sources.llm === 'cloud' && Boolean(status.cloud.blocked)))
  const [activeSession, setActiveSession] = useState<SessionReference | null>(null)
  const [commandOpen, setCommandOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [subject, setSubject] = useState<CanvasTopic>()
  const [dismissed, setDismissed] = useState<NodeId>()
  const onTopicChange = useCallback((next: CanvasTopic | undefined) => {
    setSubject(next)
    setDismissed(id => id === next?.nodeId ? id : undefined)
  }, [])
  const [sending, setSending] = useState(false)
  const split = useCanvasSplit(actions, canvas?.id, initial)
  const { mode, save, reveal, conversation: conversationRef, showCanvas, retrySave } = split
  const collapsed = mode === 'canvas'
  const closed = mode === 'closed'
  const topic = !closed && subject && subject.nodeId !== dismissed
    ? { ...subject, dismiss: () => { setDismissed(subject.nodeId) } } : undefined
  const prefix = topic && !topic.mentionedIn(draft) ? topic.reference.clipboardText + ' ' : ''
  const session = standalone?.sessionId
  useComposerHeight(split.workspace, collapsed, !!session || !!activeSession)
  useEffect(() => home ? actions.collapseNavigation?.() : undefined, [actions, home])
  useLayoutEffect(() => {
    if (focus) showCanvas()
  }, [focus, showCanvas])
  const retainRef = useRef<ReturnType<CanvasPanelInjected['retain']> | null>(null)
  const [failure, setFailure] = useState(false)
  // A reconnect can expose a binding before the first prompt has been accepted.
  const boundOnOpen = !!standalone || canvas?.sessionId !== undefined
  const [restoring, setRestoring] = useState(boundOnOpen && !standalone)
  const [retry, setRetry] = useState(0)
  const mounted = useRef(false)
  const isMounted = () => mounted.current
  const modeRef = useRef(mode)
  modeRef.current = mode
  const activeSessionRef = useRef(activeSession)
  activeSessionRef.current = activeSession
  const sendingRef = useRef(sending)
  sendingRef.current = sending
  const form = useRef<HTMLFormElement>(null)
  const draftTextareaRef = useRef<HTMLTextAreaElement>(null)
  const [draftFocus, setDraftFocus] = useState(0)
  useEffect(() => {
    const textarea = draftTextareaRef.current
    if (draftFocus === 0 || !textarea || textarea.disabled) return
    textarea.focus()
    const end = textarea.value.length
    textarea.setSelectionRange(end, end)
  }, [draftFocus])
  const retrySession = useCallback(() => {
    if (form.current) {
      form.current.requestSubmit()
      return
    }
    setFailure(false)
    setRetry(value => value + 1)
  }, [])
  const empty = useCallback(() => <div className={css.conversationEmpty}>{t('conversation')}</div>, [t])
  useEffect(() => {
    mounted.current = true
    let disposed = false
    if (session) setActiveSession(null)
    if (boundOnOpen && canvas && !session) {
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
  }, [actions, boundOnOpen, canvas?.id, session, retry])

  useEffect(() => {
    if (!actions.onLocateConversation || !canvas) return
    return actions.onLocateConversation(async target => {
      if (target.canvasId !== canvas.id) return { ok: false, reason: 'not-found' }
      if (modeRef.current === 'canvas') reveal()
      let targetSessionId: SessionId | undefined
      if (session && target.sessionId && target.sessionId !== session) return { ok: false, reason: 'not-found' }
      if (session) {
        targetSessionId = session
      } else if (target.sessionId) {
        targetSessionId = SessionId(target.sessionId)
      } else if (!activeSessionRef.current && canvas.sessionId !== undefined) {
        try {
          const ensured = await actions.ensureMainSession(canvas.id)
          if (!isMounted()) return { ok: false, reason: 'session-failed' }
          targetSessionId = ensured.sessionId
        } catch {
          return { ok: false, reason: 'session-failed' }
        }
      }
      let binding: Awaited<SessionReference['ready']> | undefined
      if (targetSessionId && activeSessionRef.current?.sessionId !== targetSessionId) {
        const reference = actions.retain(targetSessionId)
        try {
          binding = await reference.ready
          if (!isMounted()) {
            reference.release()
            return { ok: false, reason: 'session-failed' }
          }
          const previous = retainRef.current
          retainRef.current = reference
          setActiveSession(reference)
          if (previous && previous !== reference) previous.release()
        } catch {
          reference.release()
          return { ok: false, reason: 'session-failed' }
        }
      } else if (activeSessionRef.current) {
        try {
          binding = await activeSessionRef.current.ready
          if (!isMounted()) return { ok: false, reason: 'session-failed' }
        } catch {
          return { ok: false, reason: 'session-failed' }
        }
      }
      let element = await waitForConversationMessage(() => conversationRef.current, target)
      if (!element && binding) {
        const session = binding.session
        for (let page = 0; !element && page < MAX_HISTORY_LOAD_PAGES && isMounted(); page++) {
          const snapshot = typeof session.getSnapshot === 'function' ? session.getSnapshot() : undefined
          if (!snapshot) break
          if (snapshot.historyLoadStatus === 'pendingConsumption') {
            if (typeof session.consumeOlder !== 'function' || !session.consumeOlder()) break
          } else {
            if (!snapshot.hasMore || snapshot.historyLoadStatus === 'error' || typeof session.loadOlder !== 'function') break
            await session.loadOlder()
            if (!isMounted()) return { ok: false, reason: 'session-failed' }
            if (session.getSnapshot().historyLoadStatus === 'error') break
          }
          element = await waitForConversationMessage(() => conversationRef.current, target, 150)
        }
      }
      if (!element) return { ok: false, reason: 'not-found' }
      const visibleElement = await revealConversationMessage(() => conversationRef.current, target, element, isMounted)
      if (!visibleElement || !isMounted()) return { ok: false, reason: 'not-found' }
      if (typeof visibleElement.scrollIntoView === 'function') {
        visibleElement.scrollIntoView({ behavior: 'smooth', block: 'center' })
      }
      visibleElement.setAttribute('data-conversation-located', 'true')
      setTimeout(() => { visibleElement.removeAttribute('data-conversation-located') }, 2000)
      return { ok: true }
    })
  }, [actions, canvas, session, reveal])

  useEffect(() => {
    if (!actions.onReferenceNodes) return
    return actions.onReferenceNodes(async request => {
      if (request.nodes.length === 0) return { ok: false, reason: 'empty' }
      if (request.sessionId) {
        if (request.sessionId !== (session ?? activeSessionRef.current?.sessionId)) return { ok: false, reason: 'session-failed' }
        const inserted = actions.insertReferences?.(request.sessionId, request.nodes.map(toFallbackNodeReference))
        return inserted ? { ok: true, count: request.nodes.length, expanded: false } : { ok: false, reason: 'insert-unavailable' }
      }
      if (!canvas || request.canvasId !== canvas.id) return { ok: false, reason: 'canvas-mismatch' }
      if (activeSessionRef.current === null && !boundOnOpen && sendingRef.current) {
        return { ok: false, reason: 'insert-unavailable' }
      }
      const inserts = request.nodes.map(toFallbackNodeReference)
      const expanded = modeRef.current === 'canvas'
      if (expanded) reveal()

      if (activeSessionRef.current === null && !boundOnOpen) {
        const text = inserts.map(item => item.clipboardText).join(' ')
        setDraft(previous => (previous.trim().length > 0 ? `${previous.trimEnd()} ${text} ` : `${text} `))
        setDraftFocus(value => value + 1)
        return { ok: true, count: inserts.length, expanded }
      }

      if (actions.insertReferences) {
        let targetSessionId: SessionId
        if (session) {
          targetSessionId = session
        } else if (activeSessionRef.current) {
          try {
            await activeSessionRef.current.ready
            if (!isMounted()) return { ok: false, reason: 'session-failed' }
            targetSessionId = activeSessionRef.current.sessionId
          } catch {
            return { ok: false, reason: 'session-failed' }
          }
        } else {
          let reference: SessionReference | null = null
          try {
            const ensured = await actions.ensureMainSession(canvas.id)
            if (!isMounted()) return { ok: false, reason: 'session-failed' }
            reference = actions.retain(ensured.sessionId)
            await reference.ready
            if (!isMounted()) {
              reference.release()
              return { ok: false, reason: 'session-failed' }
            }
            const previous = retainRef.current
            retainRef.current = reference
            activeSessionRef.current = reference
            setActiveSession(reference)
            if (previous && previous !== reference) previous.release()
            targetSessionId = ensured.sessionId
          } catch {
            reference?.release()
            return { ok: false, reason: 'session-failed' }
          }
        }
        const inserted = actions.insertReferences(targetSessionId, inserts)
        if (!inserted) return { ok: false, reason: 'insert-unavailable' }
        return { ok: true, count: inserts.length, expanded }
      }

      return { ok: false, reason: 'insert-unavailable' }
    })
  }, [actions, boundOnOpen, canvas, session, reveal])

  const submit = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!canvas || blocked || draft.trim() === '' || sendingRef.current) return
    sendingRef.current = true
    setSending(true)
    setFailure(false)
    try {
      const { sessionId } = await actions.ensureMainSession(canvas.id)
      if (!isMounted()) return
      const reference = actions.retain(sessionId)
      retainRef.current = reference
      const binding = await reference.ready
      if (!isMounted()) return
      const latest = billing?.get()
      if ((latest && (latest.failed || !latest.sources.llm)) || latest?.sources.llm !== status?.sources.llm
        || (latest?.sources.llm === 'cloud' && (latest.cloud.blocked || latest.cloud.revision !== status?.cloud.revision))) {
        reference.release()
        retainRef.current = null
        return
      }
      const result = await binding.session.prompt([{ type: 'text', text: prefix + draft }], 'queue')
      if (!result.ok) throw new Error(result.error.message)
      if (!isMounted()) return
      activeSessionRef.current = reference
      setActiveSession(reference)
      setDraft('')
    } catch {
      if (!isMounted()) return
      retainRef.current?.release()
      retainRef.current = null
      setFailure(true)
    } finally {
      sendingRef.current = false
      if (mounted.current) setSending(false)
    }
  }

  const draftForm = activeSession === null && !boundOnOpen ? <form data-first-message ref={form} className={css.draft}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setCommandOpen(false) }}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.defaultPrevented) return
      if (event.key === 'Escape' && commandOpen) {
        event.preventDefault()
        event.stopPropagation()
        setCommandOpen(false)
        draftTextareaRef.current?.focus()
      }
      if (event.target !== draftTextareaRef.current || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === '/') {
        event.preventDefault()
        setCommandOpen(true)
      } else if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        event.currentTarget.requestSubmit()
      }
    }}
    onSubmit={event => { setCommandOpen(false); void submit(event) }}>
    {billing && <billing.DraftNotice />}
    {topic && prefix && <TopicButton t={t} topic={topic} disabled={sending} />}
    <textarea ref={draftTextareaRef} disabled={sending} aria-label={t('message')} value={draft} onChange={event => { setDraft(event.currentTarget.value) }} placeholder={t('message')} />
    {commandOpen && <div className={css.commands} role="group" aria-label={t('commands')}>
      {draftCommands.map(command => <button key={command} type="button" onClick={() => {
        setDraft(current => t(command) + ' ' + current)
        setCommandOpen(false)
        setDraftFocus(current => current + 1)
      }}>{t(command)}</button>)}
    </div>}
    <button disabled={blocked || sending || draft.trim() === ''}>{sending ? t('loading') : t('send')}</button>
  </form> : null
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    if (event.target instanceof Element && event.target.closest('[role="dialog"]')) return
    if (event.key === 'Escape' && collapsed) {
      event.preventDefault()
      reveal()
      return
    }
    if (standalone || event.key !== '/' || event.altKey || event.ctrlKey || event.metaKey) return
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.matches('[data-composer-input][contenteditable="true"]')) return
    // Conversation's launcher opens at the current selection without inserting a trigger into the draft.
    const launcher = target.closest('[data-composer-card]')?.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]:enabled')
    if (!launcher) return
    event.preventDefault()
    if (launcher.getAttribute('aria-expanded') !== 'true') launcher.click()
  }, [collapsed, reveal, standalone])
  const openCanvas = useCallback(() => {
    const reopen = () => { save('docked') }
    if (open) open(canvas && { id: canvas.id, reopen })
    else reopen()
  }, [canvas, open, save])
  const Container = standalone ? 'section' : 'main'
  return <Container ref={split.workspace} className={css.workspace} data-collapsed={collapsed} data-mode={mode} data-ordinary={!!standalone}
    style={split.style} onKeyDown={onKeyDown}>
    <aside className={css.conversation} ref={conversationRef} aria-label={t('conversation')}>
      {closed && (home || (session && !standalone.hero)) && <header className={css.chatHeader}>
        {home && <button type="button" disabled={sending} onClick={home}>{t('home')}</button>}
        <button type="button" ref={split.openButton} disabled={opening} onClick={openCanvas}>{t('open')}</button>
      </header>}
      <TopicContext.Provider value={topic}>
        {'standalone' in props ? props.standalone.content : <div className={css.conversationBody}>
          <props.SessionProvider session={activeSession ?? undefined} empty={empty}>
            {props.renderSlot('hua.canvas.conversation', {})}
          </props.SessionProvider>
        </div>}
        {draftForm}
      </TopicContext.Provider>
    </aside>
    {mode === 'docked' && <Divider split={split} label={t('resize')} />}
    {canvas && renderFactorySlot('hua.canvas.pane', { canvas, focus, home, sending, split, onTopicChange })}
    {props.openFailed && <Failure message="error" retry={openCanvas} t={t} />}
    {restoring && <p role="status">{t('loading')}</p>}
    {failure && <Failure t={t} message={boundOnOpen ? 'sessionError' : 'sendError'} retry={retrySession} />}
    {activeSession && 'renderSlot' in props && props.renderSlot('hua.canvas.inspector', { sessionId: activeSession.sessionId })}
    {split.saveFailed && <Failure t={t} message="saveError" retry={retrySave} />}
  </Container>
}

export interface PaneInput {
  readonly canvas: CanvasMeta
  readonly focus: CanvasFocus | undefined
  readonly home: (() => void) | undefined
  readonly sending: boolean
  readonly onTopicChange: (topic: CanvasTopic | undefined) => void
  readonly split: ReturnType<typeof useCanvasSplit>
}

/** The surface stays mounted and inert when the user closes the canvas. */
export function CanvasPane({ canvas, focus, home, sending, split, onTopicChange, t, renderSlot }: PaneInput & PropsLocale<'huaCanvas'> & PropsRenderSlots<'hua.canvas.actions' | 'hua.canvas.surface'>) {
  const { save, reveal } = split
  const collapsed = split.mode === 'canvas'
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [undo, setUndo] = useState<() => void>()
  const onUndoChange = useCallback((command: (() => void) | undefined) => { setUndo(() => command) }, [])
  return <section className={css.canvasArea} inert={split.mode === 'closed'}>
    <header className={css.canvasHeader}>
      {home && <button type="button" disabled={sending} onClick={home}>{t('home')}</button>}
      {renderSlot('hua.canvas.actions', { canvasId: canvas.id })}
      <h1 title={canvas.title}>{canvas.title}</h1>
      <div className={css.layoutGroup} role="group" aria-label={t('layoutControls')} data-layout-controls="true">
        <button type="button" disabled={!undo} onClick={undo}>{t('undo')}</button>
        <button type="button" onClick={() => { setSettingsOpen(true) }}>{t('settings')}</button>
        <button type="button" aria-expanded={!collapsed} ref={split.expandButton}
          onClick={() => { if (collapsed) reveal(); else save('canvas') }}>{t(collapsed ? 'expand' : 'enlarge')}</button>
        <button type="button" aria-label={t('close')} title={t('close')} onClick={() => { save('closed') }}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <path d="M3.5 3.5l9 9m0-9-9 9" />
          </svg>
        </button>
      </div>
    </header>
    <div className={css.canvasPlaceholder} aria-label={canvas.title}>{renderSlot('hua.canvas.surface', { canvasId: canvas.id, conversationVisible: true, onUndoChange, onTopicChange,
      ...(settingsOpen && { closeSettings: () => { setSettingsOpen(false) } }), ...(focus && { focus }) })}</div>
  </section>
}

function Failure({ t, retry, message }: { readonly message: CanvasLocaleKey; readonly t: Translate; readonly retry: () => void }) {
  return <p role="alert">{t(message)} <button onClick={retry}>{t('retry')}</button></p>
}
