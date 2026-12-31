/** Global library. Story cards open the original canvas or copy an asset to another workspace. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { QueryClientProvider, useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import { isUuidV7, uuidv7Timestamp, type CanvasId, type ProjectId } from '@hua/ids'
import type { LibraryMedia, MediaFilter, MediaPage } from '@hua/media-store/library-types'
import type { AssetId, AssetScope, AssetView } from '@hua/story-assets/types'
import { IconLayersOutlineRegular, IconSearchOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { AudioPlayer, Button, EmptyState, Select } from '@hua/ui-kit/client'
import { ASSET_IMAGE_UPLOAD_PATH } from '../types.ts'
import { CopyAssetDialog } from './CopyAssetDialog.tsx'
import type { StoryAssetsBoardProps } from './StoryAssetsBoard.tsx'
import { storyAssetsKeys, useCanvasScopesQuery, useStoryAssetDetailQuery } from './queries.ts'
import { ASSET_MEDIA_ROUTE_PREFIX, assetMediaThumbUrl, assetTypeLocaleKey, filterStoryAssets, resolveVariantImages } from './ref-preview.ts'
import { LibraryControls, mediaTitle, type LibraryActions } from './LibraryActions.tsx'
import { ReviewManager } from './ReviewManager.tsx'
import css from './library.module.css'
import shared from './assets.module.css'

interface LibraryProps extends Pick<StoryAssetsBoardProps, 'actions' | 'queryClient' | 't'> {
  readonly library: LibraryActions
  readonly listMedia: (filter: MediaFilter) => Promise<MediaPage>
  readonly openStory: (canvasId: CanvasId, assetId: AssetId) => void
}

const pageSize = 48
const tabs = ['libraryAll', 'image', 'video', 'audio', 'movie', 'drawerTitle'] as const
const sources = ['librarySources', 'generated', 'upload'] as const
type Tab = typeof tabs[number]
type Source = typeof sources[number]
type Translate = LibraryProps['t']
type Entry = LibraryMedia | { kind: 'story'; id: AssetId; createdAt: number; asset: AssetView }

function day(time: number) {
  const date = new Date(time)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-')
}

/** Only collisions need a date. Empty workspaces and equal timestamps can still tie. */
function distinctNames<Id>(entries: { id: Id; name: string; updatedAt: number | undefined }[]) {
  const names = new Map<Id, string>()
  for (const [name, group] of Map.groupBy(entries, entry => entry.name)) {
    const byTime = Map.groupBy(group, ({ updatedAt }) => {
      if (group.length === 1 || updatedAt === undefined) return name
      const date = new Date(updatedAt)
      if (Number.isNaN(date.getTime())) return name
      return name + ' · ' + day(updatedAt) + ' ' + date.toTimeString().slice(0, 8)
    })
    for (const [label, matches] of byTime) {
      matches.forEach(({ id }, index) => names.set(id, matches.length === 1 ? label : label + ' (' + String(index + 1) + ')'))
    }
  }
  return names
}

function duration(ms: number) {
  const seconds = Math.ceil(ms / 1000)
  return String(Math.floor(seconds / 60)) + ':' + String(seconds % 60).padStart(2, '0')
}

function Preview({ src, fallback, pending = fallback }: { src?: string; fallback: string; pending?: string }) {
  const image = useRef<HTMLImageElement>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  const [loaded, setLoaded] = useState('')
  const [failed, setFailed] = useState('')
  const ready = loaded === src
  const unavailable = !src || src === failed
  useEffect(() => {
    if (!image.current || ready || typeof IntersectionObserver === 'undefined') return
    // Native lazy loading also requests images several rows below the viewport.
    const observer = new IntersectionObserver(entries => { setVisible(entries.at(-1)?.isIntersecting === true) })
    observer.observe(image.current)
    return () => { observer.disconnect() }
  }, [ready, unavailable, src])
  if (unavailable) return <span className={css.placeholder}>{fallback}</span>
  return <>
    {!ready && <span className={css.placeholder} aria-hidden="true">{pending}</span>}
    <img ref={image} key={src} src={visible || ready ? src : undefined} decoding="async" alt=""
      onLoad={() => { setLoaded(src) }} onError={() => { setFailed(src) }} />
  </>
}

