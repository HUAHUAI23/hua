/** Screen-sized node actions adapted from mina's media and structural toolbars. */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { NodeToolbar, Position, useViewport } from '@xyflow/react'
import {
  Tooltip, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconCursorOutlineRegular,
  IconFullscreenOutlineRegular, IconPlayOutlineRegular, IconRefreshOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CanvasNode } from '@hua/contracts'
import { extensions, mediaFileName } from '@hua/media-store/library-types'
import type { NodeId } from '@hua/ids'
import type { CanvasGroupKind } from '../types.ts'
import type { CanvasNodeUiProps, CanvasTranslate } from './node-registry.ts'
import { RunEstimate, type useRunPrice } from './run-price.tsx'
import { AssetIcon, nodeMedia } from './node-asset.tsx'
import css from './surface.module.css'

/** Group cards own their live run validation. The surface owns positioning and edits. */
export const RunSlot = createContext<{
  id: NodeId; element: HTMLSpanElement; disabled: boolean
  changeMode: (kind: CanvasGroupKind) => void
  fit: () => void
} | null>(null)

function Glyph({ path }: { path: string }) {
  return <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>
}

function Action({ label, disabled, click, children, showLabel }: {
  label: string; disabled?: boolean; click: () => void; children: ReactNode; showLabel?: boolean
}) {
  return <Tooltip label={label} side="top" portal disabled={Boolean(showLabel)}>
    <button type="button" aria-label={label} disabled={disabled} data-labeled={showLabel}
      onPointerDown={event => { event.stopPropagation() }}
      onClick={event => { event.stopPropagation(); click() }}>{children}{showLabel && <span>{label}</span>}</button>
  </Tooltip>
}

function Download({ url, title, t }: { url: string; title: string; t: CanvasTranslate }) {
  const [mime, setMime] = useState<string | null>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void fetch(url, { method: 'HEAD', signal }).then(response => {
      const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
      if (!signal.aborted) setMime(response.ok && type && Object.hasOwn(extensions, type) ? type : null)
    }, () => { if (!signal.aborted) setMime(null) })
    return () => { controller.abort() }
  }, [url, attempt])

  const retry = useCallback(() => { setMime(undefined); setAttempt(value => value + 1) }, [])
  const icon = <Glyph path="M12 3v12m-5-5 5 5 5-5M5 21h14" />
  if (!mime) return <Action label={t(mime === null ? 'retryDownload' : 'downloadMedia')} disabled={mime === undefined}
    click={retry}>
    {mime === null ? <IconRefreshOutlineRegular size={15} /> : icon}
  </Action>
  return <Tooltip label={t('downloadMedia')} side="top" portal>
    <a aria-label={t('downloadMedia')} href={url} download={mediaFileName(title, mime)}
      onPointerDown={event => { event.stopPropagation() }} onClick={event => { event.stopPropagation() }}>
      {icon}
    </a>
  </Tooltip>
}

function GroupModeMenu({ flow, reason, t, change }: {
  flow: boolean; reason: string | undefined; t: CanvasTranslate; change: (kind: CanvasGroupKind) => void
}) {
  const menu = useRef<HTMLDivElement>(null)
  const label = t(flow ? 'flowMode' : 'manualMode')
  const icon = (automatic: boolean) => automatic
    ? <Glyph path="M3 3h7v7H3zM14 14h7v7h-7zM6 10v5q0 3 3 3h5" />
    : <IconCursorOutlineRegular size={15} />
  return <>
    <button type="button" aria-label={t('runMode') + ' · ' + label} aria-haspopup="menu" data-mode="true"
      onPointerDown={event => { event.stopPropagation() }} onClick={event => {
        event.stopPropagation()
        const panel = menu.current
        if (!panel) return
        panel.showPopover()
        panel.querySelector<HTMLButtonElement>('button[aria-checked=true]')?.focus()
      }}>
      {icon(flow)}{label}<IconChevronDownOutlineRegular size={13} />
    </button>
    <div popover="auto" ref={menu} className={css.groupModes} role="menu" aria-label={t('runMode')}
      onPointerDown={event => { event.stopPropagation() }} onClick={event => { event.stopPropagation() }}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const options = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')
          Array.from(options).find(button => button !== document.activeElement)?.focus()
        }
      }}>
      <strong>{t('runMode')}</strong>
      {[true, false].map(automatic =>
        <button key={String(automatic)} type="button" role="menuitemradio" aria-checked={automatic === flow}
          disabled={automatic !== flow && Boolean(reason)} onClick={() => {
            menu.current?.hidePopover()
            if (automatic !== flow && !reason) change(automatic ? 'flow_group' : 'node_group')
          }}>
          {icon(automatic)}
          <span>{t(automatic ? 'flowMode' : 'manualMode')}<small>{t(automatic ? 'flowHint' : 'manualHint')}</small></span>
          {automatic === flow && <IconCheckOutlineRegular size={15} />}
        </button>)}
      {reason && <small>{reason}</small>}
    </div>
  </>
}

