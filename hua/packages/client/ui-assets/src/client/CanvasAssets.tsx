/** Canvas header action and the composer belonging to the same split view. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { Context } from '@deepseek-ai/cordis'
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CanvasId } from '@hua/ids'
import type { AssetId, AssetScope, AssetView } from '@hua/story-assets/types'
import { ToolbarButton } from '@hua/ui-kit/client'
import type { CanvasFocus } from '@hua/ui-layout/client'
import { StoryAssetsBoard, type StoryAssetsBoardProps } from './StoryAssetsBoard.tsx'
import { isSameAssetScope, resolveCanvasAssetScope } from './queries.ts'
import type { LibraryNode } from '../types.ts'
import css from './assets.module.css'

interface Destination {
  readonly scope: AssetScope
  readonly assetId: AssetId
  readonly ref: string
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Locate a verified story asset in its canvas.
     * @mode emit
     * @param target - Stable asset identity and owning scope.
     */
    'hua/assets/navigate'(target: Destination): void
    /**
     * Reveal the canvas without selecting or creating a node for an asset.
     * @mode emit
     * @param target - Canvas with an optional node or story asset to focus.
     */
    'hua/canvas/navigate'(target: CanvasFocus | { canvasId: CanvasId; assetId?: AssetId; nodeId?: never; pinned?: never }): void
  }
}

type Insert = (item: AssetView | string) => boolean
type Editors = WeakMap<Element, Insert>
type EditorProps = Pick<PropsRuntime<'conversation.input.dock'>, 'session' | 'inputActions' | 'useInput'>

const librarySource = 'libraryMedia'
type PendingReference = { sessionId: string; item: LibraryNode }
type References = { pending?: PendingReference }

function AssetComposer({ ctx, editors, session, inputActions, useInput, references }: EditorProps & {
  ctx: Context; editors: Editors; references: References
}) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const pending = references.pending
    if (pending?.sessionId !== session.sessionId) return
    delete references.pending
    const binding = ctx.get('sessions')?.binding(session.sessionId)
    const editor = binding && ctx.get('conversation')?.input.for(binding.ctx)
    const ref = 'mediaId: ' + pending.item.id
    if (!editor?.addReferences([{ source: librarySource, label: pending.item.title, ref, clipboardText: ref }])) {
      setFailed(true)
    } else editor.focus()
  }, [ctx, references, session.sessionId])
  const anchor = useRef<HTMLSpanElement>(null)
  const input = useInput(state => state)
  const latest = useRef(input)
  latest.current = input
  useLayoutEffect(() => {
    const workspace = anchor.current?.closest('[data-mode]')
    if (!workspace) return
    editors.set(workspace, item => {
      const input = latest.current
      const binding = ctx.get('sessions')?.binding(session.sessionId)
      const editor = binding && ctx.get('conversation')?.input.for(binding.ctx)
      if (!editor || input.phase !== 'plain') return false
      const end = input.draft.length
      if (typeof item === 'string') {
        if (!inputActions.insertText((end ? '\n' : '') + item, { start: end, end, draftRev: input.draftRev })) return false
      } else {
        const ref = '@' + item.refKey
        if (!editor.addReferences([{ source: 'storyMedia', label: item.name, ref, clipboardText: ref }])) return false
      }
      editor.focus()
      return true
    })
    return () => { editors.delete(workspace) }
  }, [ctx, editors, session.sessionId, inputActions])
  return <span ref={anchor} hidden={!failed} role="alert">{failed && ctx.locale.bind('huaAssets')('insertError')}</span>
}

interface DrawerProps extends StoryAssetsBoardProps, Pick<PropsRuntime<'hua.canvas.actions'>, 'assetLinks' | 'onAssetPanelChange'> {
  readonly canvasId: CanvasId
  readonly editors: Editors
  readonly subscribe: (id: CanvasId, show: (assetId: AssetId) => void) => () => void
}