function StoryCard({ asset, canvasId, workspace, actions, openStory, onCopy, notice, t }: Pick<LibraryProps, 'actions' | 'openStory' | 't'> & {
  asset: AssetView; canvasId: CanvasId | undefined; workspace: string
  onCopy: ((asset: AssetView) => void) | undefined
  notice: string | undefined
}) {
  const detail = useStoryAssetDetailQuery(actions, asset.id)
  const data = detail.data
  const cover = data && (resolveVariantImages(data, data.defaultVariantId).own[0]
    ?? data.images.find(image => image.isPrimary) ?? data.images[0])
  const category = t(assetTypeLocaleKey(asset.type))
  return <li data-testid={'hua-library-story-' + asset.id} className={css.card}>
    <button className={css.story} type="button" disabled={!canvasId}
      onClick={() => { if (canvasId) openStory(canvasId, asset.id) }}>
      <span className={css.frame}>
        <Preview {...(cover && { src: assetMediaThumbUrl(cover.mediaId) })} fallback={detail.isError ? t('libraryUnavailable') : asset.name.slice(0, 1)} />
      </span>
      <strong title={asset.name}>{asset.name}</strong>
      <span className={css.caption} title={workspace}>{category} · {workspace}{!canvasId && ' · ' + t('libraryNoCanvas')}</span>
    </button>
    {onCopy && <div className={css.copy}>
      <button type="button" className={shared.cardActionButton} onClick={() => { onCopy(asset) }}>{t('copyToWorkspace')}</button>
      {notice && <p className={shared.stateDescription} role="status">{notice}</p>}
    </div>}
  </li>
}

function MediaCard({ item, selected, select, open, t }: {
  item: LibraryMedia; selected: boolean; select: (item: LibraryMedia) => void; open: (item: LibraryMedia) => void; t: Translate
}) {
  const url = ASSET_MEDIA_ROUTE_PREFIX + '/' + item.id
  const title = mediaTitle(item, t)
  return <li className={css.card} data-selected={selected} data-testid={'hua-library-' + item.kind}>
    {item.kind === 'audio'
      ? <div className={css.frame}><AudioPlayer title={title} t={t} durationMs={item.durationMs} src={url} /></div>
      : <button type="button" className={css.frame} aria-label={title} onClick={() => { open(item) }}>
        <Preview src={assetMediaThumbUrl(item.id)} pending={t(item.kind)} fallback={t('libraryUnavailable')} />
        {item.kind !== 'image' && item.durationMs !== null && <span className={css.duration}>{duration(item.durationMs)}</span>}
      </button>}
    <input type="checkbox" checked={selected} aria-label={t('selectMedia', { name: title })} onChange={() => { select(item) }} />
    <button type="button" className={css.name} title={title} aria-label={item.kind === 'audio' ? title : t('mediaDetails') + ' · ' + title}
      onClick={() => { open(item) }}><strong>{title}</strong></button>
    <div className={css.caption}><span>{t(item.kind)} · {t(item.source)}</span></div>
  </li>
}

async function uploadFiles({ files, projectId }: { files: File[]; projectId: ProjectId }) {
  const failed: string[] = []
  for (const file of files) {
    const params = new URLSearchParams({ filename: file.name, projectId })
    const response = await fetch(ASSET_IMAGE_UPLOAD_PATH + '?' + params.toString(), {
      method: 'POST', headers: { 'content-type': file.type }, body: file,
    }).catch(() => undefined)
    if (!response?.ok) failed.push(file.name)
  }
  return failed
}

