/** Global library. Story cards route to the original canvas drawer without copying references. */
import { useCallback, useRef, useState } from 'react'
import { QueryClientProvider, useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import { isUuidV7, uuidv7Timestamp, type CanvasId, type ProjectId } from '@hua/ids'
import type { LibraryMedia, MediaFilter, MediaPage } from '@hua/media-store/library-types'
import type { AssetId, AssetScope, AssetView } from '@hua/story-assets/types'
import { Select } from '@hua/ui-kit/client'
import { ASSET_IMAGE_UPLOAD_PATH } from '../types.ts'
import type { StoryAssetsBoardProps } from './StoryAssetsBoard.tsx'
import { storyAssetsKeys, useCanvasScopesQuery, useStoryAssetDetailQuery } from './queries.ts'
import { ASSET_MEDIA_ROUTE_PREFIX, assetMediaThumbUrl, assetTypeLocaleKey, filterStoryAssets, resolveVariantImages } from './ref-preview.ts'
import css from './library.module.css'
import shared from './assets.module.css'

interface LibraryProps extends Pick<StoryAssetsBoardProps, 'actions' | 'queryClient' | 't'> {
  readonly listMedia: (filter: MediaFilter) => Promise<MediaPage>
  readonly openStory: (canvasId: CanvasId, assetId: AssetId) => void
}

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

function duration(ms: number) {
  const seconds = Math.ceil(ms / 1000)
  return String(Math.floor(seconds / 60)) + ':' + String(seconds % 60).padStart(2, '0')
}

function Preview({ src, fallback }: { src?: string; fallback: string }) {
  const [failed, setFailed] = useState('')
  return src && src !== failed
    ? <img loading="lazy" src={src} alt="" onError={() => { setFailed(src) }} />
    : <span className={css.placeholder}>{fallback}</span>
}

function StoryCard({ asset, canvasId, workspace, actions, openStory, t }: Pick<LibraryProps, 'actions' | 'openStory' | 't'> & {
  asset: AssetView; canvasId: CanvasId | undefined; workspace: string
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
  </li>
}

function MediaCard({ item, actions, t }: { item: LibraryMedia; actions: LibraryProps['actions']; t: Translate }) {
  const url = ASSET_MEDIA_ROUTE_PREFIX + '/' + item.id
  const dimensions = item.width && item.height ? String(item.width) + ' × ' + String(item.height) : item.mime
  const title = item.title || t(item.kind) + ' · ' + dimensions
  const poster = url + '?v=poster'
  const picture = item.kind === 'image'
  return <li className={css.card} data-testid={'hua-library-' + item.kind}>
    {item.kind === 'audio'
      ? <div className={css.frame}><audio aria-label={title} controls preload="none" src={url} /></div>
      : <button type="button" className={css.frame} aria-label={title}
        onClick={() => actions.openMedia?.({ source: 'gallery', items: [{
          mediaId: item.id, kind: picture ? 'image' : 'video', title, mime: item.mime,
          ...(!picture && { posterSrc: poster, thumbSrc: poster }),
        }] })}>
        <Preview src={picture ? assetMediaThumbUrl(item.id) : poster} fallback={t('libraryUnavailable')} />
        {!picture && item.durationMs !== null && <span className={css.duration}>{duration(item.durationMs)}</span>}
      </button>}
    <strong title={title}>{title}</strong>
    <div className={css.caption}>
      <span>{t(item.kind)} · {t(item.source)}</span>
      <a href={url} download={item.title && item.source === 'upload' ? item.title : item.id + '.' + item.mime.slice(item.mime.indexOf('/') + 1)}>{t('libraryDownload')}</a>
    </div>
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

function LibraryContent({ actions, listMedia, openStory, queryClient, t }: LibraryProps) {
  const [tab, setTab] = useState<Tab>('libraryAll')
  const [source, setSource] = useState<Source>('librarySources')
  const [project, setProject] = useState('')
  const [canvas, setCanvas] = useState('')
  const [search, setSearch] = useState('')
  const changeProject = useCallback((value: string) => {
    setProject(value)
    setCanvas('')
  }, [])
  const picker = useRef<HTMLInputElement>(null)
  const directory = useCanvasScopesQuery(actions, true)
  const projects = directory.data?.workspaces ?? []
  const canvases = directory.data?.items ?? []
  const projectId = projects.find(item => item.projectId === project)?.projectId
  const choices = canvases.filter(item => !projectId || item.projectId === projectId)
  const selected = choices.find(item => item.id === canvas)
  const projectName = (title: string) => title === 'default-workspace' ? t('defaultWorkspace') : title
  const names = new Map(projects.map(item => {
    const duplicate = projects.some(other => item.projectId !== other.projectId && projectName(item.title) === projectName(other.title))
    return [item.projectId, projectName(item.title) + (duplicate ? ' · ' + item.projectId.slice(-6) : '')]
  }))
  const currentProject = directory.data?.currentProjectId
  const canvasOptions = choices.map(item => {
    const duplicate = choices.some(other => other.id !== item.id && item.title === other.title && item.projectId === other.projectId)
    const workspace = item.projectId && !projectId ? names.get(item.projectId) : undefined
    return { value: item.id, label: [item.title, workspace, duplicate && item.id.slice(-6)].filter(Boolean).join(' · ') }
  })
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
    queryFn: async () => (await Promise.all(scopes.map(scope => actions.listAssets(scope)))).flat(),
  })
  const filter: MediaFilter = {
    ...(tab !== 'libraryAll' && tab !== 'drawerTitle' && { kind: tab }),
    ...(source !== 'librarySources' && { source }), ...(projectId && { projectId }),
    ...(selected && { canvasId: selected.id }), ...(term && { search: term }),
  }
  const media = useInfiniteQuery({
    queryKey: [...storyAssetsKeys.all, 'media', filter],
    enabled: tab !== 'drawerTitle' && directory.isSuccess,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => listMedia({ ...filter, ...(pageParam && { cursor: pageParam }) }),
    getNextPageParam: page => page.next,
  })
  const upload = useMutation({
    mutationFn: uploadFiles,
    onSuccess: async () => { await queryClient.invalidateQueries({ queryKey: [...storyAssetsKeys.all, 'media'] }) },
  })
  const entries: Entry[] = tab === 'drawerTitle' ? [] : media.data?.pages.flatMap(page => page.items) ?? []
  if (showStory) {
    for (const asset of filterStoryAssets(stories.data ?? [], 'all', term)) {
      entries.push({ kind: 'story', asset, id: asset.id, createdAt: isUuidV7(asset.id) ? uuidv7Timestamp(asset.id) : 0 })
    }
  }
  entries.sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
  const last = media.data?.pages.at(-1)
  const cutoff = tab === 'libraryAll' && last?.next ? last.items.at(-1)?.createdAt : undefined
  const groups = Map.groupBy(entries.filter(item => !cutoff || item.createdAt >= cutoff), item => day(item.createdAt))
  const today = day(Date.now())
  const filtered = !!(term || canvas || project || source !== 'librarySources' || tab !== 'libraryAll')
  const loading = directory.isPending || (showStory && scopes.length > 0 && stories.isPending) || (tab !== 'drawerTitle' && media.isPending)
  const error = directory.isError || (showStory && stories.isError) || (tab !== 'drawerTitle' && media.isError)
  function reset() {
    setSearch('')
    setProject('')
    setCanvas('')
    setTab('libraryAll')
    setSource('librarySources')
  }
  return <main className={css.library} data-testid="hua-library">
    <header className={css.heading}>
      <h1>{t('panel')}</h1>
      <input type="search" aria-label={t('librarySearch')} placeholder={t('librarySearch')} maxLength={256}
        value={search} onChange={event => { setSearch(event.currentTarget.value) }} />
      <input hidden type="file" ref={picker} multiple accept="image/*,video/*,audio/*" onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (files.length && currentProject && !upload.isPending) {
          reset()
          upload.mutate({ files, projectId: currentProject })
        }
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
          ...projects.map(item => ({ value: item.projectId, label: names.get(item.projectId) ?? item.title })),
        ]} onChange={changeProject} />
        <Select value={canvas} aria-label={t('libraryCanvas')} options={[
          { value: '', label: t('libraryCanvases') },
          ...canvasOptions,
        ]} onChange={setCanvas} />
      </div>
    </div>
    <div className={css.scroll} key={JSON.stringify([tab, filter])}>
      {!!upload.data?.length && <p role="alert">{t('libraryFailed', { name: upload.data.join(', ') })}</p>}
      {error && <div role="alert">{t('libraryError')} <button type="button" className={shared.secondaryButton}
        onClick={() => { void queryClient.invalidateQueries({ queryKey: storyAssetsKeys.all }) }}>{t('retry')}</button></div>}
      {loading && <div role="status" className={css.grid}>{tabs.map(key => <span className={css.frame} key={key} />)}</div>}
      {!loading && !error && !entries.length && <div className={css.empty} data-testid="hua-assets-empty">
        <h2>{t(filtered ? 'emptyFilteredTitle' : 'libraryEmpty')}</h2>
        <p>{t(filtered ? 'emptyFilteredDescription' : 'libraryHint')}</p>
        {filtered && <button type="button" className={shared.secondaryButton} onClick={reset}>{t('libraryReset')}</button>}
      </div>}
      {entries.length > 0 && <div data-testid="hua-assets-list">
        {Array.from(groups, ([date, items]) => <section key={date}>
          <h2>{date === today ? t('libraryToday') : date}</h2>
          <ul className={css.grid}>
            {items.map(item => {
              if (item.kind !== 'story') return <MediaCard key={item.id} item={item} actions={actions} t={t} />
              const { scope } = item.asset
              const target = selected ?? choices.find(c => scope.kind === 'canvas' ? c.id === scope.id : c.projectId === scope.id)
              return <StoryCard key={item.id} asset={item.asset} canvasId={target?.id}
                workspace={scope.kind === 'project' ? names.get(scope.id) ?? '' : target?.title ?? ''}
                actions={actions} openStory={openStory} t={t} />
            })}
          </ul>
        </section>)}
      </div>}
      {tab !== 'drawerTitle' && media.hasNextPage && <button type="button" className={shared.secondaryButton}
        disabled={media.isFetchingNextPage} onClick={() => { void media.fetchNextPage() }}>{t('libraryLoad')}</button>}
    </div>
  </main>
}
