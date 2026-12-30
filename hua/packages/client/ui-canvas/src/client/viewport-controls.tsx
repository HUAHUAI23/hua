import { CloseButton } from '@hua/ui-kit/client'
import { useCallback, useRef, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import css from './surface.module.css'

const icons = {
  miniMap: 'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2ZM9 3v16M15 5v16',
  zoomOut: 'M5 12h14',
  zoomIn: 'M5 12h14M12 5v14',
  fit: 'M4 14v6h6M4 20l6-6M14 4h6v6M20 4l-6 6',
  shortcuts: 'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM6 9h.1M10 9h.1M14 9h.1M18 9h.1M6 12h.1M10 12h.1M14 12h.1M18 12h.1M8 15h8',
}

interface Controls {
  children?: ReactNode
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
export function ViewportControls({ children, t, zoom, mapOpen, toggleMap, zoomIn, zoomOut, zoomTo, fit, focusPane }: Controls) {
  const guide = useRef<HTMLDialogElement>(null)
  const closeDialog = useCallback(() => { guide.current?.close() }, [])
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
          { action: t('keyboard_guide_select_all'), keys: [cmd, 'A'] },
          { action: t('keyboard_guide_select_clear'), keys: ['Esc'], text: t('keyboard_guide_select_clear_how') },
        ],
        title: t('keyboard_guide_group_select'),
      },
    ],
    [
      {
        rows: [
          { action: t('keyboard_guide_edit_undo'), keys: [cmd, 'Z'] },
          { action: t('keyboard_guide_edit_redo'), keys: [cmd, '⇧', 'Z'] },
          { action: t('copyNodes'), keys: [cmd, 'C'] },
          { action: t('pasteNodes'), keys: [cmd, 'V'] },
          { action: t('duplicateNodes'), keys: [cmd, 'D'] },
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
  function action(key: keyof typeof icons, run: () => void) {
    return <button type="button" aria-label={t(key)} title={t(key)}
      aria-pressed={key === 'miniMap' ? mapOpen : undefined}
      onClick={() => { run(); if (key !== 'shortcuts') focusPane() }}>
      <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d={icons[key]} /></svg>
    </button>
  }
  return <div className={css.controls} data-canvas-toolbar onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setEditing(false)
  }}>
    {children}
    {action('miniMap', toggleMap)}
    <span className={css.divider} />
    {action('zoomOut', zoomOut)}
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
        aria-pressed={percent === value} onClick={() => { apply(value) }}>{value}%{percent === value && <span aria-hidden="true">✓</span>}</button>)}
    </div>}
    {action('zoomIn', zoomIn)}
    {action('fit', fit)}
    <span className={css.divider} />
    {action('shortcuts', () => guide.current?.showModal())}
    <dialog ref={guide} className={css.guide} aria-label={t('keyboard_guide_title')}
      aria-description={t('keyboard_guide_subtitle')} onClose={focusPane}>
      <header><strong>{t('keyboard_guide_title')}</strong><CloseButton label={t('close')} onClick={closeDialog} /></header>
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
