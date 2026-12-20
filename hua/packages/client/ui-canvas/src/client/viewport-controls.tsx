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
  const columns: Array<Array<{ title: string; rows: Array<{ action: string; keys?: string[]; text?: string }> }>> = [
    [
      {
        rows: [
          { action: t('keyboard_guide_move_pan_scroll'), text: t('keyboard_guide_move_pan_scroll_how') },
          { action: t('keyboard_guide_move_pan_drag'), text: t('keyboard_guide_move_pan_drag_how') },
          { action: t('keyboard_guide_move_pan_space'), keys: ['Space'], text: t('keyboard_guide_move_pan_space_how') },
          { action: t('keyboard_guide_move_zoom_scroll'), keys: [cmd], text: t('keyboard_guide_move_zoom_scroll_how') },
          { action: t('keyboard_guide_move_zoom_in'), keys: [cmd, '+'] },
          { action: t('keyboard_guide_move_zoom_out'), keys: [cmd, '−'] },
          { action: t('keyboard_guide_move_fit'), keys: ['⇧', 'F'] },
          { action: t('keyboard_guide_move_zoom_exact'), text: t('keyboard_guide_move_zoom_exact_how') },
        ],
        title: t('keyboard_guide_group_move'),
      },
      {
        rows: [
          { action: t('keyboard_guide_select_open'), text: t('keyboard_guide_select_open_how') },
          { action: t('keyboard_guide_select_box'), text: t('keyboard_guide_select_box_how') },
          { action: t('keyboard_guide_select_add_box'), keys: [cmd, '|', '⇧'], text: t('keyboard_guide_select_add_box_how') },
          { action: t('keyboard_guide_select_add_click'), keys: [cmd, '|', '⇧'], text: t('keyboard_guide_select_add_click_how') },
          { action: t('keyboard_guide_select_clear'), text: t('keyboard_guide_select_clear_how') },
        ],
        title: t('keyboard_guide_group_select'),
      },
    ],
    [
      {
        rows: [
          { action: t('keyboard_guide_edit_undo'), keys: [cmd, 'Z'] },
          { action: t('keyboard_guide_edit_redo'), keys: [cmd, '⇧', 'Z'] },
          { action: t('keyboard_guide_edit_delete'), keys: ['Backspace', '|', 'Delete'] },
          { action: t('keyboard_guide_edit_move'), text: t('keyboard_guide_edit_move_how') },
          { action: t('keyboard_guide_edit_connect'), text: t('keyboard_guide_edit_connect_how') },
          { action: t('keyboard_guide_edit_add'), text: t('keyboard_guide_edit_add_how') },
        ],
        title: t('keyboard_guide_group_edit'),
      },
      {
        rows: [
          { action: t('keyboard_guide_chat_send'), keys: ['Enter'] },
          { action: t('keyboard_guide_chat_newline'), keys: ['⇧', 'Enter'] },
          { action: t('keyboard_guide_chat_command'), keys: ['/'] },
          { action: t('keyboard_guide_chat_escape'), keys: ['Esc'] },
        ],
        title: t('keyboard_guide_group_chat'),
      },
    ],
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
    <dialog ref={guide} className={css.guide} aria-label={t('keyboard_guide_title')}
      aria-description={t('keyboard_guide_subtitle')} onClose={focusPane}>
      <header><strong>{t('keyboard_guide_title')}</strong><button type="button" aria-label={t('close')} onClick={() => guide.current?.close()}>×</button></header>
      <div className={css.guideBody}>
        <div className={css.columns}>
          {columns.map(column => <div key={column[0]?.title}>
            {column.map(group => <section key={group.title}>
              <h3>{group.title}</h3>
              <dl>{group.rows.map(row => <div key={row.action}>
                <dt>{row.action}</dt>
                <dd>{row.keys?.map(key => key === '|' ? <span key={key}>/</span> : <kbd key={key}>{key}</kbd>)}{row.text}</dd>
              </div>)}</dl>
            </section>)}
          </div>)}
        </div>
        <p>{t('keyboard_guide_note')}</p>
      </div>
    </dialog>
  </div>
}