export function GroupActions({ id, flow, price, canRun, busy, modeDisabledReason, run, ungroup, t }: {
  id: NodeId
  flow: boolean
  price: ReturnType<typeof useRunPrice>
  canRun: boolean
  busy: boolean
  modeDisabledReason?: string | undefined
  run: () => Promise<void>
  ungroup: CanvasNodeUiProps['onUngroup']
  t: CanvasTranslate
}) {
  const slot = useContext(RunSlot)
  const startRun = useCallback(() => { void run() }, [run])
  const dissolve = useCallback(() => ungroup?.(id), [id, ungroup])
  if (!slot || slot.id !== id) return null
  const reason = busy || slot.disabled ? t('busyMode') : modeDisabledReason
  return createPortal(<>
    <RunEstimate price={price} t={t} />
    <Action label={t('runGroup')} showLabel disabled={!canRun || slot.disabled || !price.ready()} click={startRun}>
      <IconPlayOutlineRegular size={15} />
    </Action>
    <Action label={t('fitContents')} click={slot.fit}><IconFullscreenOutlineRegular size={15} /></Action>
    <GroupModeMenu flow={flow} t={t} reason={reason} change={slot.changeMode} />
    <Action label={t('ungroup')} disabled={!ungroup || slot.disabled || busy} click={dissolve}>
      <Glyph path="M3 3h7v7H3zM14 14h7v7h-7zM14 4h2m4 0v2m0 4v1M4 14v2m0 4h2m4 0h1" />
    </Action>
  </>, slot.element)
}

// Groups render behind their members. Keep their controls above the interactive pane.
const toolbarStyle = { zIndex: 5 }

interface ToolbarProps extends Pick<CanvasNodeUiProps, 't' | 'urlFor'> {
  node: CanvasNode
  disabled: boolean
  runSlot: (element: HTMLSpanElement | null) => void
  detach: () => void
  fullscreen: () => void
  annotate?: (() => void) | undefined
  crop?: (() => void) | undefined
  historyOpen: boolean
  history: () => void
  replace: () => void
  save: () => void
  saved: boolean
  canSave: boolean
  enter: () => void
  leave: () => void
}