/** Render the sidebar library using the same query cache as the canvas drawers. */
export function AssetLibrary(props: LibraryProps) {
  return <QueryClientProvider client={props.queryClient}><LibraryContent {...props} /></QueryClientProvider>
}

function LibraryContent({ actions, library, listMedia, openStory, queryClient, t }: LibraryProps) {
  const [reviewing, setReviewing] = useState(false)
  const openReviews = useCallback(() => { setReviewing(true) }, [])
  const closeReviews = useCallback(() => { setReviewing(false) }, [])
  const [detail, setDetail] = useState<LibraryMedia>()
  const [selection, setSelection] = useState<LibraryMedia[]>([])
  const [page, setPage] = useState(0)
  const [tab, setTab] = useState<Tab>('libraryAll')
  const [source, setSource] = useState<Source>('librarySources')
  const [project, setProject] = useState('')
  const [canvas, setCanvas] = useState('')
  const [search, setSearch] = useState('')
  const [pendingCopy, setPendingCopy] = useState<AssetView | null>(null)
  const [copied, setCopied] = useState<{ id: AssetId; name: string; workspace: string } | null>(null)
  const startCopy = useCallback((asset: AssetView) => {
    setCopied(null)
    setPendingCopy(asset)
  }, [])
  const closeCopy = useCallback(() => { setPendingCopy(null) }, [])
  const finishCopy = useCallback((name: string, workspace: string) => {
    if (pendingCopy) setCopied({ id: pendingCopy.id, name, workspace })
    setPendingCopy(null)
  }, [pendingCopy])
  const changeProject = useCallback((value: string) => {
    setCopied(null)
    setProject(value)
    setCanvas('')
  }, [])
  const picker = useRef<HTMLInputElement>(null)
  const directory = useCanvasScopesQuery(actions, true, true)
  const projects = directory.data?.workspaces ?? []
  const canvases = directory.data?.items ?? []
  const projectId = projects.find(item => item.projectId === project)?.projectId
  const choices = canvases.filter(item => !projectId || item.projectId === projectId)
  const selected = choices.find(item => item.id === canvas)
  const latest = new Map<ProjectId, number>()
  for (const item of canvases) {
    if (item.projectId && item.updatedAt > (latest.get(item.projectId) ?? -Infinity)) latest.set(item.projectId, item.updatedAt)
  }
  const names = distinctNames(projects.map(({ projectId: id, title }) => ({
    id, name: title === 'default-workspace' ? t('defaultWorkspace') : title, updatedAt: latest.get(id),
  })))
  const currentProject = directory.data?.currentProjectId
  function options(items: typeof canvases, showWorkspace: boolean) {
    const labels = distinctNames(items.map(({ id, title, projectId, updatedAt }) => {
      const workspace = showWorkspace && projectId && names.get(projectId)
      return { id, name: workspace ? title + ' · ' + workspace : title, updatedAt }
    }))
    return items.map(({ id, title }) => ({ value: id, label: labels.get(id) ?? title }))
  }
  const destinations = options(canvases, true)
  const canvasOptions = projectId ? options(choices, false) : destinations
  const workspaceOptions = Array.from(names, ([value, label]) => ({ value, label }))
  const targets = workspaceOptions.filter(option => option.value !== pendingCopy?.scope.id)
  const defaultTarget = targets.find(option => option.value === currentProject) ?? targets[0]
  const term = search.normalize('NFKC').toLowerCase().trim()
  const showStory = (tab === 'libraryAll' || tab === 'drawerTitle') && source === 'librarySources'
  const scopes: AssetScope[] = [
    ...projects.filter(item => (!projectId || item.projectId === projectId) && (!selected || item.projectId === selected.projectId))
      .map(item => ({ kind: 'project' as const, id: item.projectId })),
    ...choices.filter(item => !item.projectId && (!selected || selected.id === item.id))
      .map(item => ({ kind: 'canvas' as const, id: item.id })),
  ]
  const stories = useQuery({
    queryKey: [...storyAssetsKeys.all, 'library', scopes],
    enabled: showStory && !!scopes.length,
    queryFn: async () => {
      const results = await Promise.allSettled(scopes.map(async scope => actions.libraryStories
        ? actions.libraryStories(scope)
        : { items: await actions.listAssets(scope), incomplete: false }))
      const assets = results.flatMap(result => result.status === 'fulfilled' ? result.value.items : [])
      const failed = scopes.filter((_, index) => {
        const result = results[index]
        return result?.status === 'rejected' || result?.value.incomplete
      })
      return { assets, failed }
    },
  })
  const filter: MediaFilter = {
    ...(tab !== 'libraryAll' && tab !== 'drawerTitle' && { kind: tab }),
    ...(source !== 'librarySources' && { source }), ...(projectId && { projectId }),
    ...(selected && { canvasId: selected.id }), ...(term && { search: term }),
  }
  const filterKey = JSON.stringify([tab, filter])
  const [previousFilter, setPreviousFilter] = useState(filterKey)
  if (filterKey !== previousFilter) {
    setPreviousFilter(filterKey)
    setPage(0)
    setSelection([])
  }
  const media = useInfiniteQuery({
    queryKey: [...storyAssetsKeys.all, 'media', filter],
    enabled: tab !== 'drawerTitle' && ((!project && !canvas) || directory.isSuccess),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => listMedia({ ...filter, limit: pageSize, ...(pageParam && { cursor: pageParam }) }),
    getNextPageParam: page => page.next,
  })
  const upload = useMutation({
    mutationFn: uploadFiles,
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: [...storyAssetsKeys.all, 'media'] }) },
  })
  const entries: Entry[] = tab === 'drawerTitle' ? [] : media.data?.pages.flatMap(page => page.items) ?? []
  if (showStory) {
    for (const asset of filterStoryAssets(stories.data?.assets ?? [], 'all', term)) {
      entries.push({ kind: 'story', asset, id: asset.id, createdAt: isUuidV7(asset.id) ? uuidv7Timestamp(asset.id) : 0 })
    }
  }
  entries.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
  const last = media.data?.pages.at(-1)
  const cutoff = tab === 'libraryAll' && last?.next ? last.items.at(-1)?.createdAt : undefined
  const loaded = entries.filter(item => !cutoff || item.createdAt >= cutoff)
  const index = Math.min(page, Math.max(0, Math.ceil(loaded.length / pageSize) - 1))
  const groups = Map.groupBy(loaded.slice(index * pageSize, (index + 1) * pageSize), item => day(item.createdAt))
  const more = tab !== 'drawerTitle' && media.hasNextPage
  const canAdvance = more || loaded.length > (index + 1) * pageSize
  const closeDetail = useCallback(() => { setDetail(undefined) }, [])
  const clear = useCallback(() => { setSelection([]) }, [])
  const toggle = useCallback((item: LibraryMedia) => {
    setSelection(items => items.some(entry => entry.id === item.id)
      ? items.filter(entry => entry.id !== item.id) : [...items, item])
  }, [])
  const removed = useCallback(async () => {
    setSelection([])
    setDetail(undefined)
    setPage(0)
    await queryClient.invalidateQueries({ queryKey: [...storyAssetsKeys.all, 'media'] })
  }, [queryClient])
  const today = day(Date.now())
  const filtered = !!(term || canvas || project || source !== 'librarySources' || tab !== 'libraryAll')
  const loading = directory.isPending || (showStory && scopes.length > 0 && stories.isPending) || (tab !== 'drawerTitle' && media.isLoading)
  const pages = tab === 'drawerTitle' ? [] : media.data?.pages ?? []
  const unreadable = new Set<string>(pages.flatMap(page => page.unreadableCanvasIds ?? []))
  const mediaFailure = tab !== 'drawerTitle' && (media.isError || pages.some(page => page.incomplete))
  const completeMediaOnly = !showStory && media.isSuccess && !mediaFailure && unreadable.size === 0
  if (!selected) {
    for (const id of directory.data?.unreadableIds ?? []) unreadable.add(id)
  }
  const failedStories = (showStory ? stories.data?.failed ?? [] : []).map(scope => scope.kind === 'canvas'
    ? destinations.find(option => option.value === scope.id)?.label ?? scope.id
    : names.get(scope.id) ?? scope.id)
  const problems: string[] = []
  if (unreadable.size) problems.push(t('libraryCanvasFailure', { count: String(unreadable.size) }))
  if (failedStories.length || (showStory && stories.isError)) problems.push(t('libraryStoryFailure'))
  if (directory.isError) problems.push(t('libraryDirectoryFailure'))
  if (mediaFailure) problems.push(t('libraryMediaFailure'))
  const showError = !loading && !entries.length && problems.length > 0 && !(directory.isSuccess && completeMediaOnly)
  const message = problems.join(' · ')
  const reload = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: storyAssetsKeys.all })
  }, [queryClient])
  const retry = <Button onClick={reload}>{t('retry')}</Button>
  const failedNames = [
    ...Array.from(unreadable, id => destinations.find(option => option.value === id)?.label || id),
    ...failedStories,
  ]
  const failures = failedNames.length ? <details>
    <summary>{message}</summary>
    <ul>{failedNames.map((label, index) => <li key={index}>{label}</li>)}</ul>
  </details> : message
  const reset = useCallback(() => {
    setPage(0)
    setSelection([])
    setSearch('')
    setProject('')
    setCanvas('')
    setTab('libraryAll')
    setSource('librarySources')
  }, [])
  function importFiles(files: File[]) {
    if (!files.length || !currentProject || upload.isPending) return
    reset()
    upload.mutate({ files, projectId: currentProject })
  }
  return <main className={css.library} data-testid="hua-library"
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = currentProject && !upload.isPending ? 'copy' : 'none'
    }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      const files = Array.from(event.dataTransfer.items, item => item.kind === 'file' ? item.getAsFile() : null)
        .filter(file => file !== null)
      importFiles(files.length ? files : Array.from(event.dataTransfer.files))
    }}>
    <header className={css.heading} data-window-drag>
      <h1>{t('panel')}</h1>
      <input type="search" aria-label={t('librarySearch')} placeholder={t('librarySearch')} maxLength={256}
        value={search} onChange={event => { setSearch(event.currentTarget.value) }} />
      {library.reviews && <Button onClick={openReviews}>{t('registrations')}</Button>}
      <input hidden type="file" ref={picker} multiple accept="image/*,video/*,audio/*" onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        importFiles(files)
      }} />
      <button type="button" className={shared.primaryButton} disabled={!currentProject || upload.isPending}
        onClick={() => picker.current?.click()}>{t(upload.isPending ? 'libraryUploading' : 'libraryUpload')}</button>
    </header>
    <div className={css.toolbar}>
      <div role="group" aria-label={t('libraryType')} className={css.tabs}>
        {tabs.map(type => <button type="button" key={type} aria-pressed={type === tab} onClick={() => {
          setTab(type)
          if (type === 'drawerTitle') setSource('librarySources')
        }}>{t(type)}</button>)}
      </div>
      <div className={css.filters}>
        <Select value={source} aria-label={t('librarySource')} disabled={tab === 'drawerTitle'}
          options={sources.map(value => ({ value, label: t(value) }))} onChange={setSource} />
        <Select value={project} aria-label={t('scopeLabel')} options={[
          { value: '', label: t('libraryWorkspaces') },
          ...workspaceOptions,
        ]} onChange={changeProject} />
        <Select value={canvas} aria-label={t('libraryCanvas')} options={[
          { value: '', label: t('libraryCanvases') },
          ...canvasOptions,
        ]} onChange={setCanvas} />
      </div>
    </div>
    <div>
      {selection.length > 0 && <LibraryControls library={library} items={selection} detail={false}
        destinations={destinations} t={t} close={clear} removed={removed} />}
    </div>
    {reviewing && library.reviews && <ReviewManager library={library} actions={library.reviews} t={t} close={closeReviews} />}
    {detail && <LibraryControls library={library} items={[detail]} detail destinations={destinations} t={t}
      close={closeDetail} removed={removed} />}
    <div className={css.scroll} key={filterKey + String(index)}>
      {!!upload.data?.length && <p role="alert">{t('libraryFailed', { name: upload.data.join(', ') })}</p>}
      {showError && <div role="alert"><EmptyState
        icon={<IconLayersOutlineRegular />} title={t('libraryError')} description={message} action={<>
          {failedNames.length > 0 && <details><summary>{t('libraryFailedNames')}</summary>
            {failedNames.join(', ')}</details>}
          {retry}
        </>} /></div>}
      {problems.length > 0 && !showError && (!loading || entries.length > 0) && <div className={css.warning} role="alert">
        {failures}{retry}
      </div>}
      {loading && !entries.length && <div role="status" className={css.grid}>{tabs.map(key => <span className={css.frame} key={key} />)}</div>}
      {!loading && !showError && !entries.length && <EmptyState testId="hua-assets-empty"
        icon={filtered ? <IconSearchOutlineRegular /> : <IconLayersOutlineRegular />}
        title={t(filtered ? 'emptyFilteredTitle' : 'libraryEmpty')} description={t(filtered ? 'emptyFilteredDescription' : 'libraryHint')}
        action={filtered ? <Button onClick={reset}>{t('libraryReset')}</Button> : undefined} />}
      {entries.length > 0 && <div data-testid="hua-assets-list">
        {Array.from(groups, ([date, items]) => <section key={date}>
          <h2>{date === today ? t('libraryToday') : date}</h2>
          <ul className={css.grid}>
            {items.map(item => {
              if (item.kind !== 'story') {
                const checked = selection.some(entry => entry.id === item.id)
                return <MediaCard key={item.id} item={item} t={t} selected={checked}
                  open={setDetail} select={toggle} />
              }
              const { scope } = item.asset
              const target = selected ?? choices.find(c => scope.kind === 'canvas' ? c.id === scope.id : c.projectId === scope.id)
              return <StoryCard key={item.id} asset={item.asset} canvasId={target?.id}
                workspace={scope.kind === 'project' ? names.get(scope.id) ?? '' : target?.title ?? ''}
                onCopy={actions.copyAsset && scope.kind === 'project' && names.size > 1 ? startCopy : undefined}
                notice={copied?.id === item.id ? t('copied', copied) : undefined}
                actions={actions} openStory={openStory} t={t} />
            })}
          </ul>
        </section>)}
      </div>}
      {(index > 0 || canAdvance) && <div className={css.pager}>
        <button type="button" className={shared.secondaryButton} disabled={index === 0 || media.isFetchingNextPage}
          onClick={() => { setPage(index - 1) }}>{t('previousPage')}</button>
        <span>{t('libraryPage', { page: String(index + 1) })}</span>
        <button type="button" className={shared.secondaryButton} disabled={!canAdvance || media.isFetchingNextPage}
          onClick={() => {
            if (more && loaded.length < (index + 2) * pageSize) {
              void media.fetchNextPage()
            }
            setPage(index + 1)
          }}>{t('nextPage')}</button>
      </div>}
    </div>
    {pendingCopy && defaultTarget && <CopyAssetDialog asset={pendingCopy} actions={actions}
      initialTargetId={defaultTarget.value} targets={targets} onClose={closeCopy} onCopied={finishCopy} t={t} />}
  </main>
}
