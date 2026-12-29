/** Capture active image versions for a collage and keep dependency changes visible. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react'
import { Button, Dialog, Notice } from '@hua/ui-kit/client'
import { collageImageName } from '@hua/canvas/types'
import type { CanvasNode } from '@hua/contracts'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type { CanvasCollageInput, CanvasCollageResult, CollageHistory, CollageSettings } from '../types.ts'
import { nodeMedia } from './node-asset.tsx'
import type { CanvasTranslate, CanvasMediaVariant } from './node-registry.ts'
import css from './image-collage.module.css'

interface Source { nodeId: NodeId; mediaId: MediaObjectId; title: string }
interface Target { sources: Source[]; skipped: number; settings: CollageSettings }
type GetNode = (id: NodeId) => CanvasNode | undefined
type Subscribe = (id: NodeId, listener: () => void) => () => void
type History = (request: { canvasId: CanvasId; nodeId: NodeId }) => Promise<CollageHistory | null>
type Compose = (input: CanvasCollageInput) => Promise<CanvasCollageResult>
const defaults: CollageSettings = { layout: 'grid', gap: 16, background: 'transparent', showNames: false }

function images(ids: readonly NodeId[], get: GetNode): Source[] {
  return ids.flatMap(nodeId => {
    const node = get(nodeId)
    if (!node) return []
    const media = nodeMedia(node)
    return media?.kind === 'image' && media.mediaId ? [{ nodeId, mediaId: media.mediaId, title: collageImageName(node.data) }] : []
  })
}

/** Subscribe to just the selected nodes and, for a collage, its original sources. */
export function useCollage(
  canvasId: CanvasId, ids: readonly NodeId[], get: GetNode, subscribe: Subscribe,
  lookup: History | undefined, enabled: boolean,
) {
  const [target, setTarget] = useState<Target>()
  const [history, setHistory] = useState<CollageHistory | null>(null)
  const single = ids.length === 1 ? ids[0] : undefined
  const data = single ? get(single)?.data : undefined
  const mediaId = data?.nodeType === 'local_upload' && data.media?.kind === 'image' ? data.media.mediaObjectId : undefined
  useEffect(() => {
    setHistory(null)
    if (!single || !mediaId || !lookup || !enabled) return
    let current = true
    void lookup({ canvasId, nodeId: single }).then(value => {
      if (current) setHistory(value)
    }, () => { if (current) setHistory(null) })
    return () => { current = false }
  }, [canvasId, single, mediaId, enabled, lookup])
  const watched = history?.nodeIds ?? ids
  const listen = useCallback((listener: () => void) => {
    if (!enabled || watched.length < 2) return () => {}
    const stops = watched.map(id => subscribe(id, listener))
    return () => { for (const stop of stops) stop() }
  }, [enabled, watched, subscribe])
  const snapshot = useCallback(() => enabled && watched.length >= 2
    ? JSON.stringify(images(watched, get)) : '', [enabled, watched, get])
  useSyncExternalStore(listen, snapshot, snapshot)
  const sources = enabled && watched.length >= 2 ? images(watched, get) : []
  const changed = history && sources.length === history.nodeIds.length
    && sources.some((item, index) => item.mediaId !== history.sourceMediaIds[index])
  const skipped = watched.length - sources.length
  const open = () => {
    const { layout, gap, background, showNames } = history ?? defaults
    setTarget({ sources, skipped, settings: { layout, gap, background, showNames } })
  }
  return { target, open, close: () => { setTarget(undefined) }, skipped, changed, available: !history && sources.length >= 2 }
}

interface Props {
  canvasId: CanvasId
  target: Target
  compose: Compose
  close: () => void
  urlFor: (id: MediaObjectId, variant?: CanvasMediaVariant) => string
  t: CanvasTranslate
}

