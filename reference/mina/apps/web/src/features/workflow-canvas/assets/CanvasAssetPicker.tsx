import { SelectField } from '@mina/ui/components/select-field'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Library, Loader2, Search, Star, X } from 'lucide-react'
import type { NodeMediaSlotItem } from '@mina/contracts/modules/media'
import type { StoryAssetType } from '@mina/contracts/modules/story-assets'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../app/i18n-provider'
import { assetKeys } from '../../assets/api/asset-keys'
import { listAssetFolders, listAssets, listAssetTags, useAsset as recordAssetUse } from '../../assets/api/assets.client'
import { listStoryAssets } from '../../story-assets/api/story-assets.client'
import { storyAssetKeys } from '../../story-assets/api/story-assets-keys'
import { getMediaObject } from '../api/media-queries'
import type { MediaSlotDescriptor } from '../domain/media-slot-policy'
import { useCanvasStore } from '../store/canvas-store'
import { AssetMediaPreview } from './AssetMediaPreview'
import { AssetSelectionError, attachedMediaIds, libraryAssetChoices, searchStoryAssetChoices, storyAssetChoices, type CanvasAssetChoice } from './asset-picker-model'
import { useCanvasAssetScope } from './use-canvas-asset-scope'

export const assetPickerSelectClassName = 'h-8 min-w-0 max-w-44 rounded-md border border-transparent bg-muted px-2 text-xs text-foreground outline-none hover:bg-accent focus-visible:border-input focus-visible:ring-2 focus-visible:ring-(--ring-soft)'
const choiceClassName = 'group relative flex min-w-0 flex-col overflow-hidden rounded-md border border-border-subtle bg-background text-left outline-none transition-colors hover:border-input hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) disabled:cursor-not-allowed disabled:opacity-50'

