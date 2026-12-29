/** 单次手势只写一条历史。所有坐标均基于定向后的原图，缩放预览不影响输出。 */
import { annotationColors, annotationGeometry, ImageMarksSchema, type ImageAnnotation, type ImageMark } from '@hua/contracts'
import { Button, Dialog, Notice } from '@hua/ui-kit/client'
import type { CanvasId } from '@hua/ids'
import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import type { ImageCropDialogProps, ImageCropTarget } from './image-crop-dialog.tsx'
import type { CanvasGenerationBridge } from './surface.tsx'
import type { CanvasNodeReferenceRequest } from './sync.ts'
import css from './image-crop.module.css'

const tools = ['select', 'pen', 'ellipse', 'box', 'arrow', 'text'] as const
type Tool = typeof tools[number]
type Point = ImageMark['points'][number]
const labels = {
  select: 'markSelect', pen: 'markPen', ellipse: 'markEllipse', box: 'markBox', arrow: 'markArrow', text: 'markText',
} as const
const colors = ['markRed', 'markYellow', 'markGreen', 'markBlue', 'markWhite', 'markBlack'] as const
const sizes = ['markThin', 'markMedium', 'markBold'] as const
const clamp = (n: number) => Math.min(1, Math.max(0, n))

function move(mark: ImageMark, dx: number, dy: number) {
  for (const p of mark.points) {
    dx = Math.min(1 - p.x, Math.max(-p.x, dx))
    dy = Math.min(1 - p.y, Math.max(-p.y, dy))
  }
  return { ...mark, points: mark.points.map(p => ({ x: clamp(p.x + dx), y: clamp(p.y + dy) })) }
}

function position(event: PointerEvent<SVGSVGElement>) {
  const rect = event.currentTarget.getBoundingClientRect()
  return { x: clamp((event.clientX - rect.left) / rect.width), y: clamp((event.clientY - rect.top) / rect.height) }
}

type Props = Pick<ImageCropDialogProps, 'urlFor' | 't' | 'onClose'> & {
  canvasId: CanvasId
  target: ImageCropTarget & { annotation?: ImageAnnotation | undefined }
  onSave: NonNullable<CanvasGenerationBridge['annotateImage']>
  onReference?: ((request: CanvasNodeReferenceRequest) => Promise<{ ok: boolean }>) | undefined
}

