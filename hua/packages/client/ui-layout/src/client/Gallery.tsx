/** Home gallery, with one preview request per visible canvas. */
import { type ReactNode, type ChangeEvent, type MouseEvent, useCallback, useEffect, useRef, useState } from 'react'
import { IconHubOutlineRegular, IconPlusOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, ConfirmDeleteDialog, EmptyState, Field, FormDialog, ProjectCard, ProjectGrid, ProjectMenu, ProjectTime, TextInput } from '@hua/ui-kit/client'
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
  readonly actions: Pick<CanvasPanelInjected, 'previewCanvas' | 'manageCanvas' | 'watchKeyHint'>
  readonly t: Translate
  readonly ready: boolean
  readonly creating: boolean
  readonly open: (item: CanvasMeta) => void
  readonly create: (example?: { title: string; text: string }) => void
  readonly reload: () => void
}

// Shared artboard outline from mina's CanvasGeometry and CanvasBoardGeometry.
function Board({ blank = false }: { blank?: boolean }) {
  return <svg aria-hidden="true" className={css.board} fill="none" viewBox="0 0 320 200">
    <rect x="80" y="48" width="160" height="104" rx="6" fill="var(--dsw-alias-bg-layer-1)" stroke="var(--dsw-alias-border-l3)" />
    <path d="M80 68h160" stroke="var(--dsw-alias-border-l2)" />
    <path d="M92 58h26" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    {blank ? <path d="M152 110h16m-8-8v16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /> : <>
      <rect x="92" y="80" width="76" height="60" rx="3" fill="var(--dsw-alias-interactive-bg-hover)" />
      <path d="m100 126 18-18 14 12 12-10 16 16" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
      <path d="M180 87h36m-36 12h48m-48 12h40" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <rect x="180" y="128" width="28" height="4" rx="2" fill="var(--dsw-alias-border-l2)" />
    </>}
  </svg>
}

function Preview({ covers }: Pick<CanvasPreview, 'covers'>) {
  const [index, setIndex] = useState(0)
  const fallback = useCallback(() => { setIndex(previous => previous + 1) }, [])
  const id = covers[index]
  return id ? <img key={id} loading="lazy" alt=""
    src={'/hua/media/' + encodeURIComponent(id) + '?v=thumb&rev=1'} onError={fallback} /> : <Board />
}

function CanvasCard({ item, workspaces, actions, t, open, reload }: Pick<GalleryProps, 'workspaces' | 'actions' | 't' | 'open' | 'reload'> & { item: CanvasMeta }) {
  const ref = useRef<HTMLLIElement>(null)
  const [data, setData] = useState<CanvasPreview | null>()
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
  const closeDialog = useCallback(() => { setAction(undefined) }, [])
  const select = useCallback((id: string) => {
    if (id !== 'rename' && id !== 'duplicate' && id !== 'delete') return
    setAction(id)
    setError(false)
    setTitle(id === 'duplicate' ? item.title.slice(0, 200 - t('copySuffix').length) + t('copySuffix') : item.title)
  }, [item.title, t])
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
  const dialog = { t, onClose: closeDialog, busy, error: error ? t('manageError') : undefined }
  const workspace = workspaces?.find(entry => entry.projectId === item.projectId)?.title
  return <ProjectCard ref={ref} name={item.title} onClick={show}
    cover={data ? <Preview key={data.covers.join()} covers={data.covers} /> : <Board />}
    meta={<>
      {workspace && <><span title={workspace}>{workspace === 'default-workspace' ? t('defaultWorkspace') : workspace}</span> · </>}
      <span>{data ? String(data.count) + t('nodes') : data === null ? t('noPreview') : '…'}</span>
      {' · '}<ProjectTime updatedAt={item.updatedAt} t={t} />
    </>}
    actions={<>
      <ProjectMenu label={t('more') + ' · ' + item.title} onSelect={select} disabled={busy}
        items={(['rename', 'duplicate', 'delete'] as const).map(id => ({ id, label: t(id) }))} />
      {action === 'delete' ? <ConfirmDeleteDialog {...dialog} title={t('deleteTitle')}
        description={item.title + ' · ' + t('deleteDetail')} confirmLabel={t('delete')} onConfirm={submit} />
        : action ? <FormDialog {...dialog} title={t(action)} submitLabel={action === 'rename' ? t('save') : t('duplicate')}
          submitDisabled={!title.trim() || (action === 'rename' && title.trim() === item.title)} onSubmit={submit}>
          <Field label={t('name')}><TextInput data-modal-autofocus="" value={title} maxLength={200}
            disabled={busy} onChange={changeTitle} /></Field>
        </FormDialog> : null}
    </>} />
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
    const example = examples.find(item => item === event.currentTarget.value)
    if (example) create({ title: t(example), text: t(`${example}Text`) })
  }, [create, t])
  const blank = useCallback(() => { create() }, [create])
  const clear = useCallback(() => { setQuery('') }, [])
  const [showHint, setShowHint] = useState(false)
  const empty = ready && items.length === 0
  useEffect(() => {
    if (!empty) return
    setShowHint(false)
    return actions.watchKeyHint?.(setShowHint)
  }, [actions, empty])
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
    {ready && items.length > 0 && !visible.length && <EmptyState inline
      icon={<IconHubOutlineRegular />}
      title={t('noMatches')} description={t('noMatchesHint')}
      action={<Button onClick={clear}>{t('clearSearch')}</Button>} />}
    <ProjectGrid t={t} count={visible.length} hint={empty && showHint ? t('empty') : undefined}>
      <ProjectCard name={t('newCanvas')} aria-label={t('newCanvas')} onClick={blank} disabled={!ready || creating}
        aria-busy={creating} cover={<Board blank />} meta={t('newHint')} />
      {visible.map(item => <CanvasCard workspaces={workspaces} key={item.id} item={item} actions={actions} t={t} open={open} reload={reload} />)}
      {!items.length && ready && examples.map(key =>
        <ProjectCard key={key} name={t(key)} value={key} onClick={start} cover={<Board />} meta={t('example')} />)}
    </ProjectGrid>
  </>
}

const examples = ['scene', 'shots', 'style'] as const
