import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { RefObject, SubmitEvent } from 'react'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionReference, ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { ComposerBlocks, ReferenceInsert } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CanvasMeta } from '@hua/canvas/types'
import type { CanvasId, NodeId } from '@hua/ids'
import type { CanvasListValue, CanvasView } from '@hua/canvas-yjs/types'
import type { CanvasLocaleKey } from './locales.ts'
import css from './panel.module.css'

const draftCommands = ['screenplay', 'style', 'assetsExtract', 'storyboard', 'shotsCompile', 'review', 'watch'] as const

type Translate = PropsLocale<'huaCanvas'>['t']
type Props = PropsRuntime<'main'> & PropsRenderSlots<'hua.canvas.conversation' | 'hua.canvas.surface'> & PropsLocale<'huaCanvas'> & { readonly actions: CanvasPanelInjected }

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
  readonly canvasId: CanvasId
  readonly nodes: readonly CanvasNodeReferenceItem[]
}

/** Result of inserting canvas node references into the main conversation composer. */
export type CanvasNodeReferenceResult =
  | { readonly ok: true; readonly count: number; readonly expanded: boolean }
  | { readonly ok: false; readonly reason: 'no-handler' | 'empty' | 'canvas-mismatch' | 'session-failed' | 'insert-unavailable' }

