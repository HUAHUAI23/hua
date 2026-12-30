import type { CanvasAssetLinks, ViewingTarget } from './index.ts'
import { createContext, useContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { KeyboardEvent, ReactNode } from 'react'
import type { PropsLocale, PropsRenderSlots, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ReferenceInsert } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { IconChevronLeftOutlineRegular, IconFullscreenOutlineRegular, IconPanelLeftOutlineRegular, IconSettingsOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { CloseButton, Select, ToolbarButton } from '@hua/ui-kit/client'
import type { CanvasManagement, CanvasMeta } from '@hua/canvas/types'
import type { CanvasId, NodeId } from '@hua/ids'
import type { CanvasListValue, CanvasPreview, CanvasView } from '@hua/canvas-yjs/types'
import type { CanvasLocaleKey } from './locales.ts'
import { CanvasGallery } from './Gallery.tsx'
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

const TopicContext = createContext<{ topic: Topic | undefined; embedded: boolean }>({ topic: undefined, embedded: false })

function TopicButton({ topic, t }: { topic: Topic } & PropsLocale<'huaCanvas'>) {
  const label = t('topic') + topic.reference.label
  return <div className={css.topic}>
    <button type="button" onClick={topic.dismiss} aria-label={t('removeTopic')} title={label}>
      <span>{label}</span><span aria-hidden="true">×</span>
    </button>
  </div>
}

/** Attach the canvas subject only to an ordinary send, preserving the editor's draft and explicit references.
 * @param props - Input state and commands for the mounted conversation.
 * @returns A removable subject above the message field.
 */
export function CanvasTopicDock({ session, input, inputActions, t }: PropsRuntime<'conversation.input.dock'> & PropsLocale<'huaCanvas'>) {
  const { topic, embedded } = useContext(TopicContext)
  const blank = embedded && session.blank && !session.promptAttempted && !session.running
  const [scroll, setScroll] = useState<HTMLElement | null>(null)
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (blank) setScroll(host.current?.closest<HTMLElement>('[data-conversation-scroll]') ?? null)
  }, [blank])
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
  if (!blank && !implicit) return null
  const append = (text: string) => {
    const end = input.draft.length
    const addition = input.draft.trim() ? '\n' + text : text
    if (inputActions.insertText(addition, { start: end, end, draftRev: input.draftRev })) {
      scroll?.querySelector<HTMLElement>('[data-composer-input]')?.focus()
    }
  }
  return <>
    <div ref={host} className={css.topicSeat} hidden={!implicit}>
      {implicit && <TopicButton topic={topic} t={t} />}
    </div>
    {blank && scroll && createPortal(<div className={css.guide}>
      <section>
        <h2>{t('guide')}</h2>
        {(['scene', 'shots', 'style'] as const).map(key => <button key={key} type="button"
          disabled={input.phase !== 'plain'} onClick={() => { append(t(key)) }}>{t(key)}</button>)}
      </section>
    </div>, scroll)}
  </>
}

type Translate = PropsLocale<'huaCanvas'>['t']
type SharedProps = PropsRenderFactories & PropsLocale<'huaCanvas'> & { readonly actions: CanvasPanelInjected }
type Props = SharedProps & PropsRenderSlots<'hua.canvas.inspector' | 'hua.canvas.conversation'>

