import { useRef, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './surface.module.css'

interface Controls {
  t: PropsLocale<'huaFlow'>['t']
  zoom: number
  mapOpen: boolean
  toggleMap: () => void
  zoomIn: () => void
  zoomOut: () => void
  zoomTo: (value: number) => void
  fit: () => void
  focusPane: () => void
}

/** Viewport actions return keyboard focus to the canvas after use. */
export function ViewportControls({ t, zoom, mapOpen, toggleMap, zoomIn, zoomOut, zoomTo, fit, focusPane }: Controls) {
  const guide = useRef<HTMLDialogElement>(null)
  const [editing, setEditing] = useState(false)
  const percent = Math.round(zoom * 100)
  const cmd = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl'
  const shortcuts = [
    [t('zoomIn'), cmd + ' +'], [t('zoomOut'), cmd + ' −'], [t('fit'), 'Shift + F'],
    [t('pan'), 'Space + ' + t('drag')], [t('boxSelect'), t('dragBlank')],
    [t('selectAllNodes'), cmd + ' A'], [t('deleteNodes'), 'Delete / Backspace'], [t('undoRemoval'), cmd + ' Z'],
  ]
  function apply(value: number) {
    if (Number.isFinite(value)) zoomTo(Math.max(10, Math.min(300, value)) / 100)
    setEditing(false)
    focusPane()
  }
  return <div className={css.controls} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setEditing(false)
  }}>
    <button type="button" aria-pressed={mapOpen} onClick={() => { toggleMap(); focusPane() }}>{t('miniMap')}</button>
    <button type="button" aria-label={t('zoomOut')} onClick={() => { zoomOut(); focusPane() }}>−</button>
    <button type="button" aria-label={t('zoomPercent')} aria-expanded={editing}
      onClick={() => { setEditing(!editing) }}>{percent}%</button>
    {editing && <div className={css.zoomMenu} onKeyDown={event => {
      if (event.key === 'Escape') { setEditing(false); focusPane() }
    }}>
      <label><input autoFocus type="number" min={10} max={300} defaultValue={percent}
        aria-label={t('zoomPercent')} onFocus={event => { event.currentTarget.select() }}
        onKeyDown={event => {
          if (event.key === 'Enter') apply(event.currentTarget.valueAsNumber)
        }} /> %</label>
      {[10, 25, 50, 100, 200].map(value => <button key={value} type="button"
        aria-pressed={percent === value} onClick={() => { apply(value) }}>{value}%</button>)}
    </div>}
    <button type="button" aria-label={t('zoomIn')} onClick={() => { zoomIn(); focusPane() }}>+</button>
    <button type="button" onClick={() => { fit(); focusPane() }}>{t('fit')}</button>
    <button type="button" onClick={() => guide.current?.showModal()}>{t('shortcuts')}</button>
    <dialog ref={guide} className={css.guide} aria-label={t('shortcuts')} onClose={focusPane}>
      <header><strong>{t('shortcuts')}</strong><button type="button" aria-label={t('close')} onClick={() => guide.current?.close()}>×</button></header>
      {shortcuts.map(([action, keys]) => <div key={action}><span>{action}</span><kbd>{keys}</kbd></div>)}
    </dialog>
  </div>
}