/** Client actions that coordinate the Canvas service and Session Controller. */
export interface CanvasPanelInjected {
  readonly blocks?: ComposerBlocks | undefined
  readonly sessions?: ISessions['list']
  readonly selectPreset?: (id: SessionId, preset: string) => Promise<'locked' | 'presetError' | undefined>
  readonly onNavigate: (listener: (focus: CanvasFocus) => void) => () => void
  readonly onLocateConversation?: (listener: (target: ConversationLocateTarget) => Promise<ConversationLocateResult>) => () => void
  readonly onReferenceNodes?: (listener: (request: CanvasNodeReferenceRequest) => Promise<CanvasNodeReferenceResult>) => () => void
  readonly insertReferences?: (sessionId: SessionId, references: readonly ReferenceInsert[]) => boolean
  readonly onReset: (refresh: () => void) => () => void
  readonly listCanvases: () => Promise<CanvasListValue>
  readonly saveView: (view: CanvasView) => Promise<void>
  readonly createCanvas: (title: string) => Promise<{ readonly id: CanvasId }>
  readonly ensureMainSession: (canvasId: CanvasId) => Promise<{ readonly sessionId: SessionId }>
  readonly retain: (sessionId: SessionId) => SessionReference
  readonly openConversation: () => void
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

/** Narrowest docked conversation column. */
const CONVERSATION_MIN_WIDTH = 280
/** Widest docked conversation column as a share of the editor. */
const CONVERSATION_MAX_RATIO = 0.45
/** Narrowest canvas column beside the docked conversation. */
const CANVAS_MIN_WIDTH = 360
const RESIZE_HANDLE_WIDTH = 6

/**
 * Clamp a docked conversation width to the editor's bounds.
 * @param width - requested width in px.
 * @param total - editor width in px; 0 before the first layout skips the upper bound.
 * @returns width between 280 px and the smaller of 45 % of the editor and the space left for a 360 px canvas.
 */
export function clampConversationWidth(width: number, total: number): number {
  const max = total > 0 ? Math.min(total * CONVERSATION_MAX_RATIO, total - RESIZE_HANDLE_WIDTH - CANVAS_MIN_WIDTH) : Infinity
  return Math.round(Math.max(CONVERSATION_MIN_WIDTH, Math.min(max, width)))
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
  const [commandOpen, setCommandOpen] = useState(false)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [mode, setMode] = useState<CanvasView['mode']>(initial?.mode ?? 'docked')
  // Undefined until resized or restored: the column then follows the one-third default in CSS.
  const [conversationWidth, setConversationWidth] = useState<number | undefined>(initial?.width)
  const [saveFailed, setSaveFailed] = useState(false)
  const revision = useRef(0)
  const collapsed = mode === 'collapsed' || mode === 'canvas'
  const full = mode === 'conversation'
  const workspaceRef = useRef<HTMLElement>(null)
  const conversationRef = useRef<HTMLElement>(null)
  const currentWidth = useCallback((): number => {
    if (conversationWidth !== undefined) return conversationWidth
    const measured = conversationRef.current?.getBoundingClientRect().width ?? 0
    const total = workspaceRef.current?.getBoundingClientRect().width ?? 0
    return clampConversationWidth(measured > 0 ? measured : total / 3, total)
  }, [conversationWidth])
  const save = useCallback((next: CanvasView['mode'], width = currentWidth()) => {
    setMode(next)
    setSaveFailed(false)
    const current = ++revision.current
    void actions.saveView({ canvasId: canvas.id, width, mode: next }).catch(() => {
      if (current === revision.current) setSaveFailed(true)
    })
  }, [actions, canvas.id, currentWidth])
  useEffect(() => actions.collapseNavigation?.(), [actions])
  useEffect(() => {
    if (focus) setMode(current => current === 'conversation' ? 'docked' : current)
  }, [focus])
  const retrySave = useCallback(() => { save(mode) }, [save, mode])
  const retainRef = useRef<ReturnType<CanvasPanelInjected['retain']> | null>(null)
  const [failure, setFailure] = useState(false)
  // A reconnect can expose a binding before the first prompt has been accepted.
  const [preset, setPreset] = useState('hua-general')
  const [presetFailure, setPresetFailure] = useState<'locked' | 'presetError'>()
  const changePreset = useCallback((value: string) => { setPreset(value); setPresetFailure(undefined) }, [])
  const selected = useRef(false)
  const [boundOnOpen] = useState(canvas.sessionId !== undefined)
  const [restoring, setRestoring] = useState(boundOnOpen)
  const [retry, setRetry] = useState(0)
  const drag = useRef<{ x: number; width: number } | null>(null)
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
  // Expanding the conversation moves the first-message composer into it, so focus waits for that commit.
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
  const resize = (width: number) => {
    const next = clampConversationWidth(width, workspaceRef.current?.getBoundingClientRect().width ?? 0)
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

  useEffect(() => {
    if (!actions.onLocateConversation) return
    return actions.onLocateConversation(async target => {
      if (target.canvasId !== canvas.id) return { ok: false, reason: 'not-found' }
      if (modeRef.current === 'collapsed' || modeRef.current === 'canvas') {
        save('docked')
      }
      let targetSessionId: SessionId | undefined
      if (target.sessionId) {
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
  }, [actions, canvas.id, canvas.sessionId, save])

  useEffect(() => {
    if (!actions.onReferenceNodes) return
    return actions.onReferenceNodes(async request => {
      if (request.canvasId !== canvas.id) return { ok: false, reason: 'canvas-mismatch' }
      if (request.nodes.length === 0) return { ok: false, reason: 'empty' }
      if (activeSessionRef.current === null && !boundOnOpen && sendingRef.current) {
        return { ok: false, reason: 'insert-unavailable' }
      }
      const inserts = request.nodes.map(toFallbackNodeReference)
      const expanded = modeRef.current === 'collapsed' || modeRef.current === 'canvas'
      if (expanded) save('docked')

      if (activeSessionRef.current === null && !boundOnOpen) {
        const text = inserts.map(item => item.clipboardText).join(' ')
        setDraft(previous => (previous.trim().length > 0 ? `${previous.trimEnd()} ${text} ` : `${text} `))
        setDraftFocus(value => value + 1)
        return { ok: true, count: inserts.length, expanded }
      }

      if (actions.insertReferences) {
        let targetSessionId: SessionId
        if (activeSessionRef.current) {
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
  }, [actions, boundOnOpen, canvas.id, save])

  const submit = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (draft.trim() === '' || sendingRef.current) return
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
      setPresetFailure(undefined)
      if (preset === 'hua-director' || selected.current) {
        selected.current = true
        const issue = await select(actions, sessionId, preset)
        if (!isMounted()) return
        if (issue) {
          setPresetFailure(issue)
          reference.release()
          retainRef.current = null
          return
        }
      }
      const result = await binding.session.prompt([{ type: 'text', text: draft }], 'queue')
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

  const draftForm = activeSession === null && !boundOnOpen ? <form ref={form} className={css.draft}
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
    <div className={css.preset}>
      <Picker t={t} value={preset} disabled={sending} change={changePreset} />
      {presetFailure && <small role="alert">{t(presetFailure)}</small>}
    </div>
    <textarea ref={draftTextareaRef} disabled={sending} aria-label={t('message')} value={draft} onChange={event => { setDraft(event.currentTarget.value) }} placeholder={t(preset === 'hua-director' ? 'directorHint' : 'message')} />
    {commandOpen && <div className={css.commands} role="group" aria-label={t('commands')}>
      {draftCommands.map(command => <button key={command} type="button" onClick={() => {
        setDraft(current => t(command) + ' ' + current)
        setCommandOpen(false)
        setDraftFocus(current => current + 1)
      }}>{t(command)}</button>)}
    </div>}
    <button disabled={sending || draft.trim() === ''}>{sending ? t('loading') : t('send')}</button>
  </form> : null
  const widthStyle = conversationWidth === undefined ? undefined : { '--conversation-width': String(conversationWidth) + 'px' } as React.CSSProperties

  const carriedFocus = useRef<string | null>(null)
  const layoutButtons = <LayoutButtons mode={mode} collapsed={collapsed} full={full} save={save} t={t} carriedFocus={carriedFocus} />
  const boundPreset = activeSession && actions.sessions ? <BoundPreset key={activeSession.sessionId} id={activeSession.sessionId}
    sessions={actions.sessions} actions={actions} t={t} /> : null

  return <main ref={workspaceRef} className={css.workspace} data-collapsed={collapsed} data-mode={mode} onKeyDown={event => {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && (full || mode === 'canvas')) save('docked')
    if (event.key !== '/' || event.altKey || event.ctrlKey || event.metaKey) return
    const target = event.target
    if (!(target instanceof HTMLElement) || !target.matches('[data-composer-input][contenteditable="true"]')) return
    // Conversation's launcher opens at the current selection without inserting a trigger into the draft.
    const launcher = target.closest('[data-composer-card]')?.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]:enabled')
    if (!launcher) return
    event.preventDefault()
    if (launcher.getAttribute('aria-expanded') !== 'true') launcher.click()
  }} style={widthStyle}>
    {!collapsed ? <>
      <aside className={css.conversation} ref={conversationRef} aria-label={t('conversation')}>
        <header className={css.tools}>
          {boundPreset}
          {full ? layoutButtons : null}
        </header>
        <div className={css.conversationBody}>
          <SessionProvider session={activeSession ?? undefined} empty={empty}>
            {renderSlot('hua.canvas.conversation', {})}
          </SessionProvider>
        </div>
        {draftForm}
      </aside>
      <button className={css.resize} aria-label={t('resize')} onPointerDown={event => {
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, width: currentWidth() }
      }} onLostPointerCapture={() => { drag.current = null; save(mode) }} onPointerMove={event => {
        if (drag.current) resize(drag.current.width + event.clientX - drag.current.x)
      }} onKeyDown={event => {
        if (event.key === 'ArrowRight') resize(currentWidth() + 20)
        if (event.key === 'ArrowLeft') resize(currentWidth() - 20)
      }} />
    </> : null}
    <section className={css.canvasArea} inert={full}>
      <header className={css.canvasHeader}>
        <button disabled={sending} onClick={home}>{t('home')}</button>
        <h1>{canvas.title}</h1>
        {!full ? layoutButtons : null}
      </header>
      <div className={css.canvasPlaceholder} aria-label={canvas.title}>{renderSlot('hua.canvas.surface', { canvasId: canvas.id, ...(focus && { focus }) })}</div>
      {restoring && <p role="status">{t('loading')}</p>}
      {failure && <Failure t={t} message={boundOnOpen ? 'sessionError' : 'sendError'} retry={retrySession} />}
      {collapsed ? draftForm : null}
    </section>
    {saveFailed && <Failure t={t} message="saveError" retry={retrySave} />}
  </main>
}

/** The group moves between the two pane headers, so the focused action is handed from the unmounting copy to the next. */
function LayoutButtons({ mode, collapsed, full, save, t, carriedFocus }: {
  readonly mode: CanvasView['mode']
  readonly collapsed: boolean
  readonly full: boolean
  readonly save: (next: CanvasView['mode']) => void
  readonly t: Translate
  readonly carriedFocus: RefObject<string | null>
}) {
  const group = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = group.current
    if (carriedFocus.current !== null) {
      node?.querySelector<HTMLButtonElement>(`[data-layout-action="${carriedFocus.current}"]`)?.focus()
      carriedFocus.current = null
    }
    return () => {
      const active = document.activeElement
      if (active instanceof HTMLElement && node?.contains(active)) carriedFocus.current = active.dataset.layoutAction ?? null
    }
  }, [carriedFocus])
  const collapseLabel = t(collapsed ? 'expand' : 'collapse')
  const floating = mode === 'floating'
  const floatLabel = t(floating ? 'dock' : 'float')
  const fullLabel = t(full ? 'restore' : 'fullscreen')
  return <div ref={group} className={css.layoutGroup} role="group" aria-label={t('layoutControls')} data-layout-controls="true">
    <button
      type="button"
      className={css.layoutButton}
      data-layout-action="collapse"
      aria-label={collapseLabel}
      title={collapseLabel}
      aria-expanded={!collapsed}
      data-active={!collapsed ? 'true' : undefined}
      onClick={() => { save(collapsed ? 'docked' : 'collapsed') }}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="2.5" width="12" height="11" rx="2" />
        <path d="M6 2.5v11" />
      </svg>
    </button>
    <button
      type="button"
      className={css.layoutButton}
      data-layout-action="float"
      aria-label={floatLabel}
      title={floatLabel}
      aria-pressed={floating}
      onClick={() => { save(floating ? 'docked' : 'floating') }}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="2" y="2.5" width="12" height="11" rx="2" />
        <rect x="4" y="4.5" width="4.5" height="7" rx="1" fill={floating ? 'currentColor' : 'none'} fillOpacity={floating ? 0.25 : 0} />
      </svg>
    </button>
    <button
      type="button"
      className={css.layoutButton}
      data-layout-action="full"
      aria-label={fullLabel}
      title={fullLabel}
      aria-pressed={full}
      onClick={() => { save(full ? 'docked' : 'conversation') }}
    >
      {full ? (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 2.5v3.5H2.5M10 13.5V10h3.5M13.5 6H10V2.5M2.5 10H6v3.5" />
        </svg>
      ) : (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />
        </svg>
      )}
    </button>
  </div>
}

function Failure({ t, retry, message }: { readonly message: CanvasLocaleKey; readonly t: Translate; readonly retry: () => void }) {
  return <p role="alert">{t(message)} <button onClick={retry}>{t('retry')}</button></p>
}

async function select(actions: CanvasPanelInjected, id: SessionId, value: string) {
  if (!actions.selectPreset) return 'presetError'
  try {
    return await actions.selectPreset(id, value)
  } catch {
    return 'presetError'
  }
}

function Picker({ t, value, disabled, change }: {
  t: Translate; value: string; disabled: boolean; change: (value: string) => void
}) {
  return <select aria-label={t('assistant')} value={value} disabled={disabled} onChange={e => { change(e.target.value) }}>
    <option value="hua-general">{t('general')}</option>
    <option value="hua-director">{t('director')}</option>
  </select>
}

function BoundPreset({ sessions, id, actions, t }: {
  sessions: ISessions['list']; id: SessionId; actions: CanvasPanelInjected; t: Translate
}) {
  const subscribe = useCallback((notify: () => void) => sessions.subscribe(notify), [sessions])
  const summary = useSyncExternalStore(subscribe, () => sessions.getSnapshot()).byId[id]
  const value = summary?.projectionValues?.agentPreset
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<'locked' | 'presetError'>()
  const change = useCallback((next: string) => {
    const blocks = actions.blocks
    if (!blocks || blocks.storeFor(id).getSnapshot()) {
      setError('presetError')
      return
    }
    const block = { reason: t('loading') }
    blocks.set(id, block)
    setBusy(true)
    setError(undefined)
    void select(actions, id, next).then(setError).finally(() => {
      if (blocks.storeFor(id).getSnapshot() === block) blocks.set(id, undefined)
      setBusy(false)
    })
  }, [actions, id, t])
  if (!summary || (value !== 'hua-general' && value !== 'hua-director')) return null
  return <div className={css.preset}>
    <Picker t={t} value={value} disabled={busy || !summary.blank} change={change} />
    {!summary.blank ? <small>{t('locked')}</small> : error && <small role="alert">{t(error)}</small>}
  </div>
}