export interface CanvasFocus {
  readonly canvasId: CanvasId
  readonly nodeId?: NodeId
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
  readonly annotation?: { prompt: string; visionModels: readonly string[]; warning: string }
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
  /** Answer whether the user currently sees a node or the conversation that generated it. */
  readonly onViewing?: (listener: (target: ViewingTarget) => boolean) => () => void
  readonly insertReferences?: (sessionId: SessionId, references: readonly ReferenceInsert[], annotation?: CanvasNodeReferenceRequest['annotation']) => boolean
  /** Startup has not yet determined whether the main view has a Workspace. */
  readonly restoring?: () => boolean
  readonly onReset: (refresh: () => void) => () => void
  readonly watchKeyHint?: (notify: (visible: boolean) => void) => () => void
  readonly previewCanvas: (id: CanvasId) => Promise<CanvasPreview>
  readonly manageCanvas: (input: CanvasManagement) => Promise<CanvasMeta>
  readonly listCanvases: () => Promise<CanvasListValue>
  readonly saveView: (view: CanvasView) => Promise<void>
  readonly addExample: (id: CanvasId, text: string) => Promise<void>
  readonly createCanvas: (title: string) => Promise<{ readonly id: CanvasId }>
  readonly ensureMainSession: (canvasId: CanvasId, signal: AbortSignal) => Promise<{ readonly sessionId: SessionId }>
  readonly trackDraft?: (sessionId: SessionId, canvasId: CanvasId) => () => void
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
  const [directory, setDirectory] = useState<CanvasListValue>()
  const [all, setAll] = useState(false)
  const changeWorkspaceFilter = useCallback((value: 'current' | 'all') => {
    setAll(value === 'all')
  }, [])
  const visible = all || !directory?.workspaces ? canvases : canvases.filter(canvas =>
    !!directory.currentProjectId && canvas.projectId === directory.currentProjectId)
  const [views, setViews] = useState<readonly CanvasView[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  type Creation = { title: string; text?: string }
  const [failure, setFailure] = useState<'createError' | 'exampleError' | 'error' | Creation | null>(null)
  const [activeId, setActiveId] = useState<CanvasId | null>(null)
  const [focus, setFocus] = useState<CanvasFocus>()
  const activeCanvas = canvases.find(canvas => canvas.id === activeId) ?? null

  const generation = useRef(0)
  const reload = useCallback(async (): Promise<void> => {
    const current = ++generation.current
    setLoading(true)
    if (actions.restoring?.()) return
    setFailure(null)
    try {
      const result = await actions.listCanvases()
      if (current !== generation.current) return
      setCanvases(result.items)
      setViews(result.views)
      setDirectory(result)
    } catch {
      if (current === generation.current) setFailure('error')
    } finally {
      if (current === generation.current) setLoading(false)
    }
  }, [actions])
  const refresh = useCallback(() => { void reload() }, [reload])
  const goHome = useCallback(() => { setActiveId(null); void reload() }, [reload])
  useEffect(() => {
    const stop = actions.onReset(refresh)
    refresh()
    return stop
  }, [actions, refresh])

  useEffect(() => actions.onNavigate(target => {
    setFocus(target)
    setActiveId(target.canvasId)
    setFailure(null)
    if (!loading && !canvases.some(item => item.id === target.canvasId)) refresh()
  }), [actions, canvases, loading, refresh])

  const open = useCallback((canvas: CanvasMeta): void => {
    setFocus(undefined)
    setActiveId(canvas.id)
    setFailure(null)
  }, [])

  const createCanvas = useCallback(async (request: Creation): Promise<void> => {
    setFailure(null)
    let created
    try {
      created = await actions.createCanvas(request.title)
    } catch (error) {
      const unwritten = typeof error === 'object' && error !== null && 'code' in error
        && error.code === 'canvas/workspace-unavailable'
      setFailure(unwritten ? request : 'createError')
      return
    }
    if (request.text !== undefined) {
      try {
        await actions.addExample(created.id, request.text)
      } catch {
        setFailure('exampleError')
        return
      }
    }
    await reload()
    setFocus(undefined)
    setActiveId(created.id)
  }, [actions, reload])
  const create = useCallback((request?: Creation) => {
    setCreating(true)
    void createCanvas(request ?? { title: t('title') + ' ' + String(canvases.length + 1) }).finally(() => { setCreating(false) })
  }, [canvases.length, createCanvas, t])
  const retry = useCallback(() => {
    if (failure && typeof failure !== 'string') create(failure)
    else refresh()
  }, [create, failure, refresh])
  const notice = failure && <Failure t={t} message={typeof failure === 'string' ? failure : 'workspaceError'} retry={retry} />

  if (activeCanvas === null) return <main className={css.home}>
    <CanvasGallery items={visible} workspaces={all ? directory?.workspaces : undefined} t={t} actions={actions} creating={creating} ready={!creating && !loading && failure !== 'error' && (!directory?.workspaces || !!directory.currentProjectId)}
      open={open} reload={refresh} create={create}>
      {directory?.workspaces && <div>
        <Select aria-label={t('workspaceFilter')} value={all ? 'all' : 'current'}
          onChange={changeWorkspaceFilter}
          options={[
            { value: 'current', label: t('currentWorkspace') },
            { value: 'all', label: t('allWorkspaces') },
          ]} />
      </div>}
    </CanvasGallery>
    {loading ? <p role="status">{t('loading')}</p> : notice}
  </main>

  return <>
    <div className={css.editorStrip} data-window-drag aria-hidden="true" />
    {notice}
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

function Workspace(props: (Props | (SharedProps & { standalone: Standalone })) & {
  canvas: CanvasMeta | undefined
  initial: CanvasView | undefined
  focus: CanvasFocus | undefined
  home?: () => void
  open?: (retained?: RetainedCanvas) => void
  opening?: boolean
  openFailed?: boolean
}) {
  const { actions, t, renderFactorySlot, canvas, home, initial, focus, open, opening } = props
  const standalone = 'standalone' in props ? props.standalone : undefined
  const [activeSession, setActiveSession] = useState<SessionReference | null>(null)
  const [subject, setSubject] = useState<CanvasTopic>()
  const [dismissed, setDismissed] = useState<NodeId>()
  const onTopicChange = useCallback((next: CanvasTopic | undefined) => {
    setSubject(next)
    setDismissed(id => id === next?.nodeId ? id : undefined)
  }, [])
  const split = useCanvasSplit(actions, canvas?.id, initial)
  const { mode, save, reveal, conversation: conversationRef, showCanvas, retrySave } = split
  const collapsed = mode === 'canvas'
  const closed = mode === 'closed'
  const topic = !closed && subject && subject.nodeId !== dismissed
    ? { ...subject, dismiss: () => { setDismissed(subject.nodeId) } } : undefined
  const session = standalone?.sessionId
  useComposerHeight(split.workspace, collapsed, !!session || !!activeSession)
  useEffect(() => home ? actions.collapseNavigation?.() : undefined, [actions, home])
  useLayoutEffect(() => {
    if (focus) showCanvas()
  }, [focus, showCanvas])
  const openingSession = useRef<Promise<void> | null>(null)
  const retainRef = useRef<ReturnType<CanvasPanelInjected['retain']> | null>(null)
  const [failure, setFailure] = useState(false)
  const embedded = !standalone
  const [restoring, setRestoring] = useState(embedded)
  const [retry, setRetry] = useState(0)
  const mounted = useRef(false)
  const isMounted = () => mounted.current
  const modeRef = useRef(mode)
  modeRef.current = mode
  const activeSessionRef = useRef(activeSession)
  activeSessionRef.current = activeSession
  const retrySession = useCallback(() => {
    setFailure(false)
    setRetry(value => value + 1)
  }, [])
  useEffect(() => {
    mounted.current = true
    const opening = new AbortController()
    let disposed = false
    let releaseDraft: (() => void) | undefined
    if (embedded && canvas) {
      setRestoring(true)
      openingSession.current = actions.ensureMainSession(canvas.id, opening.signal).then(async ({ sessionId }) => {
        if (disposed || retainRef.current) return
        if (!canvas.sessionId) releaseDraft = actions.trackDraft?.(sessionId, canvas.id)
        const reference = actions.retain(sessionId)
        retainRef.current = reference
        await reference.ready
        if (retainRef.current !== reference) return
        activeSessionRef.current = reference
        setActiveSession(reference)
      }).catch(() => {
        if (!disposed) setFailure(true)
      }).finally(() => {
        if (!disposed) setRestoring(false)
      })
    }
    return () => {
      disposed = true
      opening.abort()
      mounted.current = false
      openingSession.current = null
      releaseDraft?.()
      retainRef.current?.release()
      retainRef.current = null
    }
  }, [actions, canvas?.id, embedded, retry])

  useEffect(() => {
    if (!actions.onLocateConversation || !canvas) return
    const locating = new AbortController()
    const unsubscribe = actions.onLocateConversation(async target => {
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
          const ensured = await actions.ensureMainSession(canvas.id, locating.signal)
          if (locating.signal.aborted || !isMounted()) return { ok: false, reason: 'session-failed' }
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
    return () => { locating.abort(); unsubscribe() }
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
      const inserts = request.nodes.map(toFallbackNodeReference)
      const expanded = modeRef.current === 'canvas'
      if (expanded) reveal()

      if (!session && !activeSessionRef.current) await openingSession.current
      if (!isMounted()) return { ok: false, reason: 'session-failed' }
      const target = session ?? activeSessionRef.current?.sessionId
      if (!target) return { ok: false, reason: 'session-failed' }
      if (!actions.insertReferences?.(target, inserts, ...(request.annotation ? [request.annotation] : []))) return { ok: false, reason: 'insert-unavailable' }
      return { ok: true, count: inserts.length, expanded }
    })
  }, [actions, canvas, session, reveal])

  const canvasId = canvas?.id
  useEffect(() => actions.onViewing?.(target => {
    const node = closed || canvasId !== target.canvasId ? undefined
      : split.workspace.current?.querySelector(`.react-flow__node[data-id="${escapeCssAttr(target.nodeId)}"]`)
    if (node && isOnScreen(node)) return true
    const visibleSession = collapsed ? undefined : session ?? activeSession?.sessionId
    return target.sessionId !== undefined && target.sessionId === visibleSession
      && !!conversationRef.current && isOnScreen(conversationRef.current)
  }), [actions, activeSession, canvasId, closed, collapsed, conversationRef, session, split.workspace])

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    if (event.target instanceof Element && event.target.closest('[role="dialog"]')) return
    if (event.key === 'Escape' && collapsed) {
      event.preventDefault()
      reveal()
      return
    }
  }, [collapsed, reveal])
  const openCanvas = useCallback(() => {
    const reopen = () => { save('docked') }
    if (open) open(canvas && { id: canvas.id, reopen })
    else reopen()
  }, [canvas, open, save])
  const Container = standalone ? 'section' : 'main'
  return <Container ref={split.workspace} className={css.workspace} data-collapsed={collapsed} data-mode={mode} data-ordinary={!!standalone}
    style={split.style} onKeyDown={onKeyDown}>
    <aside className={css.conversation} ref={conversationRef} aria-label={t('conversation')}>
      {closed && (home || (session && !standalone.hero)) && <header className={css.chatHeader} data-window-drag>
        {home && <button type="button" onClick={home}>{t('home')}</button>}
        <button type="button" ref={split.openButton} disabled={opening} onClick={openCanvas}>{t('open')}</button>
      </header>}
      {restoring && <p role="status" data-session-loading="true">{t('loading')}</p>}
      <TopicContext.Provider value={{ topic, embedded }}>
        {'standalone' in props ? props.standalone.content : <div className={css.conversationBody}>
          <props.SessionProvider session={activeSession ?? undefined}>
            {props.renderSlot('hua.canvas.conversation', {})}
          </props.SessionProvider>
        </div>}
      </TopicContext.Provider>
    </aside>
    {mode === 'docked' && <Divider split={split} label={t('resize')} />}
    {canvas && renderFactorySlot('hua.canvas.pane', { canvas, focus, home, split, onTopicChange })}
    {props.openFailed && <Failure message="error" retry={openCanvas} t={t} />}
    {failure && <Failure t={t} message="sessionError" retry={retrySession} />}
    {activeSession && 'renderSlot' in props && props.renderSlot('hua.canvas.inspector', { sessionId: activeSession.sessionId })}
    {split.saveFailed && <Failure t={t} message="saveError" retry={retrySave} />}
  </Container>
}

