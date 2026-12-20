/** Selected-node controls. The inspector and group card own run validation and submission. */
import { createContext, useCallback, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { NodeToolbar, Position } from '@xyflow/react'
import {
  IconCopyOutlineRegular, IconDownloadOutlineRegular, IconPlayOutlineRegular,
  IconPlusOutlineRegular, IconRightUpOutlineRegular, IconTrashOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CanvasNode } from '@hua/contracts'
import type { CanvasNodeUiProps } from './node-registry.ts'
import { resolveEffectiveMediaId } from './version-gallery-model.ts'
import css from './surface.module.css'

/** Only the selected node may contribute its run control. */
export const RunSlot = createContext<{ id: string; element: HTMLSpanElement; disabled: boolean } | null>(null)

function Action({ label, disabled, click, children }: {
  label: string; disabled: boolean; click: () => void; children: ReactNode
}) {
  return <button type="button" aria-label={label} title={label} disabled={disabled}
    onPointerDown={event => { event.stopPropagation() }}
    onClick={event => { event.stopPropagation(); click() }}>{children}</button>
}

/** Share the originating card or inspector's run handler and disabled state with the toolbar. */
export function ToolbarRun({ id, label, disabled, run, form }: {
  id: string; label: string; disabled: boolean; run?: () => Promise<void>; form?: string
}) {
  const slot = useContext(RunSlot)
  if (!slot || slot.id !== id) return null
  return createPortal(<button type={form ? 'submit' : 'button'} form={form} aria-label={label} title={label}
    disabled={disabled || slot.disabled} onPointerDown={event => { event.stopPropagation() }}
    onClick={event => { event.stopPropagation(); void run?.() }}>
    <IconPlayOutlineRegular size={16} />
  </button>, slot.element)
}

interface ToolbarProps extends Pick<CanvasNodeUiProps, 't' | 'urlFor'> {
  node: CanvasNode
  disabled: boolean
  runSlot: (element: HTMLSpanElement | null) => void
  copy: () => void
  duplicate: () => void
  remove: () => void
  detach: () => void
}

/** Keep controls at screen size and outside the draggable node. */
export function CanvasNodeToolbar({ node, t, urlFor, disabled, runSlot, copy, duplicate, remove, detach }: ToolbarProps) {
  const { data } = node
  const view = 'mediaView' in data ? data.mediaView : undefined
  const upload = data.nodeType === 'local_upload' ? data.media : undefined
  const mediaId = view ? resolveEffectiveMediaId(view) : upload?.mediaObjectId
  const download = useCallback(() => {
    if (!mediaId) return
    const anchor = document.createElement('a')
    anchor.href = urlFor(mediaId, 'original')
    anchor.download = upload?.name ?? data.title
    anchor.click()
  }, [data.title, mediaId, upload, urlFor])
  return <NodeToolbar nodeId={node.id} isVisible position={Position.Top} offset={12} className="nodrag nopan nowheel">
    <div className={css.nodeToolbar} role="toolbar" aria-label={t('nodeActions')} data-node-toolbar={node.id}>
      <span ref={runSlot} />
      <Action label={t('copyNodes')} disabled={disabled} click={copy}><IconCopyOutlineRegular size={16} /></Action>
      <Action label={t('duplicateNodes')} disabled={disabled} click={duplicate}><IconPlusOutlineRegular size={16} /></Action>
      {(view || data.nodeType === 'local_upload') && <Action label={t('downloadNode')} disabled={!mediaId} click={download}>
        <IconDownloadOutlineRegular size={16} />
      </Action>}
      {node.frame.parentId && <Action label={t('detachNode')} disabled={disabled} click={detach}>
        <IconRightUpOutlineRegular size={16} />
      </Action>}
      {data.nodeType !== 'document_ref' && <Action label={t('deleteNodes')} disabled={disabled} click={remove}>
        <IconTrashOutlineRegular size={16} />
      </Action>}
    </div>
  </NodeToolbar>
}
