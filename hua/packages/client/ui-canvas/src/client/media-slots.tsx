/** Media attachments for a single generation draft. Graph connections retain their Host-owned edge. */
import { useEffect, useRef, useState, type HTMLAttributes } from 'react'
import { IconCloseOutlineRegular, IconFolderOpenOutlineRegular, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { LocalUploadMediaSchema, type CanvasNode, type MediaSlotItem, type MediaSlotName } from '@hua/contracts'
import { newSlotItemId, type MediaObjectId } from '@hua/ids'
import { CANVAS_UPLOAD_PATH, type ModelMediaCapabilities } from '../types.ts'
import { mediaSlotsForNodeType, remainingMediaInputs, sourceMediaKindOf } from './connection-policy.ts'
import type { CanvasComposerProps } from './node-registry.ts'
import { resolveEffectiveMediaId } from './version-gallery-model.ts'
import css from './surface.module.css'

type MediaData = Extract<CanvasNode['data'], { nodeType: 'image_generation' | 'video_generation' }>
type Choice = { id: MediaObjectId; title: string }

/** A slot drag carries a single existing draft item, never an external file. */
export const SLOT_DRAG_TYPE = 'application/x-hua-slot'

const DRAG_OUTSIDE_DELETE_MARGIN = 120

function outsideSlot(element: Element, x: number, y: number) {
  const bounds = element.closest('[data-media-slot]')?.getBoundingClientRect()
  return bounds && (
    x < bounds.left - DRAG_OUTSIDE_DELETE_MARGIN || x > bounds.right + DRAG_OUTSIDE_DELETE_MARGIN ||
    y < bounds.top - DRAG_OUTSIDE_DELETE_MARGIN || y > bounds.bottom + DRAG_OUTSIDE_DELETE_MARGIN
  )
}

function ordered(items: readonly MediaSlotItem[] = []) {
  return [...items].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}

function output(node?: CanvasNode) {
  if (node?.data.nodeType === 'local_upload') return node.data.media?.mediaObjectId
  if (node && 'mediaView' in node.data) return resolveEffectiveMediaId(node.data.mediaView)
}

/** Keep inputs from a previous model visible so the user can remove them. */
export function useMediaSlots(
  props: CanvasComposerProps, data: MediaData | null, capabilities: ModelMediaCapabilities | undefined, busy: boolean,
) {
  const { t, edges = [], nodes = [], urlFor, disconnect, onChangeNode } = props
  const [selected, select] = useState<MediaSlotName>()
  const [localUpload, setLocalUpload] = useState(false)
  const uploading = props.setMediaUploading ? !!props.runtime?.uploadingMedia : localUpload
  const [error, setError] = useState<string>()
  const [choices, setChoices] = useState<Choice[]>()
  const [loading, setLoading] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => { active.current?.abort() }, [])

  const slots = data?.mediaSlots ?? {}
  const type = props.node.data.nodeType
  const continuation = edges.some(edge => edge.target === props.id && edge.kind === 'continuation')
  const allowed = mediaSlotsForNodeType(type, capabilities).filter(item => !continuation || item.slot !== 'firstFrame')
  const remaining = remainingMediaInputs(allowed, slots, capabilities, nodes, continuation)
  const current = useRef({ data, remaining })
  current.current = { data, remaining }
  const visible = mediaSlotsForNodeType(type).filter(item => remaining.has(item.slot) || slots[item.slot]?.length)
  const invalid = visible.some(item => (remaining.get(item.slot) ?? -1) < 0)
  const descriptor = visible.find(item => item.slot === selected) ?? visible.find(item => slots[item.slot]?.length) ?? visible[0]
  if (!descriptor || !data) return { invalid, uploading, content: null, handlers: {} }

  const { slot, kind } = descriptor
  const items = ordered(slots[slot])
  const full = (remaining.get(slot) ?? 0) <= 0
  const disabled = busy || props.disabled || uploading || !onChangeNode
  const label = t(descriptor.labelKey)
  function save(next: MediaSlotItem[]) {
    const latest = current.current.data
    if (!latest) return
    const { [slot]: _previous, ...rest } = latest.mediaSlots
    const mediaSlots: MediaData['mediaSlots'] = rest
    if (next.length) mediaSlots[slot] = next.map((item, order) => ({ ...item, order }))
    setError(undefined)
    onChangeNode?.({ ...latest, mediaSlots })
  }
  function add(mediaObjectId: MediaObjectId) {
    if (disabled || full) return
    const latest = current.current.data
    const existing = ordered(latest?.mediaSlots[slot])
    if (!latest || latest.model !== data?.model || (current.current.remaining.get(slot) ?? 0) <= 0) {
      setError(t('connectionSlotLimit'))
      return
    }
    save([...existing, {
      id: newSlotItemId(), order: existing.length, required: true, source: { type: 'media_object', mediaObjectId },
    }])
  }
  async function upload(file: File) {
    if (disabled || active.current) return
    if (full || !file.size || (file.type && !file.type.startsWith(kind + '/'))) {
      setError(t(full ? 'connectionSlotLimit' : 'mediaImportFailed'))
      return
    }
    const controller = new AbortController()
    active.current = controller
    if (props.setMediaUploading) props.setMediaUploading(props.id, true)
    else setLocalUpload(true)
    controller.signal.onabort = () => props.setMediaUploading?.(props.id, false)
    setError(undefined)
    try {
      const response = await fetch(CANVAS_UPLOAD_PATH, { method: 'POST', body: file, signal: controller.signal })
      const media = LocalUploadMediaSchema.parse(await response.json())
      if (!response.ok || media.kind !== kind) throw new Error('HUA_MEDIA_INVALID')
      if (!controller.signal.aborted) add(media.mediaObjectId)
    } catch {
      if (!controller.signal.aborted) setError(t('mediaImportFailed'))
    } finally {
      active.current = undefined
      if (!controller.signal.aborted) {
        if (props.setMediaUploading) props.setMediaUploading(props.id, false)
        else setLocalUpload(false)
      }
    }
  }
  async function pick() {
    setError(undefined)
    const available: Choice[] = []
    for (const node of nodes) {
      if (node.id === props.id || sourceMediaKindOf(node) !== kind) continue
      const id = output(node)
      if (id) available.push({ id, title: node.data.title })
    }
    setChoices(available)
    dialog.current?.showModal()
    if (kind !== 'image' || !props.assets) return
    setLoading(true)
    try {
      const assets = await props.assets()
      setChoices([...new Map([...available, ...assets].map(item => [item.id, item])).values()])
    } catch {
      setError(t('assetsFailed'))
    } finally {
      setLoading(false)
    }
  }
  const handlers: HTMLAttributes<HTMLDivElement> = {
    onDragOver(event) {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault()
    },
    onDrop(event) {
      const file = event.dataTransfer.files[0]
      if (!file) return
      event.preventDefault()
      event.stopPropagation()
      void upload(file)
    },
    onPaste(event) {
      const file = event.clipboardData.files[0]
      if (!file) return
      event.preventDefault()
      event.stopPropagation()
      void upload(file)
    },
  }
  const content = <div className={css.attachments}>
    {visible.length > 1 && <div className={css.slotTabs}>
      {visible.map(tab => <button key={tab.slot} type="button" aria-pressed={slot === tab.slot}
        data-slot={tab.slot} disabled={uploading} onClick={() => { select(tab.slot); setError(undefined) }}>
        {t(tab.labelKey)} <span>{slots[tab.slot]?.length ?? 0}</span>
      </button>)}
    </div>}
    <div className={css.slotList} data-compact={items.length > 0} data-media-slot={slot} role="group" aria-label={label}>
      {items.map((item, index) => {
        const source = item.source
        const upstream = source.type === 'node_output' ? nodes.find(node => node.id === source.nodeId) : undefined
        const id = source.type === 'media_object' ? source.mediaObjectId : output(upstream)
        const edge = edges.find(entry => entry.kind === 'media' && entry.targetSlotItemId === item.id)
        const removable = !disabled && (source.type === 'media_object' || Boolean(edge && disconnect))
        const remove = () => {
          if (!removable) return
          if (source.type === 'node_output') {
            if (edge) void disconnect?.(edge.id)
          } else save(items.filter(entry => entry.id !== item.id))
        }
        return <div className={css.slotItem} key={item.id} draggable={removable || (!disabled && items.length > 1)}
          title={upstream?.data.title ?? t('reorderMedia')}
          onDragStart={event => {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData(SLOT_DRAG_TYPE, item.id)
          }}
          onDragEnd={event => {
            if (event.dataTransfer.dropEffect === 'move' && outsideSlot(event.currentTarget, event.clientX, event.clientY)) remove()
          }}
          onDrop={event => {
            const from = items.findIndex(entry => entry.id === event.dataTransfer.getData(SLOT_DRAG_TYPE))
            if (disabled || from < 0 || from === index) return
            event.preventDefault()
            const next = [...items]
            next.splice(index, 0, ...next.splice(from, 1))
            save(next)
          }}>
          {id && kind !== 'audio' ? <img src={urlFor(id, kind === 'video' ? 'poster' : 'thumb')} draggable={false} alt={label} />
            : <span>{upstream?.data.title ?? label}</span>}
          {items.length > 1 && <b>{index + 1}</b>}
          <button type="button" aria-label={t('remove')} title={t('remove')} disabled={!removable}
            onClick={remove}><IconCloseOutlineRegular size={12} /></button>
        </div>
      })}
      {(!full || !items.length) && <>
        <input hidden type="file" ref={picker} accept={kind + '/*'} disabled={disabled || full}
          onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void upload(file)
          }} />
        <div className={css.slotButtons}>
          <button className={css.addSlot} type="button" disabled={disabled || full} onClick={() => picker.current?.click()}>
            <IconPlusOutlineRegular size={18} />{t('upload')}
          </button>
          <button className={css.addSlot} type="button" disabled={disabled || full || loading} onClick={() => { void pick() }}>
            <IconFolderOpenOutlineRegular size={18} />{t('assetPicker')}
          </button>
        </div>
      </>}
    </div>
    <dialog className={css.assetPicker} ref={dialog} aria-label={t('assetPicker')} onClick={event => {
      if (event.target === event.currentTarget) dialog.current?.close()
    }}>
      <header>{t('assetPicker')}<button type="button" onClick={() => dialog.current?.close()} aria-label={t('close')}><IconCloseOutlineRegular size={16} /></button></header>
      {loading && <progress />}
      {!loading && !choices?.length && !error && <p>{t('noAssets')}</p>}
      {error && <p role="alert">{error}</p>}
      <div>{choices?.map(choice => <button type="button" key={choice.id} onClick={() => {
        add(choice.id)
        dialog.current?.close()
      }}>
        {kind !== 'audio' && <img src={urlFor(choice.id, kind === 'video' ? 'poster' : 'thumb')} alt="" />}
        {choice.title}
      </button>)}</div>
    </dialog>
  </div>
  return { invalid, uploading, content, handlers, error }
}
