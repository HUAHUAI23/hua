/** Home gallery, with one preview request per visible canvas. */
import { type ReactNode, type ChangeEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from 'react'
import { IconEllipsisOutlineRegular, IconPlusOutlineRegular, Menu, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, ConfirmDeleteDialog, Field, FormDialog, TextInput } from '@hua/ui-kit/client'
import type { CanvasManagement, CanvasMeta } from '@hua/canvas/types'
import type { CanvasListValue, CanvasPreview } from '@hua/canvas-yjs/types'
import type { CanvasPanelInjected } from './panel.tsx'
import type { CanvasLocaleKey } from './locales.ts'
import css from './panel.module.css'

type Translate = (key: CanvasLocaleKey) => string
type Action = CanvasManagement['action']
interface GalleryProps {
  readonly children?: ReactNode
  readonly workspaces?: CanvasListValue['workspaces']
  readonly items: readonly CanvasMeta[]
  readonly actions: Pick<CanvasPanelInjected, 'previewCanvas' | 'manageCanvas'>
  readonly t: Translate
  readonly ready: boolean
  readonly creating: boolean
  readonly open: (item: CanvasMeta) => void
  readonly create: (example?: { title: string; text: string }) => void
  readonly reload: () => void
}

function Layout({ positions }: Pick<CanvasPreview, 'positions'>) {
  if (positions.length === 0) return null
  const xs = positions.map(point => point.x)
  const ys = positions.map(point => point.y)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  const width = Math.max(...xs) - left
  const height = Math.max(...ys) - top
  const scale = Math.min(164 / Math.max(1, width), 82 / Math.max(1, height), 0.18)
  return <svg viewBox="0 0 240 144" aria-hidden="true">
    {positions.map(({ x, y }, index) => <g key={index}
      transform={`translate(${102 + (x - left - width / 2) * scale} ${60 + (y - top - height / 2) * scale})`}>
      <rect width="36" height="24" rx="4" />
      <path d="M6 7h21M6 12h13" />
    </g>)}
  </svg>
}

function Preview({ data }: { readonly data: CanvasPreview | null | undefined }) {
  const [failed, setFailed] = useState<readonly string[]>([])
  const fallback = useCallback((event: React.SyntheticEvent<HTMLImageElement>) => {
    const id = event.currentTarget.dataset.id
    if (id) setFailed(previous => [...previous, id])
  }, [])
  const images = data?.images.filter(id => !failed.includes(id)) ?? []
  return <span aria-hidden="true" className={css.preview} data-images={images.length}>
    {images.length ? images.map(id => <img key={id} data-id={id} loading="lazy" alt=""
      src={'/hua/media/' + encodeURIComponent(id) + '?v=thumb&rev=1'} onError={fallback} />)
      : <Layout positions={data?.positions ?? []} />}
  </span>
}

function CanvasCard({ item, workspaces, actions, t, open, reload }: Pick<GalleryProps, 'workspaces' | 'actions' | 't' | 'open' | 'reload'> & { item: CanvasMeta }) {
  const ref = useRef<HTMLLIElement>(null)
  const [data, setData] = useState<CanvasPreview | null>()
  const [menu, setMenu] = useState(false)
  const [action, setAction] = useState<Action>()
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  useEffect(() => {
    let active = true
    const fetchPreview = () => {
      void actions.previewCanvas(item.id).then(value => {
        if (active) setData(value)
      }, () => {
        if (active) setData(null)
      })
    }
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer?.disconnect()
        fetchPreview()
      }
    })
    if (observer && ref.current) observer.observe(ref.current)
    else fetchPreview()
    return () => { active = false; observer?.disconnect() }
  }, [actions, item.id, item.updatedAt])
  const changeTitle = useCallback((event: ChangeEvent<HTMLInputElement>) => { setTitle(event.currentTarget.value) }, [])
  const toggle = useCallback(() => { setMenu(value => !value) }, [])
  const closeMenu = useCallback(() => { setMenu(false) }, [])
  const closeDialog = useCallback(() => { setAction(undefined) }, [])
  const select = useCallback((id: string) => {
    closeMenu()
    if (id !== 'rename' && id !== 'duplicate' && id !== 'delete') return
    setAction(id)
    setError(false)
    setTitle(id === 'duplicate' ? item.title.slice(0, 200 - t('copySuffix').length) + t('copySuffix') : item.title)
  }, [closeMenu, item.title, t])
  const submit = useCallback(() => {
    if (!action || busy) return
    setBusy(true)
    void actions.manageCanvas({ canvasId: item.id, action, title }).then(() => {
      setBusy(false)
      closeDialog()
      reload()
    }, () => {
      setBusy(false)
      setError(true)
    })
  }, [action, actions, busy, closeDialog, item.id, reload, title])
  const show = useCallback(() => { open(item) }, [item, open])
  const date = new Date(item.updatedAt)
  const dialog = { t, onClose: closeDialog, busy, error: error ? t('manageError') : undefined }
  const workspace = workspaces?.find(entry => entry.projectId === item.projectId)?.title
  return <li ref={ref} className={css.tile}>
    <Button variant="ghost" className={css.canvasCard} onClick={show} title={item.title}>
      <Preview data={data} />
      <span className={css.details}>
        <strong>{item.title}</strong>
        {workspace && <span>{workspace === 'default-workspace' ? t('defaultWorkspace') : workspace}</span>}
        <span>{data ? String(data.count) + t('nodes') : data === null ? t('noPreview') : '…'}</span>
        <time dateTime={date.toISOString()}>{t('updated')}{date.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}</time>
      </span>
    </Button>
    <div className={css.more}>
      <Menu anchor={<Button aria-label={t('more') + ' · ' + item.title} aria-haspopup="menu"
        aria-expanded={menu} onClick={toggle}><IconEllipsisOutlineRegular size={18} /></Button>}
        portal autoFocus open={menu} onSelect={select} onClose={closeMenu}
        items={(['rename', 'duplicate', 'delete'] as const).map(id => ({ id, label: t(id) }))} />
    </div>
    {action === 'delete' ? <ConfirmDeleteDialog {...dialog} title={t('deleteTitle')}
      description={item.title + ' · ' + t('deleteDetail')} confirmLabel={t('delete')} onConfirm={submit} />
      : action ? <FormDialog {...dialog} title={t(action)} submitLabel={action === 'rename' ? t('save') : t('duplicate')}
        submitDisabled={!title.trim() || (action === 'rename' && title.trim() === item.title)} onSubmit={submit}>
        <Field label={t('name')}><TextInput data-modal-autofocus="" value={title} maxLength={200}
          disabled={busy} onChange={changeTitle} /></Field>
      </FormDialog> : null}
  </li>
}