function CanvasAssets({ canvasId, t, actions, queryClient, editors, subscribe, assetLinks, onAssetPanelChange }: DrawerProps) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState<{ assetId?: AssetId; revision: number }>()
  useLayoutEffect(() => subscribe(canvasId, assetId => {
    setOpen(previous => ({ assetId, revision: (previous?.revision ?? 0) + 1 }))
  }), [canvasId, subscribe])
  const visible = !!open
  useLayoutEffect(() => {
    onAssetPanelChange?.(visible)
    return () => { onAssetPanelChange?.(false) }
  }, [visible, onAssetPanelChange])
  const host = trigger.current?.closest('section')?.querySelector('[data-canvas-surface]')?.parentElement
  const toggle = useCallback(() => { setOpen(current => current ? undefined : { revision: 0 }) }, [])
  function close() {
    setOpen(undefined)
    trigger.current?.focus()
  }
  return <>
    <ToolbarButton ref={trigger} label={t('drawerTitle')} className={css.trigger} aria-expanded={!!open}
      onClick={toggle}>
      <IconLayersOutlineRegular aria-hidden="true" size={16} />
    </ToolbarButton>
    {open && host && createPortal(
      <aside className={css.drawer} data-asset-drawer aria-label={t('drawerTitle')} onKeyDown={event => {
        if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[role="dialog"]')) close()
      }}>
        <StoryAssetsBoard key={open.revision} actions={actions} canvasId={canvasId} queryClient={queryClient}
          {...(open.assetId && { initialSelectedAssetId: open.assetId })} t={t}
          drawer={{ close, assetLinks, insert: item => {
            const workspace = host.closest('[data-mode]')
            return !!workspace && !!editors.get(workspace)?.(item)
          } }} />
      </aside>, host)}
  </>
}

/**
 * Register the canvas drawer and remember a navigation until its canvas mounts.
 * @param ctx - Client plugin scope.
 * @param props - Board queries shared with the sidebar.
 * @returns Opens an asset in the specified canvas drawer.
 */
export function registerCanvasAssets(ctx: Context, props: Pick<StoryAssetsBoardProps, 'actions' | 'queryClient'>) {
  const editors: Editors = new WeakMap()
  const references: References = {}
  ctx.inject(['inputTriggers'], scope => {
    // Library references are picked in the global panel, outside the @ menu.
    scope.effect(() => scope.inputTriggers.registerSource({
      name: librarySource,
      trigger: '@',
      candidates: () => Promise.resolve([]),
      onPick: () => undefined,
      codec: { clipboardText: ref => ref, serialize: ref => Promise.resolve(ref) },
    }), 'ui-assets: library media references')
  })
  function reference(item: LibraryNode, sessionId: string, canvasId: CanvasId | undefined) {
    references.pending = { sessionId, item }
    if (canvasId) ctx.emit('hua/canvas/navigate', { canvasId })
    else ctx.layout.selectPanel(null)
  }
  const drawers = new Map<CanvasId, (assetId: AssetId) => void>()
  let pending: { canvasId: CanvasId; assetId: AssetId } | undefined
  let latest = 0
  let lastCanvas: CanvasId | undefined
  const subscribe: DrawerProps['subscribe'] = (id, show) => {
    lastCanvas = id
    drawers.set(id, show)
    if (pending?.canvasId === id) {
      show(pending.assetId)
      pending = undefined
    }
    return () => { drawers.delete(id) }
  }
  function open(canvasId: CanvasId, assetId: AssetId) {
    ++latest
    const show = drawers.get(canvasId)
    pending = show ? undefined : { canvasId, assetId }
    ctx.emit('hua/canvas/navigate', { canvasId, assetId })
    show?.(assetId)
  }
  ctx.on('hua/assets/navigate', target => {
    const revision = ++latest
    pending = undefined
    const active = new Set(drawers.keys())
    void props.actions.listCanvases().then(canvases => {
      if (revision !== latest) return
      const matches = canvases.filter(canvas => isSameAssetScope(resolveCanvasAssetScope(canvas), target.scope))
      const canvas = matches.find(item => active.has(item.id)) ?? matches[0]
      if (!canvas) return
      open(canvas.id, target.assetId)
    }, () => {
      // The card also opens the library, whose canvas query exposes retry.
    })
  })
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'hua-asset-composer', locale: 'huaAssets',
    inject: () => ({ ctx, editors, references }),
  }, AssetComposer))
  ctx.slots.inject('hua.canvas.actions', () => ctx.slots.register({
    name: 'hua.canvas.actions', id: 'hua-story-assets', locale: 'huaAssets', order: -1,
    inject: () => ({ ...props, editors, subscribe }),
  }, input => <CanvasAssets key={input.canvasId} {...input} />))
  return { openStory: open, reference, lastCanvas: () => lastCanvas }
}