/** @param props - Captured source version and authenticated actions. @returns Local image editor. */
export function ImageAnnotationDialog({ target, canvasId, urlFor, onSave, onClose, onReference, t }: Props) {
  const [initial] = useState(target.annotation?.marks ?? [])
  const [past, setPast] = useState<ImageMark[][]>([])
  const [future, setFuture] = useState<ImageMark[][]>([])
  const [marks, setMarks] = useState(initial)
  // Empty text belongs to the input only. Neither gestures nor undo should ever see an invalid mark.
  const [placeholder, setPlaceholder] = useState<{ index: number; item: ImageMark }>()
  const [selected, setSelected] = useState(-1)
  const [tool, setTool] = useState<Tool>(initial.length ? 'select' : 'pen')
  const [color, setColor] = useState<ImageMark['color']>(annotationColors[0])
  const [size, setSize] = useState(2)
  const [bounds, setBounds] = useState({ width: 0, height: 0 })
  const [saving, setSaving] = useState(false)
  const [handoff, setHandoff] = useState(false)
  const [error, setError] = useState<'previewFailed' | 'markFailed' | 'markReferenceFailed' | 'markLimit'>()
  const [saved, setSaved] = useState<Awaited<ReturnType<Props['onSave']>>>()
  const text = useRef<HTMLInputElement>(null)
  const drawing = useRef<{ id: number; start: Point; before: ImageMark[]; index: number; moving: boolean } | undefined>(undefined)
  const busy = useRef(false)
  const active = placeholder?.item ?? marks[selected]
  const { width, height } = bounds
  const original = target.annotation?.original ?? target.mediaId
  const valid = ImageMarksSchema.safeParse(marks).success
  const dirty = !saved && JSON.stringify(marks) !== JSON.stringify(initial)

  function commit(next: ImageMark[], before = marks) {
    if (JSON.stringify(before) !== JSON.stringify(next)) {
      setPast([...past.slice(-99), before])
      setFuture([])
    }
    setMarks(next)
  }

  const history = useCallback((redo: boolean) => {
    const list = redo ? future : past
    const next = list.at(-1)
    if (!next || drawing.current) return
    setPast(redo ? [...past, marks] : past.slice(0, -1))
    setFuture(redo ? future.slice(0, -1) : [...future, marks])
    setMarks(next)
    setPlaceholder(undefined)
    setSelected(-1)
  }, [past, future, marks])
  const undo = useCallback(() => { history(false) }, [history])
  const redo = useCallback(() => { history(true) }, [history])

  function select(index: number) {
    setPlaceholder(undefined)
    const item = marks[index]
    if (item) {
      setColor(item.color)
      setSize(item.size)
    }
    setSelected(index)
  }

  function update(patch: Partial<ImageMark>) {
    if (placeholder) setPlaceholder({ ...placeholder, item: { ...placeholder.item, ...patch } })
    else if (active) commit(marks.with(selected, { ...active, ...patch }))
  }

  function editText(value: string) {
    if (!active) return
    const item = { ...active, text: value }
    const index = placeholder?.index ?? selected
    if (!value.trim()) {
      if (!placeholder) commit(marks.toSpliced(index, 1))
      setSelected(-1)
      setPlaceholder({ index, item })
    } else if (placeholder) {
      commit(marks.toSpliced(index, 0, item))
      setPlaceholder(undefined)
      setSelected(index)
    } else {
      update({ text: value })
    }
  }

  const remove = useCallback(() => {
    if (placeholder) {
      setPlaceholder(undefined)
      return
    }
    if (!active) return
    setPast([...past.slice(-99), marks])
    setFuture([])
    setMarks(marks.filter((_, i) => i !== selected))
    setSelected(-1)
  }, [active, past, marks, selected, placeholder])

  function add(start: Point, end: Point) {
    if (tool === 'select') return marks
    const item: ImageMark = { kind: tool, color, size, points: [start, end] }
    return [...marks, tool === 'text' ? { ...item, points: [start], text: '' } : item]
  }

  function insert(next: ImageMark[]) {
    if (next.length > 128) {
      setError('markLimit')
      return
    }
    const item = next.at(-1)
    if (item?.kind === 'text') {
      setSelected(-1)
      setPlaceholder({ index: marks.length, item })
      requestAnimationFrame(() => { text.current?.focus() })
      return
    }
    commit(next)
    setSelected(next.length - 1)
  }

  function startDrag(event: PointerEvent<SVGSVGElement>) {
    if (event.button !== 0 || drawing.current || saving || saved) return
    event.preventDefault()
    event.currentTarget.focus()
    const start = position(event)
    const moving = tool === 'select'
    const hit = event.target instanceof Element && event.target.closest('[data-mark]')
    const index = moving ? hit ? Number(hit.getAttribute('data-mark')) : -1 : marks.length
    select(index)
    if (index < 0) return
    if (tool === 'text') {
      insert(add(start, start))
      return
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    drawing.current = { id: event.pointerId, before: marks, start, index, moving }
    if (!moving) setMarks(add(start, start))
  }

  function drag(event: PointerEvent<SVGSVGElement>, finish = false) {
    const gesture = drawing.current
    if (!gesture || gesture.id !== event.pointerId) return
    const { start, before, moving, index } = gesture
    const end = position(event)
    const item = moving ? before[index] : marks[index]
    if (!item) return
    const next = marks.with(index, moving
      ? move(item, end.x - start.x, end.y - start.y)
      : { ...item, points: item.kind === 'pen' ? [...item.points, end] : [start, end] })
    if (!finish) {
      setMarks(next)
      return
    }
    drawing.current = undefined
    if (ImageMarksSchema.safeParse(next).success) {
      commit(next, before)
      setError(undefined)
    } else {
      setMarks(before)
      select(-1)
      if (next.length > 128 || item.points.length > 4095 || next.reduce((n, m) => n + m.points.length, 0) > 16384) setError('markLimit')
    }
  }

  function keys(event: KeyboardEvent<SVGSVGElement>) {
    if (drawing.current || saving || saved) return
    const step = event.shiftKey ? 10 : 1
    const { key } = event
    if ((event.metaKey || event.ctrlKey) && key.toLowerCase() === 'z') history(event.shiftKey)
    else if (key === 'Delete' || key === 'Backspace') remove()
    else if (key === 'Enter' && tool !== 'select') insert(add({ x: 0.35, y: 0.35 }, { x: 0.65, y: 0.65 }))
    else if (key === 'Enter' && marks.length) select((selected + 1) % marks.length)
    else if (active && key.startsWith('Arrow')) {
      const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0
      const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0
      update(move(active, dx / width, dy / height))
    } else return
    event.preventDefault()
    event.stopPropagation()
  }

  const save = useCallback(async () => {
    if (busy.current || drawing.current || !valid) return
    busy.current = true
    setSaving(true)
    let result = saved
    try {
      result ??= await onSave({ canvasId, nodeId: target.nodeId, sourceMediaId: target.mediaId, marks })
      setSaved(result)
      if (handoff && onReference) {
        const nodes = [result.sourceMediaId, result.mediaId].map((id, index) => {
          const label = t(index ? 'markGuide' : 'markBase')
          const ref = '@[' + label + '](media:' + id + ')'
          return { nodeId: target.nodeId, title: label, reference: { source: 'canvasImage', label, ref, clipboardText: ref } }
        })
        const prompt = [t('markPrompt'), ...marks.flatMap(item => item.text?.trim() ? [item.text] : [])].join('\n')
        const response = await onReference({ canvasId, nodes, annotation: {
          prompt, visionModels: result.visionModels, warning: t('markNoVision'),
        } })
        if (!response.ok) {
          setError('markReferenceFailed')
          return
        }
      }
      onClose()
    } catch {
      setError(result ? 'markReferenceFailed' : 'markFailed')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }, [valid, saved, onSave, canvasId, target, marks, handoff, onReference, t, onClose])
  const submit = useCallback(() => { void save() }, [save])

  return <Dialog title={t('annotateImage')} description={target.title} size="lg" t={t}
    busy={saving} dirty={dirty} onClose={onClose} testId="canvas-annotation-dialog"
    footer={<>
      <span className={css.footerHint}>{t('markHint')}</span>
      {onReference && <label className={css.handoff}>
        <input type="checkbox" checked={handoff} disabled={saving || !!saved} onChange={e => { setHandoff(e.target.checked) }} />
        {t('markHandoff')}
      </label>}
      <Button variant="primary" disabled={!valid || saving || (!dirty && !handoff)} onClick={submit}>
        {t(saved ? 'markRetry' : 'markSave')}
      </Button>
    </>}>
    <fieldset disabled={saving || !!saved} className={css.markEditor}>
      <div className={css.toolbar}>
        <div className={css.presets}>{tools.map(kind => <button key={kind} type="button"
          className={css.presetButton} aria-pressed={tool === kind} data-tool={kind}
          onClick={() => { setTool(kind); select(-1) }}>{t(labels[kind])}</button>)}</div>
        <div className={css.presets}>
          <Button disabled={!past.length} onClick={undo}>{t('markUndo')}</Button>
          <Button disabled={!future.length} onClick={redo}>{t('markRedo')}</Button>
          <Button disabled={!active} onClick={remove}>{t('markDelete')}</Button>
        </div>
      </div>
      <div className={css.stage}>
        <div className={css.imageBox} style={{ width: width ? `min(100%, ${424 * width / height}px)` : '100%' }}>
          <img className={css.markImage} draggable={false} src={urlFor(original, 'original')} alt={target.title}
            onLoad={e => { setBounds({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight }) }}
            onError={() => { setError('previewFailed') }} />
          {width > 0 && <svg className={css.overlay} viewBox={`0 0 ${width} ${height}`} tabIndex={0}
            aria-label={t('markCanvas')} data-select={tool === 'select'} onKeyDown={keys}
            onPointerDown={startDrag} onPointerMove={e => { drag(e) }} onPointerUp={e => { drag(e, true) }}
            onLostPointerCapture={() => {
              if (drawing.current) setMarks(drawing.current.before)
              drawing.current = undefined
            }}>
            {(placeholder ? [...marks, placeholder.item] : marks).map((item, index) => {
              const { path, x, y, fontSize, stroke } = annotationGeometry(item, width, height)
              return <g key={index} data-mark={index} fill="none" strokeLinecap="round" strokeLinejoin="round">
                {item.kind === 'text'
                  ? <text x={x} y={y} dominantBaseline="text-before-edge" fontSize={fontSize} fontFamily="Noto Sans CJK SC, sans-serif"
                      fill={item.color}>{item.text?.trim() ? item.text : t('markText')}</text>
                  : <>
                    <path d={path} stroke={item.color} strokeWidth={stroke} />
                    <path d={path} stroke="transparent" strokeWidth={stroke * 3} />
                  </>}
                {selected === index && <circle cx={x} cy={y} r={stroke * 1.5} fill={item.color} className={css.anchor} strokeWidth={stroke / 2} />}
              </g>
            })}
          </svg>}
        </div>
      </div>
      <div className={css.toolbar}>
        <div className={css.presets}>
          {colors.map((label, i) => {
            const value = annotationColors[i]
            return value && <button key={value} type="button" className={css.swatch}
            aria-label={t(label)} aria-pressed={value === color} onClick={() => { setColor(value); update({ color: value }) }}>
            <span style={{ backgroundColor: value }} />
          </button>
          })}
        </div>
        <div className={css.presets}>
          {sizes.map((label, i) => <button key={label} type="button" className={css.presetButton}
            aria-pressed={size === i + 1} onClick={() => { setSize(i + 1); update({ size: i + 1 }) }}>{t(label)}</button>)}
        </div>
        {active?.kind === 'text'
          ? <input ref={text} className={css.markText} value={active.text} maxLength={200} aria-label={t('markContent')}
              placeholder={t('markContent')} onChange={e => { editText(e.target.value) }}
              onBlur={() => { setPlaceholder(undefined) }} />
          : <span className={css.sourceDimensions}>{width > 0 ? t('cropOriginalDimensions', { width, height }) : t('cropLoadingImage')}</span>}
      </div>
    </fieldset>
    {error && <Notice tone="error">{t(error)}</Notice>}
  </Dialog>
}
