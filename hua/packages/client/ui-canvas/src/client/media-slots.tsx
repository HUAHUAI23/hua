/** Media attachments for a single generation draft. Graph connections retain their Host-owned edge. */
import { CloseButton, useVideoPoster } from '@hua/ui-kit/client'
import { useCallback, useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { IconCloseOutlineRegular, IconFolderOpenOutlineRegular, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { imageAnnotation, uploadInput, LocalUploadMediaSchema, type CanvasNode, type MediaSlotItem, type MediaSlotName } from '@hua/contracts'
import { newSlotItemId, type MediaObjectId } from '@hua/ids'
import { CANVAS_UPLOAD_PATH, type ModelMediaCapabilities } from '../types.ts'
import { orderedSlotItems, supportedVideoModes, videoInputMode, type VideoFrameSlot, type VideoInputChange, type VideoInputMode } from '../video-input.ts'
import { mediaSlotsForNodeType, remainingMediaInputs, resolveModelCapabilities, sourceMediaKindOf, type SlotMediaKind } from './connection-policy.ts'
import { resolveContinuationPreview, videoSourceName } from './continuation.ts'
import type { CanvasComposerProps, MediaChoice } from './node-registry.ts'
import { resolveEffectiveMediaId } from './version-gallery-model.ts'
import css from './surface.module.css'

function TailFrame({ src, alt, name }: { src: string; alt: string; name: string }) {
  const frame = useVideoPoster(src)
  return frame.status === 'fallback' ? <span>{name}</span>
    : <img key={frame.key} src={src} draggable={false} alt={alt} onLoad={frame.onLoad} onError={frame.onError} />
}

type MediaData = Extract<CanvasNode['data'], { nodeType: 'image_generation' | 'video_generation' }>

const FRAME_SLOTS: readonly VideoFrameSlot[] = ['firstFrame', 'lastFrame']
const isFrameSlot = (slot: MediaSlotName): slot is VideoFrameSlot => slot === 'firstFrame' || slot === 'lastFrame'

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

function output(node?: CanvasNode) {
  if (node?.data.nodeType === 'local_upload') return uploadInput(node.data)
  if (node && 'mediaView' in node.data) {
    const view = node.data.mediaView
    return (!view.selected && view.versions.at(-1)?.annotation?.original) || resolveEffectiveMediaId(view)
  }
}

/** Keep inputs from a previous model visible so the user can remove them. */
export function useMediaSlots(
  props: CanvasComposerProps, data: MediaData | null, capabilities: ModelMediaCapabilities | undefined, busy: boolean,
) {
  const { t, edges = [], nodes = [], urlFor, disconnect, onChangeNode, onChangeVideoInput } = props
  const [selected, select] = useState<MediaSlotName>()
  const [localMode, setLocalMode] = useState<VideoInputMode>()
  const [localUpload, setLocalUpload] = useState(false)
  const uploading = props.setMediaUploading ? !!props.runtime?.uploadingMedia : localUpload
  const [error, setError] = useState<string>()
  const [picking, setPicking] = useState<MediaSlotName>()
  const [choices, setChoices] = useState<MediaChoice[]>()
  const [loading, setLoading] = useState(false)
  const pickers = useRef<Partial<Record<MediaSlotName, HTMLInputElement | null>>>({})
  const pickerRequest = useRef(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const closeDialog = useCallback(() => { dialog.current?.close() }, [])
  const active = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => { active.current?.abort() }, [])

  const slots = data?.mediaSlots ?? {}
  const type = props.node.data.nodeType
  const isVideo = type === 'video_generation'
  const continuation = edges.some(edge => edge.target === props.id && edge.kind === 'continuation')
  const allowed = mediaSlotsForNodeType(type, capabilities).filter(item => !continuation || item.slot !== 'firstFrame')
  const remaining = remainingMediaInputs(allowed, slots, capabilities, nodes, continuation)
  const current = useRef({ data, remaining })
  current.current = { data, remaining }
  const descriptors = mediaSlotsForNodeType(type)
  const visible = descriptors.filter(item => remaining.has(item.slot) || slots[item.slot]?.length)
  if (!data || (!visible.length && !continuation)) return { uploading, content: null, handlers: {} }

  const preferred = props.onPreferVideoMode ? props.preferredVideoMode : localMode
  const mode = isVideo ? videoInputMode(slots, continuation, capabilities, preferred) : undefined
  const tabs = mode === 'frames' ? [] : visible.filter(item => !isFrameSlot(item.slot))
  const tab = tabs.find(item => item.slot === selected) ?? tabs.find(item => slots[item.slot]?.length) ?? tabs[0]
  const others = mode === 'frames' ? descriptors.filter(item => !isFrameSlot(item.slot) && slots[item.slot]?.length) : []
  const supportsVideoReference = mediaSlotsForNodeType(type, capabilities).some(item => item.slot === 'referenceVideos')
  const frameOptions = FRAME_SLOTS.filter(slot => mediaSlotsForNodeType(type, capabilities).some(item => item.slot === slot))
  const disabled = busy || props.disabled || uploading || !onChangeNode
  const isFull = (slot: MediaSlotName) => (remaining.get(slot) ?? 0) <= 0
  const kindOf = (slot: MediaSlotName): SlotMediaKind => descriptors.find(item => item.slot === slot)?.kind ?? 'image'
  const labelOf = (slot: MediaSlotName) => {
    const key = descriptors.find(item => item.slot === slot)?.labelKey
    return key ? t(key) : slot
  }

  function save(slot: MediaSlotName, next: MediaSlotItem[]) {
    const latest = current.current.data
    if (!latest) return
    const { [slot]: _previous, ...rest } = latest.mediaSlots
    const mediaSlots: MediaData['mediaSlots'] = rest
    if (next.length) mediaSlots[slot] = next.map((item, order) => ({ ...item, order }))
    setError(undefined)
    onChangeNode?.({ ...latest, mediaSlots })
  }
  function add(slot: MediaSlotName, mediaObjectId: MediaObjectId, origin?: 'upload') {
    if (disabled || isFull(slot)) return
    const latest = current.current.data
    const existing = orderedSlotItems(latest?.mediaSlots[slot])
    if (!latest || latest.model !== data?.model || (current.current.remaining.get(slot) ?? 0) <= 0) {
      setError(t('connectionSlotLimit'))
      return
    }
    save(slot, [...existing, {
      id: newSlotItemId(), order: existing.length, required: true,
      source: { type: 'media_object', mediaObjectId, ...(origin === 'upload' && { uploaded: true }) },
    }])
  }
  async function upload(slot: MediaSlotName, file: File) {
    if (disabled || active.current) return
    const kind = kindOf(slot)
    if (isFull(slot) || !file.size || (file.type && !file.type.startsWith(kind + '/'))) {
      setError(t(isFull(slot) ? 'connectionSlotLimit' : 'mediaImportFailed'))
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
      if (!controller.signal.aborted) add(slot, media.mediaObjectId, 'upload')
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
  async function pick(slot: MediaSlotName) {
    setError(undefined)
    const request = ++pickerRequest.current
    setLoading(false)
    setPicking(slot)
    const kind = kindOf(slot)
    const available = new Map<MediaObjectId, MediaChoice>()
    for (const node of nodes) {
      if (node.id === props.id || sourceMediaKindOf(node) !== kind) continue
      const id = output(node)
      if (!id || available.get(id)?.annotated) continue
      available.set(id, { id, title: node.data.title, annotated: !!imageAnnotation(node.data, id) })
    }
    setChoices([...available.values()])
    dialog.current?.showModal()
    if (kind !== 'image' || !props.assets) return
    setLoading(true)
    try {
      const assets = await props.assets()
      if (request !== pickerRequest.current) return
      for (const asset of assets) {
        if (!available.get(asset.id)?.annotated) available.set(asset.id, asset)
      }
      setChoices([...available.values()])
    } catch {
      if (request === pickerRequest.current) setError(t('assetsFailed'))
    } finally {
      if (request === pickerRequest.current) setLoading(false)
    }
  }
  function changeUse(change: VideoInputChange) {
    setError(undefined)
    void onChangeVideoInput?.(change).catch(() => { setError(t('failed')) })
  }
  function setMode(next: VideoInputMode) {
    if (next === mode) return
    if (props.onPreferVideoMode) props.onPreferVideoMode(next)
    else setLocalMode(next)
    if (continuation || Object.values(slots).some(items => items.length)) changeUse({ kind: 'mode', mode: next })
  }
  /** Files dropped on the form fill the first free frame, or the open reference list. */
  function receive(file: File) {
    const slot = mode === 'frames'
      ? continuation || slots.firstFrame?.length ? 'lastFrame' : 'firstFrame'
      : tabs.find(item => file.type.startsWith(item.kind + '/') && item.kind !== tab?.kind)?.slot ?? tab?.slot
    if (slot) void upload(slot, file)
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
      receive(file)
    },
    onPaste(event) {
      const file = event.clipboardData.files[0]
      if (!file) return
      event.preventDefault()
      event.stopPropagation()
      receive(file)
    },
  }

  /** Lets one image become a frame or a reference, or a generated video open the shot. */
  function renderUse(slot: MediaSlotName, item: MediaSlotItem, upstream: CanvasNode | undefined): ReactNode {
    if (!isVideo || !onChangeVideoInput) return null
    if (slot === 'referenceVideos') {
      if (upstream?.data.nodeType !== 'video_generation' || !frameOptions.includes('firstFrame')
        || resolveModelCapabilities(upstream, props.models)?.supportsLastFrameOutput === false) return null
      return <button type="button" className={css.slotUse} disabled={disabled} data-action="use-continuation"
        title={t('useContinuationHint', { node: videoSourceName(upstream.id, nodes, t) })}
        onClick={() => { changeUse({ kind: 'continue', source: upstream.id }) }}>{t('useContinuation')}</button>
    }
    if (kindOf(slot) !== 'image') return null
    const options = [...new Set<MediaSlotName>([slot, ...frameOptions,
      ...(supportedVideoModes(capabilities).includes('references') ? ['referenceImages' as const] : [])])]
    if (options.length < 2) return null
    const menu = `media-use-${item.id}`
    return <>
      <button type="button" className={css.useTrigger} aria-label={t('mediaUse')} title={t('mediaUse')}
        disabled={disabled} popoverTarget={menu} data-action="media-use">
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
          <circle cx="3" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="13" cy="8" r="1.3" />
        </svg>
      </button>
      <div id={menu} popover="auto" className={css.useMenu} role="group" aria-label={t('mediaUse')}>
        {options.map(option => <button key={option} type="button" aria-pressed={option === slot} disabled={disabled}
          data-use={option} onClick={event => {
            const panel = event.currentTarget.parentElement
            if (panel && typeof panel.hidePopover === 'function') panel.hidePopover()
            if (option === slot) return
            if (option === 'referenceImages') changeUse({ kind: 'reference', itemId: item.id })
            else if (isFrameSlot(option)) changeUse({ kind: 'frame', slot: option, itemId: item.id })
          }}>{labelOf(option)}</button>)}
      </div>
    </>
  }

  function renderItems(slot: MediaSlotName): ReactNode {
    const items = orderedSlotItems(slots[slot])
    const kind = kindOf(slot)
    const label = labelOf(slot)
    return items.map((item, index) => {
      const source = item.source
      const upstream = source.type === 'node_output' ? nodes.find(node => node.id === source.nodeId) : undefined
      const id = source.type === 'media_object' ? source.mediaObjectId : output(upstream)
      const edge = edges.find(entry => entry.kind === 'media' && entry.targetSlotItemId === item.id)
      const removable = !disabled && (source.type === 'media_object' || Boolean(edge && disconnect))
      const remove = () => {
        if (!removable) return
        if (source.type === 'node_output') {
          if (edge) void disconnect?.(edge.id)
        } else save(slot, items.filter(entry => entry.id !== item.id))
      }
      return <div className={css.slotEntry} key={item.id}>
        <div className={css.slotItem} draggable={removable || (!disabled && items.length > 1)}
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
            save(slot, next)
          }}>
          {id && kind !== 'audio' ? <img src={urlFor(id, kind === 'video' ? 'poster' : 'thumb')} draggable={false} alt={label} />
            : <span>{upstream?.data.title ?? label}</span>}
          {items.length > 1 && <b>{index + 1}</b>}
          <button type="button" aria-label={t('remove')} title={t('remove')} disabled={!removable}
            onClick={remove}><IconCloseOutlineRegular size={12} /></button>
        </div>
        {renderUse(slot, item, upstream)}
      </div>
    })
  }

  function renderList(slot: MediaSlotName): ReactNode {
    const count = slots[slot]?.length ?? 0
    const full = isFull(slot)
    return <div className={css.slotList} data-compact={count > 0} data-media-slot={slot} role="group" aria-label={labelOf(slot)}>
      {renderItems(slot)}
      {(!full || !count) && <>
        <input hidden type="file" ref={element => { pickers.current[slot] = element }} accept={kindOf(slot) + '/*'} disabled={disabled || full}
          onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void upload(slot, file)
          }} />
        <div className={css.slotButtons}>
          <button className={css.addSlot} type="button" disabled={disabled || full} onClick={() => { pickers.current[slot]?.click() }}>
            <IconPlusOutlineRegular size={18} />{t('upload')}
          </button>
          <button className={css.addSlot} type="button" disabled={disabled || full || loading} onClick={() => { void pick(slot) }}>
            <IconFolderOpenOutlineRegular size={18} />{t('assetPicker')}
          </button>
        </div>
      </>}
    </div>
  }

  function renderContinuation(): ReactNode {
    const preview = resolveContinuationPreview(props.node, id => nodes.find(node => node.id === id), edges)
    if (!preview) return null
    const name = videoSourceName(preview.sourceNodeId, nodes, t)
    const label = t('continuationOf', { node: name })
    return <div className={css.slotList} data-compact data-media-slot="firstFrame" data-continuation-source={preview.sourceNodeId}
      role="group" aria-label={label}>
      <div className={css.slotEntry}>
        <div className={css.slotItem} title={label}>
          {preview.mediaId ? <TailFrame src={urlFor(preview.mediaId, 'tail_frame')} name={name} alt={t('continuationTailFrame')} />
            : <span>{name}</span>}
          <button type="button" aria-label={t('remove')} title={t('remove')} disabled={disabled || !disconnect}
            onClick={() => { void disconnect?.(preview.edgeId) }}><IconCloseOutlineRegular size={12} /></button>
        </div>
        <strong className={css.continuationName} title={label}>{label}</strong>
        {onChangeVideoInput && supportsVideoReference && <button type="button" className={css.slotUse} disabled={disabled}
          data-action="use-reference-video" onClick={() => { changeUse({ kind: 'uncontinue' }) }}>{t('useReferenceVideo')}</button>}
      </div>
    </div>
  }

  const modes = isVideo ? (['frames', 'references'] as const).filter(item =>
    item === mode || supportedVideoModes(capabilities).includes(item)) : []
  const frameSlots = mode === 'frames'
    ? FRAME_SLOTS.filter(slot => visible.some(item => item.slot === slot) || (slot === 'firstFrame' && continuation))
    : []
  const last = slots.lastFrame?.[0]
  const content = <div className={css.attachments}>
    {(modes.length > 0 || tabs.length > 1) && <div className={css.slotTabs}>
      {modes.length > 0 && <div className={css.modeTabs} role="group" aria-label={t('mediaUse')}>
        {modes.map(item => <button key={item} type="button" aria-pressed={item === mode} data-video-mode={item}
          disabled={disabled || (item !== mode && !supportedVideoModes(capabilities).includes(item))}
          onClick={() => { setMode(item) }}>
          {t(item === 'references' ? 'videoReferencesMode' : frameOptions.length === 1 ? 'slotFirstFrame' : 'videoFramesMode')}
        </button>)}
      </div>}
      {tabs.length > 1 && tabs.map(item => <button key={item.slot} type="button" aria-pressed={tab?.slot === item.slot}
        data-slot={item.slot} disabled={uploading} onClick={() => { select(item.slot); setError(undefined) }}>
        {t(item.labelKey)} <span>{slots[item.slot]?.length ?? 0}</span>
      </button>)}
    </div>}
    {mode === 'frames' ? <div className={css.frameSlots}>
      {frameSlots.map(slot => <div key={slot} className={css.frameSlot} data-frame-slot={slot}>
        <span>{labelOf(slot)}
          {slot === 'lastFrame' && slots.firstFrame?.length && last && onChangeVideoInput ? (
            <button type="button" className={css.swapFrames} disabled={disabled} aria-label={t('swapFrames')} title={t('swapFrames')}
              data-action="swap-frames" onClick={() => { changeUse({ kind: 'frame', slot: 'firstFrame', itemId: last.id }) }}>
              <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 8h17l-4-4M21 16H4l4 4" />
              </svg>
            </button>
          ) : null}
        </span>
        {slot === 'firstFrame' && continuation ? renderContinuation() : renderList(slot)}
      </div>)}
      {others.length > 0 && <div className={css.frameSlot} data-other-media>
        <span title={t('otherMediaHint')}>{t('otherMedia', { count: others.reduce((sum, item) => sum + (slots[item.slot]?.length ?? 0), 0) })}</span>
        <div className={css.slotList} data-compact role="group" aria-label={t('otherMediaHint')}>
          {others.map(item => <div key={item.slot} className={css.slotGroup} data-media-slot={item.slot}>{renderItems(item.slot)}</div>)}
        </div>
      </div>}
    </div> : tab && renderList(tab.slot)}
    <dialog className={css.assetPicker} ref={dialog} aria-label={t('assetPicker')} onClick={event => {
      if (event.target === event.currentTarget) dialog.current?.close()
    }}>
      <header>{t('assetPicker')}<CloseButton label={t('close')} onClick={closeDialog} /></header>
      {loading && <progress />}
      {!loading && !choices?.length && !error && <p>{t('noAssets')}</p>}
      {error && <p role="alert">{error}</p>}
      <div>{choices?.map(choice => <button type="button" key={choice.id} onClick={() => {
        if (!picking || (choice.annotated && !window.confirm(t('markWarning')))) return
        add(picking, choice.id)
        dialog.current?.close()
      }}>
        {picking && kindOf(picking) !== 'audio' && <img src={urlFor(choice.id, kindOf(picking) === 'video' ? 'poster' : 'thumb')} alt="" />}
        {choice.title}
      </button>)}</div>
    </dialog>
  </div>
  return { uploading, content, handlers, error }
}