export function CanvasAssetPicker({ descriptor, items, onAdd, onClose, returnFocus }: {
  descriptor: MediaSlotDescriptor
  items: NodeMediaSlotItem[]
  onAdd(choices: CanvasAssetChoice[]): void
  onClose(): void
  returnFocus(): void
}) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const workflowId = useCanvasStore((state) => state.hydratedWorkflowId)
  const hasStorySource = Boolean(workflowId) && descriptor.kind !== 'video'
  const scopeQuery = useCanvasAssetScope(workflowId ?? '', hasStorySource)
  const scope = scopeQuery.data
  // An explicit user choice takes precedence over the asynchronously discovered default.
  const [selectedSource, setSource] = useState<'library' | 'story'>()
  const storyQuery = useQuery({
    enabled: hasStorySource && Boolean(scope),
    queryKey: scope ? storyAssetKeys.scope(scope) : [...storyAssetKeys.all, 'picker-pending'],
    queryFn: async () => scope ? (await listStoryAssets(scope)).items : [],
    refetchOnMount: 'always',
  })
  const discoveringStories = hasStorySource && !scopeQuery.isError
    && (scopeQuery.isPending || (Boolean(scope) && storyQuery.isPending))
  const source = selectedSource ?? (hasStorySource && (discoveringStories || (storyQuery.data?.length ?? 0) > 0) ? 'story' : 'library')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [folderId, setFolderId] = useState('')
  const [tagId, setTagId] = useState('')
  const [favoriteOnly, setFavoriteOnly] = useState(false)
  const [assetType, setAssetType] = useState<StoryAssetType | ''>('')
  const [storyVisibleCount, setStoryVisibleCount] = useState(36)
  const [selected, setSelected] = useState<CanvasAssetChoice[]>([])
  const [preview, setPreview] = useState<CanvasAssetChoice>()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string>()
  const submittingRef = useRef(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const attached = attachedMediaIds(items)
  const capacity = Math.max(0, (descriptor.maxItems ?? Number.MAX_SAFE_INTEGER) - items.length)
  const kindLabel = descriptor.kind === 'image' ? m.canvas_assets_images() : descriptor.kind === 'video' ? m.canvas_assets_videos() : m.canvas_assets_audio()
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search.trim()), 180)
    return () => window.clearTimeout(timer)
  }, [search])
  useEffect(() => { setStoryVisibleCount(36) }, [search, source, assetType])
  const filters = {
    kind: descriptor.kind,
    q: debouncedSearch,
    ...(folderId ? { folderId } : {}),
    ...(tagId ? { tagIds: [tagId] } : {}),
    favoriteOnly,
    tagMatch: 'all' as const,
    sort: debouncedSearch ? 'relevance' as const : 'recent' as const,
    limit: 36,
  }
  const libraryQuery = useInfiniteQuery({
    enabled: source === 'library',
    queryKey: [...assetKeys.all, 'picker', filters],
    queryFn: ({ pageParam }) => listAssets({ ...filters, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
  })
  const foldersQuery = useQuery({ enabled: source === 'library', queryKey: assetKeys.folders(), queryFn: listAssetFolders })
  const tagsQuery = useQuery({ enabled: source === 'library', queryKey: assetKeys.tags(), queryFn: listAssetTags })
  const storyChoices = useMemo(() => storyAssetChoices(storyQuery.data ?? [], descriptor.kind), [storyQuery.data, descriptor.kind])
  const choices = source === 'library'
    ? libraryAssetChoices(libraryQuery.data?.pages.flatMap((page) => page.items) ?? [])
    : searchStoryAssetChoices(storyChoices, search, assetType)
  const visibleChoices = source === 'story' ? choices.slice(0, storyVisibleCount) : choices
  const loading = source === 'library' ? libraryQuery.isPending : discoveringStories
  const loadError = source === 'library'
    ? libraryQuery.isError && !libraryQuery.data
    : scopeQuery.isError || storyQuery.isError
  const filtered = Boolean(search || (source === 'library' ? folderId || tagId || favoriteOnly : assetType))
  const selectedIds = new Set(selected.map((item) => item.mediaObjectId))
  const typeLabels = { character: m.canvas_assets_characters(), scene: m.canvas_assets_scenes(), prop: m.canvas_assets_props() }

  const toggle = (choice: CanvasAssetChoice) => {
    setPreview(choice)
    setError(undefined)
    setSelected((current) => current.some((item) => item.mediaObjectId === choice.mediaObjectId)
      ? current.filter((item) => item.mediaObjectId !== choice.mediaObjectId)
      : capacity === 1 ? [choice] : current.length < capacity ? [...current, choice] : current)
  }
  const resetFilters = () => {
    setSearch('')
    setDebouncedSearch('')
    setFolderId('')
    setTagId('')
    setFavoriteOnly(false)
    setAssetType('')
    searchRef.current?.focus()
  }
  const submit = async () => {
    if (submittingRef.current || !selected.length) return
    submittingRef.current = true
    setSubmitting(true)
    setError(undefined)
    try {
      // Story assets may still reference removed media. Verify every selection before changing the form.
      const media = await Promise.allSettled(selected.map((choice) => getMediaObject(choice.mediaObjectId)))
      const unavailable = selected.filter((_, index) => {
        const result = media[index]
        return result?.status !== 'fulfilled' || result.value.item.status !== 'ready' || result.value.item.kind !== descriptor.kind
      })
      if (unavailable.length) {
        throw new AssetSelectionError(m.canvas_assets_unavailable_named({ names: unavailable.map((choice) => choice.name).join('、') }))
      }
      onAdd(selected)
      for (const choice of selected) {
        if (choice.libraryAssetId) void recordAssetUse(choice.libraryAssetId)
          .then(() => queryClient.invalidateQueries({ queryKey: assetKeys.all }))
          .catch(() => undefined) // Usage counters must not block an already attached reference.
      }
      onClose()
    } catch (cause) {
      setError(cause instanceof AssetSelectionError ? cause.message : m.canvas_assets_attach_failed())
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !submittingRef.current) onClose() }}>
      <DialogContent className="nodrag nopan nowheel flex h-[min(680px,90dvh)] max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl"
        data-mina-canvas-ignore="true"
        onOpenAutoFocus={(event) => { event.preventDefault(); searchRef.current?.focus() }}
        onCloseAutoFocus={(event) => { event.preventDefault(); returnFocus() }}
        onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}>
        <div className="space-y-2 px-5 pb-4 pt-5 pr-12">
          <DialogTitle className="font-semibold">{m.canvas_assets_choose()}</DialogTitle>
          <DialogDescription className="text-xs">{m.canvas_assets_destination({ label: descriptor.label, kind: kindLabel })}</DialogDescription>
        </div>
        <div className="space-y-3 px-5 pb-4">
          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex rounded-md bg-muted p-0.5" role="group" aria-label={m.canvas_assets_source()}>
              {([...(hasStorySource ? ['story'] as const : []), 'library'] as const).map((value) => (
                <button type="button" key={value} aria-pressed={source === value}
                  className={cn('h-8 rounded-sm px-3 text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft)', source === value ? 'bg-raised font-medium text-foreground' : 'text-muted-foreground')}
                  onClick={() => { setSource(value); setError(undefined); searchRef.current?.focus() }}>
                  {value === 'library' ? m.canvas_assets_global() : m.canvas_assets_story()}
                </button>
              ))}
            </div>
            <span className="hidden text-xs text-muted-foreground sm:block">{source === 'library' ? m.canvas_assets_global_hint() : scope?.type === 'project' ? m.canvas_assets_project_hint() : m.canvas_assets_workflow_hint()}</span>
          </div>
          <div className="relative">
            <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-2 size-4 text-muted-foreground" />
            <Input ref={searchRef} aria-label={m.assets_search_label()} className="h-8 pl-9 pr-9" maxLength={200} value={search}
              placeholder={source === 'library' ? m.canvas_assets_search_global() : m.canvas_assets_search_story()}
              onChange={(event) => setSearch(event.target.value)} />
            {search ? <button type="button" aria-label={m.assets_clear_search()} className="absolute right-1 top-0.5 grid size-7 place-items-center rounded-sm text-muted-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft)"
              onClick={() => { setSearch(''); searchRef.current?.focus() }}><X aria-hidden="true" className="size-4" /></button> : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {source === 'library' ? <>
              <SelectField
                className={assetPickerSelectClassName}
                aria-label={m.assets_folder()}
                value={String(folderId)}
                onValueChange={(nextValue) => setFolderId(nextValue)}
                options={[{ value: "", label: m.canvas_assets_all_folders() }, ...(foldersQuery.data?.items ?? []).map((folder) => ({ value: String(folder.id), label: folder.name }))]}
              />
              <SelectField
                className={assetPickerSelectClassName}
                aria-label={m.assets_filter_tags()}
                value={String(tagId)}
                onValueChange={(nextValue) => setTagId(nextValue)}
                options={[{ value: "", label: m.canvas_assets_all_tags() }, ...(tagsQuery.data?.items ?? []).map((tag) => ({ value: String(tag.id), label: tag.name }))]}
              />
              <Button type="button" variant="ghost" size="sm" className={cn('h-8 text-xs', favoriteOnly && 'bg-accent')} aria-pressed={favoriteOnly} onClick={() => setFavoriteOnly(!favoriteOnly)}>
                <Star aria-hidden="true" className={cn('size-3.5', favoriteOnly && 'fill-current')} />{m.assets_favorites()}
              </Button>
            </> : <div className="flex gap-1" role="group" aria-label={m.canvas_assets_story_type()}>
              {(['', 'character', 'scene', 'prop'] as const).map((type) => <Button key={type} type="button" size="sm" variant="ghost" aria-pressed={assetType === type}
                className={cn('h-8 text-xs', assetType === type && 'bg-accent')} onClick={() => setAssetType(type)}>{type ? typeLabels[type] : m.canvas_assets_all()}</Button>)}
            </div>}
            {filtered ? <Button type="button" variant="ghost" size="sm" className="ml-auto h-8 text-xs text-muted-foreground" onClick={resetFilters}>{m.canvas_assets_reset()}</Button> : null}
          </div>
        </div>
        <div className="flex min-h-0 flex-1 border-y border-border">
          <div className="min-w-0 flex-1 overflow-y-auto p-4" aria-busy={loading || (source === 'library' && libraryQuery.isFetching)}>
            {loadError ? <div className="flex h-full flex-col items-center justify-center gap-3 text-center" role="alert">
              <p className="text-sm">{m.canvas_assets_load_failed()}</p>
              <Button variant="outline" onClick={() => {
                if (source === 'library') void libraryQuery.refetch()
                else if (scopeQuery.isError) void scopeQuery.refetch()
                else void storyQuery.refetch()
              }}>{m.canvas_assets_retry()}</Button>
            </div> : loading ? <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" role="status" aria-label={m.canvas_assets_loading()}>
              {Array.from({ length: 6 }, (_, index) => <div key={index} className="h-40 animate-pulse rounded-md bg-muted motion-reduce:animate-none" />)}
            </div> : choices.length === 0 ? <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
              <Library aria-hidden="true" className="mb-1 size-5 text-muted-foreground" />
              <p className="text-sm font-medium">{filtered ? m.canvas_assets_no_matches() : m.canvas_assets_empty({ kind: kindLabel })}</p>
              <p className="max-w-sm text-xs leading-5 text-muted-foreground">{filtered ? m.canvas_assets_no_matches_hint() : source === 'library' ? m.canvas_assets_empty_global_hint() : m.canvas_assets_empty_story_hint()}</p>
              {filtered ? <Button className="mt-2" variant="outline" onClick={resetFilters}>{m.canvas_assets_reset()}</Button> : null}
              {source === 'story' ? <Button variant="ghost" onClick={() => setSource('library')}>{m.canvas_assets_browse_global()}</Button> : null}
            </div> : <>
              <div className="mb-3 flex items-center justify-between text-xs text-muted-foreground" aria-live="polite">
                <span>{m.canvas_assets_result_count({ count: choices.length })}</span>
                {source === 'library' && search.trim() !== debouncedSearch ? <Loader2 className="size-3.5 animate-spin" aria-label={m.canvas_assets_loading()} /> : null}
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {visibleChoices.map((choice) => {
                  const checked = selectedIds.has(choice.mediaObjectId)
                  const alreadyAdded = attached.has(choice.mediaObjectId)
                  const disabled = submitting || alreadyAdded || (!checked && capacity !== 1 && selected.length >= capacity) || capacity === 0
                  return <button key={choice.id} type="button" aria-pressed={checked} aria-label={`${choice.name}${choice.detail ? ` · ${choice.detail}` : ''}${alreadyAdded ? ` · ${m.canvas_assets_already_added()}` : ''}`}
                    className={cn(choiceClassName, checked && 'border-primary bg-primary/5')} disabled={disabled}
                    title={alreadyAdded ? m.canvas_assets_already_added() : disabled ? m.canvas_assets_limit({ count: capacity }) : choice.name}
                    onClick={() => toggle(choice)}>
                    <span className="relative grid aspect-[4/3] w-full place-items-center overflow-hidden bg-muted p-1">
                      <AssetMediaPreview mediaObjectId={choice.mediaObjectId} kind={choice.kind} name={choice.name} />
                      <span className={cn('absolute right-2 top-2 grid size-5 place-items-center rounded-sm border', checked || alreadyAdded ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background')}>
                        {checked || alreadyAdded ? <Check aria-hidden="true" className="size-3.5" /> : null}
                      </span>
                      {choice.primary ? <span className="absolute bottom-1.5 left-1.5 rounded-sm bg-background px-1.5 py-0.5 text-micro text-muted-foreground">{m.canvas_assets_primary()}</span> : null}
                    </span>
                    <span className="w-full space-y-1 p-2.5">
                      <span className="block truncate text-xs font-medium">{choice.name}</span>
                      <span className="block truncate text-micro text-muted-foreground">{alreadyAdded ? m.canvas_assets_already_added() : choice.detail || (choice.assetType ? typeLabels[choice.assetType] : kindLabel)}</span>
                    </span>
                  </button>
                })}
              </div>
            </>}
            {source === 'library' && libraryQuery.hasNextPage ? <div className="mt-4 text-center">
              <Button variant="outline" disabled={libraryQuery.isFetching} onClick={() => void libraryQuery.fetchNextPage()}>
                {libraryQuery.isFetchingNextPage ? m.assets_loading_more() : libraryQuery.isFetchNextPageError ? m.canvas_assets_retry() : m.assets_load_more()}
              </Button>
            </div> : null}
            {source === 'story' && choices.length > storyVisibleCount ? <div className="mt-4 text-center">
              <Button variant="outline" onClick={() => setStoryVisibleCount((count) => count + 36)}>{m.assets_load_more()}</Button>
            </div> : null}
            {preview ? <details className="mt-4 rounded-md bg-muted p-3 md:hidden">
              <summary className="cursor-pointer text-xs font-medium outline-none hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft)">{m.canvas_assets_preview_details()}</summary>
              <div className="mt-3 grid h-40 grid-rows-[minmax(0,1fr)] place-items-center">
                <AssetMediaPreview key={preview.mediaObjectId} mediaObjectId={preview.mediaObjectId} kind={preview.kind} name={preview.name} controls />
              </div>
              <p className="mt-2 text-xs font-medium">{preview.name}</p>
              <p className="mt-1 break-words text-xs leading-5 text-muted-foreground">{[preview.detail, preview.description].filter(Boolean).join(' · ')}</p>
            </details> : null}
          </div>
          <aside className="hidden w-56 shrink-0 overflow-y-auto border-l border-border p-4 md:block">
            {preview ? <>
              <div className="mb-4 grid aspect-square place-items-center overflow-hidden rounded-md bg-muted p-1">
                <AssetMediaPreview key={preview.mediaObjectId} mediaObjectId={preview.mediaObjectId} kind={preview.kind} name={preview.name} controls />
              </div>
              <p className="break-words text-sm font-medium">{preview.name}</p>
              <p className="mt-1 break-words text-xs leading-5 text-muted-foreground">{preview.detail}</p>
              <p className="mt-3 whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground">{preview.description}</p>
            </> : <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-muted-foreground">
              <Search aria-hidden="true" className="size-5" />
              <p className="text-xs leading-5">{m.canvas_assets_preview_hint()}</p>
            </div>}
          </aside>
        </div>
        {selected.length > 0 ? <div className="flex max-h-20 flex-wrap gap-1.5 overflow-y-auto px-5 pt-3" aria-label={m.canvas_assets_selected({ count: selected.length })}>
          {selected.map((choice) => <button key={choice.mediaObjectId} type="button" disabled={submitting} title={[choice.name, choice.detail].filter(Boolean).join(' · ')}
            className="flex max-w-44 items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft)"
            aria-label={m.canvas_assets_deselect({ name: [choice.name, choice.assetType && choice.detail].filter(Boolean).join(' · ') })} onClick={() => setSelected((current) => current.filter((item) => item.mediaObjectId !== choice.mediaObjectId))}>
            <span className="truncate">{[choice.name, choice.assetType && choice.detail].filter(Boolean).join(' · ')}</span><X aria-hidden="true" className="size-3 shrink-0" />
          </button>)}
        </div> : null}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="min-w-0 flex-1 text-xs text-muted-foreground" aria-live="polite">
            {error ? <p className="text-destructive" role="alert">{error}</p> : <>
              <span className="mr-2 inline-block whitespace-nowrap">{m.canvas_assets_selected({ count: selected.length })}</span>
              {descriptor.maxItems !== undefined ? <span className="inline-block whitespace-nowrap">{m.canvas_assets_limit({ count: capacity })}</span> : null}
            </>}
          </div>
          <Button type="button" variant="ghost" disabled={submitting} onClick={onClose}>{m.canvas_assets_cancel()}</Button>
          <Button type="button" disabled={submitting || !selected.length || selected.length > capacity || selected.some((choice) => attached.has(choice.mediaObjectId))} onClick={() => void submit()}>
            {submitting ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null}
            {submitting ? m.canvas_assets_adding() : m.canvas_assets_add({ count: selected.length })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
