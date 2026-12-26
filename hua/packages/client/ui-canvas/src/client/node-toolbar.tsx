/** Screen-sized node actions adapted from mina's media and structural toolbars. */
import { createContext, useCallback, useContext, useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { NodeToolbar, Position, useViewport } from '@xyflow/react'
import {
  Tooltip, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconCursorOutlineRegular,
  IconFullscreenOutlineRegular, IconPlayOutlineRegular, IconRefreshOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CanvasNode } from '@hua/contracts'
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

const MOVE_ICON_PATH = 'M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20'

/** Four-way move grip glyph matching mina's StructuralGroupNodeShell header and enter-section action. */
export function MoveGlyph({ size = 15, strokeWidth = 2, className }: {
  readonly size?: number | undefined
  readonly strokeWidth?: number | undefined
  readonly className?: string | undefined
}) {
  return <svg aria-hidden="true" className={className} width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
    <path d={MOVE_ICON_PATH} />
  </svg>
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
        const box = event.currentTarget.getBoundingClientRect()
        panel.showPopover()
        panel.style.left = `${Math.max(12, Math.min(box.left + (box.width - panel.offsetWidth) / 2, window.innerWidth - panel.offsetWidth - 12))}px`
        const top = box.top - panel.offsetHeight - 10
        panel.style.top = `${Math.max(12, top >= 12 ? top : Math.min(box.bottom + 10, window.innerHeight - panel.offsetHeight - 12))}px`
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

export interface SectionToolbarActions {
  readonly runLabel: string
  readonly canRun: boolean
  readonly isFocused: boolean
  readonly onRun: () => Promise<void>
  readonly onEnter?: (() => void) | undefined
}

export function GroupActions({ id, flow, price, canRun, busy, modeDisabledReason, section, run, ungroup, t }: {
  id: NodeId
  flow: boolean
  price: ReturnType<typeof useRunPrice>
  canRun: boolean
  busy: boolean
  modeDisabledReason?: string | undefined
  section?: SectionToolbarActions | undefined
  run: () => Promise<void>
  ungroup: CanvasNodeUiProps['onUngroup']
  t: CanvasTranslate
}) {
  const slot = useContext(RunSlot)
  const startRun = useCallback(() => { void run() }, [run])
  const startSectionRun = useCallback(() => { if (section) void section.onRun() }, [section])
  const dissolve = useCallback(() => ungroup?.(id), [id, ungroup])
  if (!slot || slot.id !== id) return null
  if (section) {
    return createPortal(<>
      <RunEstimate price={price} t={t} />
      <Action label={section.runLabel} disabled={!section.canRun || slot.disabled || !price.ready()} click={startSectionRun}>
        <IconPlayOutlineRegular size={15} />
      </Action>
      {!section.isFocused && section.onEnter && (
        <Action label={t('enterSection')} disabled={slot.disabled} click={section.onEnter}>
          <MoveGlyph size={15} />
        </Action>
      )}
      <Action label={t('fitContents')} click={slot.fit}><IconFullscreenOutlineRegular size={15} /></Action>
    </>, slot.element)
  }
  const reason = busy || slot.disabled ? t('busyMode') : modeDisabledReason
  return createPortal(<>
    {flow && <RunEstimate price={price} t={t} />}
    {flow && <Action label={t('runGroup')} showLabel disabled={!canRun || slot.disabled || !price.ready()} click={startRun}>
      <IconPlayOutlineRegular size={15} />
    </Action>}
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
      const strip = card?.querySelector(`.${css.outputStrip}`)
      const dy = below ? (strip ?? card).getBoundingClientRect().bottom + 10 - anchor.top : 0
      bar.style.translate = `${dx}px ${dy}px`
    }
    place()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(place)
    observer.observe(surface)
    observer.observe(bar)
    if (historyPanel) observer.observe(historyPanel)
    if (entry) observer.observe(entry)
    // React Flow repositions the wrapper on node drags without changing the viewport.
    const movement = new MutationObserver(place)
    if (bar.parentElement) movement.observe(bar.parentElement, { attributes: true, attributeFilter: ['style'] })
    return () => { observer.disconnect(); movement.disconnect() }
  }, [id, x, y, zoom, historyOpen])
  return { toolbar, zoom }
}

export function CanvasNodeToolbar({ node, t, urlFor, disabled, runSlot, detach, fullscreen, historyOpen, history,
  replace, save, saved, canSave, enter, leave }: ToolbarProps) {
  const { toolbar, zoom } = useToolbarPosition(node.id, historyOpen)
  const { data } = node
  const media = nodeMedia(node)
  const group = data.nodeType === 'flow_group' || data.nodeType === 'node_group'
  const upload = data.nodeType === 'local_upload'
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
        <Action label={t(saved ? 'savedAsset' : 'saveAsset')} disabled={!canSave || saved || disabled} click={save}>
          <AssetIcon saved={saved} />
        </Action>
        {media.mediaId && <Tooltip label={t('downloadMedia')} side="top" portal>
          <a aria-label={t('downloadMedia')} href={urlFor(media.mediaId, 'original')} download={media.title}
            onPointerDown={event => { event.stopPropagation() }} onClick={event => { event.stopPropagation() }}>
            <Glyph path="M12 3v12m-5-5 5 5 5-5M5 21h14" />
          </a>
        </Tooltip>}
        {upload && <Action label={t('replaceMedia')} disabled={disabled} click={replace}><IconRefreshOutlineRegular size={15} /></Action>}
      </>}
      {!group && node.frame.parentId && <Action label={t('detachNode')} disabled={disabled} click={detach}>
        <Glyph path="M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h5M9 12h12m-5-5 5 5-5 5" />
      </Action>}
    </div>
  </NodeToolbar>
}
