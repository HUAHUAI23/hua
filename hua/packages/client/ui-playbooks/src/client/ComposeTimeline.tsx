/** 视频、配乐、字幕共用一条时间轴。 */
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import type { ComposeDraft, ComposeIssue } from '@hua/compose/types'
import type { TranslateFn } from './locales.ts'
import { issueText, layoutClips, mediaUrl, seconds, trim, type Clip, type Selection } from './composeTime.ts'
import css from './compose.module.css'
import styles from './playbooks.module.css'

interface Props {
  draft: ComposeDraft
  selected: Selection
  select: (selection: Selection) => void
  edit: (draft: ComposeDraft) => void
  move: (from: number, to: number) => void
  source: (clip: Clip) => { title: string; duration: number }
  issues: readonly ComposeIssue[]
  disabled: boolean
  t: TranslateFn
}

interface Gesture {
  x: number
  msPerPixel: number
  original: Clip
}

/** @returns 可横向滚动的片段条和两条带时间范围的附加轨道。 */
export function ComposeTimeline({ draft, selected, select, edit, move, source, issues, disabled, t }: Props) {
  const viewport = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const area = viewport.current
    const item = area?.querySelector('[aria-pressed="true"]')
    if (!area || !item) return
    const box = item.getBoundingClientRect()
    const bounds = area.getBoundingClientRect()
    const left = area.querySelector('[data-legend]')?.getBoundingClientRect().width ?? 0
    if (box.left < bounds.left + left) area.scrollLeft += box.left - bounds.left - left
    else if (box.right > bounds.right) area.scrollLeft += box.right - bounds.right
  }, [selected])
  const gesture = useRef<Gesture | null>(null)
  const dragged = useRef<number | null>(null)
  const [target, setTarget] = useState<number>()
  const { clips, tracks, captions } = draft
  const placed = layoutClips(clips)
  const total = placed.at(-1)?.end ?? 0
  if (!total) return null
  // 各轨道保持同一比例。长时间轴可压缩标题，但最短片段仍要容纳两端手柄和中间的拖动区。
  const ratio = total / Math.min(...placed.map(({ span }) => span))
  const preferredWidth = Math.min(16000, 148 * ratio)
  const minWidth = Math.max(96 * ratio, preferredWidth)
  const tickLimit = Math.max(8, preferredWidth / 96)
  const interval = [100, 200, 500, 1000, 2000, 5000, 10000, 30000, 60000].find(step => total / step <= tickLimit)
    ?? Math.ceil(total / 8)
  const range = (start: number, span: number) => ({
    left: `${Math.max(0, start || 0) / total * 100}%`,
    width: `${Math.max(0, span || 0) / total * 100}%`,
  })
  const active = (section: Selection['section'], index: number) => selected.section === section && selected.index === index
  const error = (section: Selection['section'], index: number) => {
    const issue = issues.find(item => item.section === section && item.index === index)
    return issue && issueText(issue, t)
  }
  function handle(index: number, clip: Clip, span: number, edge: 'inMs' | 'outMs') {
    const apply = (original: Clip, delta: number) => {
      const value = trim(original, edge, delta, source(original).duration)
      if (value !== clip[edge]) edit({ ...draft, clips: clips.with(index, { ...clip, [edge]: value }) })
    }
    const begin = (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || !event.isPrimary || disabled) return
      select({ section: 'clips', index })
      const element = event.currentTarget
      const group = element.parentElement
      if (!group) return
      element.setPointerCapture(event.pointerId)
      // 固定按下时的比例，避免裁剪改变总时长后指针漂移。
      gesture.current = { x: event.clientX, original: clip,
        msPerPixel: span / group.getBoundingClientRect().width }
    }
    const label = t(edge === 'inMs' ? 'composeTrimStart' : 'composeTrimEnd')
    return <button className={css.trim} data-edge={edge} type="button" title={label} aria-label={label}
      disabled={!Number.isFinite(clip.inMs + clip.outMs)} onPointerDown={begin}
      onPointerMove={event => {
        const start = gesture.current
        if (start && event.currentTarget.hasPointerCapture(event.pointerId)) {
          apply(start.original, (event.clientX - start.x) * start.msPerPixel)
        }
      }} onLostPointerCapture={() => { gesture.current = null }}
      onPointerCancel={() => {
        if (gesture.current) edit({ ...draft, clips: clips.with(index, gesture.current.original) })
      }}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        select({ section: 'clips', index })
        apply(clip, event.key === 'ArrowLeft' ? -100 : 100)
      }} />
  }

  function lane(section: 'tracks' | 'captions', name: string) {
    const ends: number[] = []
    const bars = draft[section].map((row, index) => {
      const start = 'atMs' in row ? row.atMs : row.startMs
      const end = 'atMs' in row ? start + row.outMs - row.inMs : row.endMs
      const label = ('text' in row && row.text) || name + ' ' + String(index + 1)
      const text = label + ' · ' + seconds(start, t) + ' – ' + seconds(end, t)
      const free = ends.findIndex(last => last <= start)
      const level = free < 0 ? ends.length : free
      ends[level] = end
      const message = error(section, index)
      return <button type="button" key={index} className={css.bar} aria-pressed={active(section, index)}
        aria-invalid={!!message} title={message ?? text} aria-label={text}
        style={{ ...range(start, end - start), top: level * 34 }} onClick={() => { select({ section, index }) }}>
        {message && '⚠ '}{text}
      </button>
    })
    return <div className={css.lane} style={{ height: Math.max(1, ends.length) * 34 }}>{bars}</div>
  }

  const add = (section: 'tracks' | 'captions') => {
    select({ section, index: draft[section].length })
    if (section === 'tracks') {
      edit({ ...draft, tracks: [...tracks, { mediaId: '', inMs: 0, outMs: 1000, atMs: 0, gain: 1 }] })
    } else {
      const startMs = captions.at(-1)?.endMs ?? 0
      edit({ ...draft, captions: [...captions, { startMs, endMs: startMs + 1000, text: '' }] })
    }
  }
  return <div className={css.viewport} ref={viewport}>
    <div className={css.timeline} style={{ minWidth: minWidth + 86 }}>
      <div className={css.ruler} aria-hidden="true">
        {Array.from({ length: Math.ceil(total / interval) }, (_, i) => i * interval).map(ms =>
          <span key={ms} style={{ left: `${ms / total * 100}%` }}>{seconds(ms, t)}</span>)}
      </div>
      <div className={css.legend} data-legend>{t('composeClip')}</div>
      <div className={css.strip}>
        {placed.map(({ clip, start, span, incoming }, index) => {
          const outgoing = placed[index + 1]?.incoming ?? 0
          const inset = (overlap: number) => `max(18px, ${overlap / span * 100}% + 10px)`
          const { title } = source(clip)
          const message = error('clips', index)
          const selectedClip = active('clips', index)
          const left = active('clips', index - 1) ? incoming : 0
          const right = selectedClip ? 0 : outgoing
          return <div className={css.segment} key={index} style={range(start, span)} data-active={selectedClip}
            role="group" aria-label={t('composeClip') + ' ' + String(index + 1)} data-target={target === index}
            aria-invalid={!!message} title={message ?? title}
            onDragOver={event => {
              if (dragged.current === null || disabled) return
              event.preventDefault()
              setTarget(index)
            }} onDrop={event => {
              event.preventDefault()
              if (dragged.current !== null && !disabled) move(dragged.current, index)
              setTarget(undefined)
              dragged.current = null
            }}>
            {!disabled && handle(index, clip, span, 'inMs')}
            <button type="button" className={css.clip} draggable={!disabled} aria-pressed={selectedClip}
              onClick={() => { select({ section: 'clips', index }) }}
              onDragStart={event => {
                dragged.current = index
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', title)
              }} onDragEnd={() => { dragged.current = null; setTarget(undefined) }}
              onKeyDown={event => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                const to = index + (event.key === 'ArrowLeft' ? -1 : 1)
                if (!clips[to]) return
                move(index, to)
                const group = event.currentTarget.parentElement
                if (!group) return
                const next = to < index ? group.previousElementSibling : group.nextElementSibling
                next?.querySelector<HTMLButtonElement>('[aria-pressed]')?.focus()
              }}>
              <img src={mediaUrl(clip.mediaId, true)} draggable={false} alt="" />
              <span style={{ paddingLeft: inset(left), paddingRight: inset(right) }}>
                <strong>{title}</strong>{seconds(clip.outMs - clip.inMs, t)}
              </span>
            </button>
            {!disabled && handle(index, clip, span, 'outMs')}
            {message && <span role="alert" className={css.badge}>{message}</span>}
          </div>
        })}
      </div>
      <button type="button" className={styles.inlineButton} onClick={() => { add('tracks') }}>+ {t('composeTrack')}</button>
      {lane('tracks', t('composeTrack'))}
      <button type="button" className={styles.inlineButton} onClick={() => { add('captions') }}>+ {t('composeCaption')}</button>
      {lane('captions', t('composeCaption'))}
    </div>
  </div>
}