/** Edit reading order and layout while rendering only thumbnail images on the client. */
export function ImageCollageDialog({ canvasId, target, compose, close, urlFor, t }: Props) {
  const checkerId = useId()
  const [sources, setSources] = useState(target.sources)
  const [layout, setLayout] = useState(target.settings.layout)
  const [gapText, setGap] = useState(String(target.settings.gap))
  const [transparent, setTransparent] = useState(target.settings.background === 'transparent')
  const [color, setColor] = useState(transparent ? '#ffffff' : target.settings.background)
  const background = transparent ? 'transparent' : color
  const [showNames, setShowNames] = useState(target.settings.showNames)
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState(false)
  const [response, setResponse] = useState<{ request: CanvasCollageInput; result: CanvasCollageResult }>()
  const drag = useRef<number | null>(null)
  const pending = useRef(false)
  const gap = Number(gapText)
  const valid = gapText !== '' && Number.isInteger(gap) && gap >= 0 && gap <= 512
  const request = useMemo(() => ({
    canvasId, layout, gap, background, showNames,
    nodeIds: sources.map(item => item.nodeId), sourceMediaIds: sources.map(item => item.mediaId),
  }), [canvasId, layout, gap, background, showNames, sources])
  const result = valid && response?.request === request ? response.result : undefined
  const dirty = sources.some((item, index) => item !== target.sources[index]) || gapText !== String(target.settings.gap)
    || layout !== target.settings.layout || background !== target.settings.background || showNames !== target.settings.showNames
  useEffect(() => {
    setFailure(false)
    if (!valid) return
    let current = true
    const timer = setTimeout(() => {
      void compose({ ...request, preview: true }).then(value => {
        if (current) setResponse({ request, result: value })
      }, () => { if (current) setFailure(true) })
    }, 100)
    return () => { current = false; clearTimeout(timer) }
  }, [compose, request, valid])
  const chooseLayout = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const value = event.currentTarget.dataset.layout
    if (value === 'horizontal' || value === 'vertical' || value === 'grid') setLayout(value)
  }, [])
  const save = useCallback(async () => {
    if (pending.current || result?.status !== 'preview') return
    pending.current = true
    setSaving(true)
    setFailure(false)
    try {
      const value = await compose(request)
      if (value.status === 'created') close()
      else setResponse({ request, result: value })
    } catch {
      setFailure(true)
    } finally {
      pending.current = false
      setSaving(false)
    }
  }, [close, compose, request, result])
  const submit = useCallback(() => { void save() }, [save])
  const move = (from: number, to: number) => {
    const item = sources[from]
    if (!item || to < 0 || to >= sources.length || from === to || saving) return
    const list = sources.slice()
    list.splice(from, 1)
    list.splice(to, 0, item)
    setSources(list)
  }
  const plan = result?.status === 'preview' ? result.plan : undefined
  const warning = !valid ? t('collageInvalidGap') : failure ? t('collageFailed')
    : result?.status === 'count' ? t('collageCountLimit', { count: result.maxImages })
    : result?.status === 'size' ? t('collageSizeLimit', { edge: result.maxEdge, pixels: result.maxPixels }) : undefined
  const dimensions = plan ?? (result?.status === 'size' ? result : undefined)
  return <Dialog title={t('collage')} size="lg" t={t} testId="canvas-collage" busy={saving}
    dirty={dirty} onClose={close} onSubmit={submit}
    description={target.skipped ? t('collageSkipped', { count: target.skipped }) : t('collageOriginals')}
    footer={<>
      <output className={css.size} data-testid="collage-size" aria-live="polite">
        {dimensions && `${dimensions.width} × ${dimensions.height} px`}
      </output>
      <Button type="submit" variant="primary" disabled={!plan || saving} busy={saving}>{t('collageCreate')}</Button>
    </>}>
    <div className={css.layout}>
      <div className={css.preview}>
        {plan && <svg role="img" aria-label={t('collagePreview')} viewBox={`0 0 ${plan.width} ${plan.height}`}>
          {transparent && <defs>
            <pattern id={checkerId} patternUnits="userSpaceOnUse" width="2" height="2"
              patternTransform={`scale(${Math.max(plan.width, plan.height) / 60})`}>
              <rect width="2" height="2" fill="var(--dsw-alias-bg-layer-2)" />
              <path d="M0 0h1v1H0zM1 1h1v1H1z" fill="var(--dsw-alias-border-l3)" />
            </pattern>
          </defs>}
          <rect width="100%" height="100%" fill={transparent ? `url(#${checkerId})` : color} />
          {plan.tiles.map(({ left, top, width, height, caption }, index) => {
            const source = sources[index]
            return source && <g key={source.nodeId}>
              <image href={urlFor(source.mediaId, 'thumb')} x={left} y={top} width={width} height={height} />
              {caption && <text x={left + width / 2} y={top + height + 27} fontSize={20}
                textAnchor="middle" fill="black" stroke="white" strokeWidth={2} paintOrder="stroke">{caption}</text>}
            </g>
          })}
        </svg>}
        {!plan && !warning && <span role="status">{t('collageMeasuring')}</span>}
        {warning && <Notice tone="error">{warning}</Notice>}
      </div>
      <fieldset disabled={saving} className={css.settings}>
        <div role="group" aria-label={t('collageLayout')} className={css.layouts}>
          {(['horizontal', 'vertical', 'grid'] as const).map(value =>
            <Button key={value} aria-pressed={value === layout} variant="ghost" data-layout={value}
              data-modal-autofocus={value === target.settings.layout ? '' : undefined}
              onClick={chooseLayout}>{t(value === 'horizontal' ? 'collageRow' : value === 'vertical' ? 'collageColumn' : 'collageGrid')}</Button>)}
        </div>
        <label className={css.option}>{t('collageGap')}
          <input type="number" min="0" max="512" step="1" value={gapText} aria-invalid={!valid}
            onChange={event => { setGap(event.target.value) }} />
        </label>
        <div className={css.option}>
          <label><input type="checkbox" checked={transparent}
            onChange={event => { setTransparent(event.target.checked) }} />{t('collageTransparent')}</label>
          <input type="color" aria-label={t('collageColor')} value={color}
            onChange={event => { setColor(event.target.value); setTransparent(false) }} />
        </div>
        <label><input type="checkbox" checked={showNames}
          onChange={event => { setShowNames(event.target.checked) }} />{t('collageShowNames')}</label>
        {response && response.result.status !== 'count' && <>
          <span className={css.hint}>{t('collageOrder')}</span>
          <div className={css.list}>
            {sources.map(({ nodeId, mediaId, title }, i) =>
              <button key={nodeId} type="button" draggable data-collage-item={i} title={title}
                onDragStart={event => { drag.current = i; event.dataTransfer.setData('text/plain', String(i)) }}
                onDragEnd={() => { drag.current = null }}
                onDragOver={event => { if (drag.current !== null) event.preventDefault() }}
                onDrop={event => {
                  event.preventDefault()
                  event.stopPropagation()
                  if (drag.current !== null) move(drag.current, i)
                  drag.current = null
                }}
                onKeyDown={event => {
                  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
                  event.preventDefault()
                  event.stopPropagation()
                  move(i, i + (event.key === 'ArrowUp' ? -1 : 1))
                }}>
                <span>{i + 1}</span><img draggable={false} src={urlFor(mediaId, 'thumb')} alt="" /><span>{title}</span>
              </button>)}
          </div>
        </>}
      </fieldset>
    </div>
  </Dialog>
}