/** The point at the centre must hit the element: settings pages, dialogs and clipping all hide it. */
function isOnScreen(element: Element): boolean {
  const { left, top, width, height } = element.getBoundingClientRect()
  const hit = width > 0 && height > 0 && document.elementFromPoint(left + width / 2, top + height / 2)
  return !!hit && element.contains(hit)
}

export interface PaneInput {
  readonly canvas: CanvasMeta
  readonly focus: CanvasFocus | undefined
  readonly home: (() => void) | undefined
  readonly onTopicChange: (topic: CanvasTopic | undefined) => void
  readonly split: ReturnType<typeof useCanvasSplit>
}

/** The surface stays mounted and inert when the user closes the canvas. */
export function CanvasPane({ canvas, focus, home, split, onTopicChange, t, renderSlot }: PaneInput & PropsLocale<'huaCanvas'> & PropsRenderSlots<'hua.canvas.actions' | 'hua.canvas.surface'>) {
  const { save, reveal } = split
  const collapsed = split.mode === 'canvas'
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [assetsOpen, setAssetsOpen] = useState(false)
  const [assetLinks, setAssetLinks] = useState<CanvasAssetLinks>()
  const [undo, setUndo] = useState<() => void>()
  const onUndoChange = useCallback((command: (() => void) | undefined) => { setUndo(() => command) }, [])
  const openSettings = useCallback(() => { setSettingsOpen(true) }, [])
  const toggleCanvas = useCallback(() => { if (collapsed) reveal(); else save('canvas') }, [collapsed, reveal, save])
  const closeCanvas = useCallback(() => { save('closed') }, [save])
  return <section className={css.canvasArea} inert={split.mode === 'closed'}>
    <header className={css.canvasHeader} data-window-drag>
      {home && <ToolbarButton label={t('home')} onClick={home}>
        <IconChevronLeftOutlineRegular aria-hidden="true" size={16} />
      </ToolbarButton>}
      {renderSlot('hua.canvas.actions', { canvasId: canvas.id, onAssetPanelChange: setAssetsOpen,
        ...(assetLinks?.canvasId === canvas.id && { assetLinks }) })}
      <h1 title={canvas.title}>{canvas.title}</h1>
      <div className={css.layoutGroup} role="group" aria-label={t('layoutControls')} data-layout-controls="true">
        <ToolbarButton label={t('undo')} disabled={!undo} onClick={undo}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 2 2 6l4 4M2 6h7a5 5 0 0 1 5 5v2" />
          </svg>
        </ToolbarButton>
        <ToolbarButton label={t('settings')} onClick={openSettings}>
          <IconSettingsOutlineRegular aria-hidden="true" size={16} />
        </ToolbarButton>
        <ToolbarButton label={t(collapsed ? 'expand' : 'enlarge')} aria-expanded={!collapsed} ref={split.expandButton}
          onClick={toggleCanvas}>
          {collapsed ? <IconPanelLeftOutlineRegular aria-hidden="true" size={16} /> : <IconFullscreenOutlineRegular aria-hidden="true" size={16} />}
        </ToolbarButton>
        <CloseButton label={t('close')} onClick={closeCanvas} />
      </div>
    </header>
    <div className={css.canvasPlaceholder} aria-label={canvas.title}>{renderSlot('hua.canvas.surface', { canvasId: canvas.id, conversationVisible: true, onUndoChange, onTopicChange,
      ...(assetsOpen && { onAssetLinks: setAssetLinks }),
      ...(settingsOpen && { closeSettings: () => { setSettingsOpen(false) } }), ...(focus && { focus }) })}</div>
  </section>
}

function Failure({ t, retry, message }: { readonly message: CanvasLocaleKey; readonly t: Translate; readonly retry: () => void }) {
  return <p role="alert">{t(message)} <button onClick={retry}>{t('retry')}</button></p>
}