// The history panel covers part of React Flow without changing the viewport transform.
function useToolbarPosition(id: NodeId, historyOpen: boolean) {
  const toolbar = useRef<HTMLDivElement>(null)
  const { x, y, zoom } = useViewport()
  useLayoutEffect(() => {
    const bar = toolbar.current
    const surface = bar?.closest('[data-canvas-surface]')
    if (!bar || !surface) return
    const historyPanel = surface.querySelector('[data-node-history]')
    const entry = surface.querySelector(`.${css.entry}`)
    const card = surface.querySelector(`[data-node-id="${id}"], [data-group-id="${id}"]`)
    const place = () => {
      const anchor = bar.parentElement?.getBoundingClientRect()
      if (!anchor) return
      const bounds = surface.getBoundingClientRect()
      const panel = historyPanel?.getBoundingClientRect()
      const right = panel?.width ? panel.left : bounds.right
      const dx = Math.max(bounds.left + 8 - anchor.left, Math.min(0, right - 8 - anchor.right))
      const controls = entry?.getBoundingClientRect()
      const blocked = controls?.width && anchor.right + dx > controls.left - 8 && anchor.top < controls.bottom + 8
      const below = card && (anchor.top < bounds.top + 8 || blocked)
      const lowerEdge = card?.querySelector(`.${css.outputStrip}`) ?? card?.querySelector(`.${css.uploadCaption}`) ?? card
      const dy = below && lowerEdge ? lowerEdge.getBoundingClientRect().bottom + 10 - anchor.top : 0
      bar.style.translate = `${dx}px ${dy}px`
    }
    place()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(place)
    observer.observe(surface)
    observer.observe(bar)
    if (card) observer.observe(card)
    if (historyPanel) observer.observe(historyPanel)
    if (entry) observer.observe(entry)
    // React Flow repositions the wrapper on node drags without changing the viewport.
    const movement = new MutationObserver(place)
    if (bar.parentElement) movement.observe(bar.parentElement, { attributes: true, attributeFilter: ['style'] })
    // Replacing or undoing can add or remove the version strip without moving the node.
    if (card) movement.observe(card, { childList: true })
    return () => { observer.disconnect(); movement.disconnect() }
  }, [id, x, y, zoom, historyOpen])
  return { toolbar, zoom }
}

export function CanvasNodeToolbar({ node, t, urlFor, disabled, runSlot, detach, fullscreen, crop, annotate, historyOpen, history,
  replace, save, saved, canSave, enter, leave }: ToolbarProps) {
  const { toolbar, zoom } = useToolbarPosition(node.id, historyOpen)
  const { data } = node
  const media = nodeMedia(node)
  const group = data.nodeType === 'flow_group' || data.nodeType === 'node_group'
  const upload = data.nodeType === 'local_upload'
  const canCrop = Boolean(crop && media?.kind === 'image' && media.mediaId)
  if (!media && !group && !node.frame.parentId) return null
  return <NodeToolbar style={toolbarStyle} nodeId={node.id} isVisible position={Position.Top} offset={upload ? 10 : group ? 12 + 18 * zoom : 12} className="nodrag nopan nowheel"
    onMouseEnter={enter} onMouseLeave={leave} onFocusCapture={enter} onBlurCapture={leave}>
    <div ref={toolbar} className={css.nodeToolbar} role="toolbar" aria-label={t('nodeActions')} data-node-toolbar={node.id}>
      {group && <span ref={runSlot} />}
      {'mediaView' in data && <Action label={t(historyOpen ? 'closeHistory' : 'viewHistory')} click={history}>
        <Glyph path="M3 12a9 9 0 1 0 2.6-6.4L3 8m0-5v5h5M12 7v5l4 2" />
      </Action>}
      {media && <>
        <Action label={t(media.mediaId ? 'fullscreen' : 'noPreview')} disabled={!media.mediaId} click={fullscreen}>
          <Glyph path="M15 3h6v6M21 3l-7 7M9 21H3v-6M3 21l7-7" />
        </Action>
        {canCrop && crop && <Action label={t('cropImage')} disabled={disabled} click={crop}>
          <Glyph path="M6 2v14a2 2 0 0 0 2 2h14M2 6h14a2 2 0 0 1 2 2v14" />
        </Action>}
        {annotate && media.kind === 'image' && media.mediaId && <Action label={t('annotateImage')} disabled={disabled} click={annotate}>
          <Glyph path="M4 20l4-1L21 6l-3-3L5 16l-1 4ZM15 6l3 3M13 20h7" />
        </Action>}
        <Action label={t(saved ? 'savedAsset' : 'saveAsset')} disabled={!canSave || saved || disabled} click={save}>
          <AssetIcon saved={saved} />
        </Action>
        {media.mediaId && <Download key={media.mediaId} url={urlFor(media.mediaId, 'original')} title={data.title} t={t} />}
        {upload && <Action label={t('replaceMedia')} disabled={disabled} click={replace}><IconRefreshOutlineRegular size={15} /></Action>}
      </>}
      {!group && node.frame.parentId && <Action label={t('detachNode')} disabled={disabled} click={detach}>
        <Glyph path="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5M9 12h12m-5-5 5 5-5 5" />
      </Action>}
    </div>
  </NodeToolbar>
}