/**
 * Display recently updated canvases or starting points for an empty workspace.
 * @param props - Current list and navigation actions.
 * @returns A searchable, responsive card grid.
 */
export function CanvasGallery({ children, workspaces, items, t, actions, open, create, reload, ready, creating }: GalleryProps) {
  const [query, setQuery] = useState('')
  const search = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.currentTarget.value) }, [])
  const start = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const example = examples.find(item => item.key === event.currentTarget.value)
    if (example) create({ title: t(example.key), text: t(`${example.key}Text`) })
  }, [create, t])
  const blank = useCallback(() => { create() }, [create])
  const match = query.trim().toLocaleLowerCase()
  const visible = items.filter(item => item.title.toLocaleLowerCase().includes(match)).sort((a, b) => b.updatedAt - a.updatedAt)
  return <>
    <header className={css.homeHeader} data-window-drag>
      <h1>{t('home')}</h1>
      {children}
      {items.length > 0 && <div className={css.homeActions}>
        <label className={css.search}>
          <IconSearchOutlineRegular size={16} aria-hidden="true" />
          <TextInput type="search" value={query} onChange={search} aria-label={t('search')} placeholder={t('search')} />
        </label>
        <Button variant="primary" onClick={blank} disabled={!ready} busy={creating}>
          <IconPlusOutlineRegular size={16} aria-hidden="true" />{t('newCanvas')}
        </Button>
      </div>}
    </header>
    {ready && !visible.length && <p className={css.hint}>{t(items.length ? 'noMatches' : 'empty')}</p>}
    <ul className={css.canvasList}>
      {visible.map(item => <CanvasCard workspaces={workspaces} key={item.id} item={item} actions={actions} t={t} open={open} reload={reload} />)}
      <li className={css.tile}>
        <Button variant="ghost" className={css.newCanvas} onClick={blank} disabled={!ready} busy={creating}>
          <IconPlusOutlineRegular size={24} />{t('newCanvas')}
        </Button>
      </li>
      {!items.length && ready && examples.map(({ key, positions }) =>
        <li key={key} className={css.tile}>
          <Button className={css.canvasCard} variant="ghost" value={key} onClick={start}>
            <span className={css.preview}><Layout positions={positions} /></span>
            <span className={css.details}><strong>{t(key)}</strong><span>{t('example')}</span></span>
          </Button>
        </li>)}
    </ul>
  </>
}

const examples = [
  { key: 'scene', positions: [{ x: 0, y: 0 }, { x: 350, y: -100 }, { x: 350, y: 100 }] },
  { key: 'shots', positions: [{ x: 0, y: 0 }, { x: 360, y: 0 }, { x: 720, y: 0 }] },
  { key: 'style', positions: [{ x: 0, y: 0 }, { x: 280, y: 210 }, { x: 560, y: 0 }, { x: 280, y: -210 }] },
] as const
