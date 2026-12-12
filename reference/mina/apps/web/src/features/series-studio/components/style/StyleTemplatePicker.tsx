import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronLeft, ChevronRight, Images, Loader2, Search } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Badge } from '@mina/ui/components/badge'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import type { StyleLibraryItem } from '@mina/contracts/modules/style-library'
import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { applyStyleLibrary, listStyleLibrary, listStyleLibraryTags } from '../../api/style-library.client'
import { styleLibraryKeys } from '../../api/style-library-keys'
import { StyleLibraryImage } from '../../../../components/media/style-library-image'

type Props = {
  projectId: string
  currentSummary?: string
  onBeforeApply(): Promise<number | undefined>
  onApplied(): void
}

export function StyleTemplatePicker({ projectId, currentSummary, onBeforeApply, onApplied }: Props) {
  const m = useMessages(), client = useQueryClient()
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [selectedTag, setSelectedTag] = useState(''), [error, setError] = useState(''), [preparing, setPreparing] = useState(false), [railEdges, setRailEdges] = useState({ left: true, right: false })
  const rail = useRef<HTMLDivElement>(null)
  const list = useQuery({ queryKey: styleLibraryKeys.list(), queryFn: () => listStyleLibrary(), staleTime: 300_000 })
  const items = list.data?.items ?? []
  const tags = useQuery({ queryKey: [...styleLibraryKeys.all, 'tags'], queryFn: listStyleLibraryTags, staleTime: 300_000 })
  const categories = tags.data?.items ?? []
  const filtered = useMemo(() => items.filter(item =>
    (!query.trim() || `${item.name} ${item.summary}`.toLowerCase().includes(query.toLowerCase()))
    && (!selectedTag || item.tags.some(tag => tag.id === selectedTag))), [items, query, selectedTag])
  const apply = useMutation({
    mutationFn: ({ item, version }: { item: StyleLibraryItem; version?: number }) => applyStyleLibrary(item.id, projectId, { ...(version !== undefined ? { expectedVersion: version } : {}) }),
    onError: reason => setError(getErrorMessage(reason)),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['style-profile', 'project', projectId] }); setOpen(false); setError(''); onApplied() },
  })
  const applyItem = async (item: StyleLibraryItem) => {
    if (preparing || apply.isPending) return
    setError(''); setPreparing(true)
    try { const version = await onBeforeApply(); await apply.mutateAsync({ item, ...(version !== undefined ? { version } : {}) }) }
    catch (reason) { setError(getErrorMessage(reason)) }
    finally { setPreparing(false) }
  }
  useEffect(() => { if (!open) { setQuery(''); setSelectedTag(''); setError('') } }, [open])
  const updateRailEdges = () => {
    const element = rail.current
    if (!element) return
    setRailEdges({ left: element.scrollLeft <= 1, right: element.scrollLeft + element.clientWidth >= element.scrollWidth - 1 })
  }
  useEffect(() => {
    const element = rail.current
    if (!element) return
    updateRailEdges()
    const observer = new ResizeObserver(updateRailEdges)
    observer.observe(element)
    return () => observer.disconnect()
  }, [items.length])
  const moveRail = (direction: number) => rail.current?.scrollBy({ left: direction * 360, behavior: 'smooth' })
  const busy = preparing || apply.isPending

  const descriptionTooltip = (item: StyleLibraryItem, hint: string) => <div className="grid gap-1.5"><span className="font-semibold">{item.name}</span><span className="whitespace-pre-wrap text-xs leading-5">{item.summary}</span><span className="border-t border-border pt-1 text-xs text-muted-foreground">{hint}</span></div>

  if (list.data && items.length === 0) return null

  return <>
    <section className="grid gap-2 border-b border-border px-3 py-2" aria-labelledby="style-template-heading">
      <div className="flex items-center gap-2"><h3 id="style-template-heading" className="min-w-0 flex-1 text-xs font-semibold">{m.style_library_rail_title()}</h3><Button size="xs" variant="ghost" onClick={() => setOpen(true)}><Images aria-hidden />{m.style_library_browse()}</Button></div>
      <div className="group/rail relative min-w-0">
        {!railEdges.left && items.length ? <Button aria-label={m.style_library_previous()} className="pointer-events-none absolute left-1 top-1/2 z-10 -translate-y-1/2 border-transparent bg-foreground/75 text-background opacity-0 shadow-floating transition-opacity hover:bg-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/rail:pointer-events-auto group-hover/rail:opacity-100 group-focus-within/rail:pointer-events-auto group-focus-within/rail:opacity-100" onClick={() => moveRail(-1)} size="icon-sm" title={m.style_library_previous()} variant="secondary"><ChevronLeft aria-hidden className="size-4" /></Button> : null}
        <div ref={rail} onScroll={updateRailEdges} className="flex min-w-0 gap-2 overflow-x-auto px-9 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {list.isPending ? <div className="flex h-20 items-center gap-2 text-xs text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />{m.style_library_loading()}</div> : null}
          {!list.isPending ? items.slice(0, 12).map(item => <HoverTooltip contentClassName="max-h-[min(60dvh,24rem)] overflow-y-auto" key={item.id} side="top" label={descriptionTooltip(item, m.style_library_apply_hint())}><StylePreviewCard item={item} className="w-40 shrink-0" imageClassName="aspect-[3/2]" nameClassName="truncate px-2 py-1.5 text-xs font-medium" applied={currentSummary === item.summary} busy={busy} onApply={() => void applyItem(item)} /></HoverTooltip>) : null}
        </div>
        {!railEdges.right && items.length ? <Button aria-label={m.style_library_next()} className="pointer-events-none absolute right-1 top-1/2 z-10 -translate-y-1/2 border-transparent bg-foreground/75 text-background opacity-0 shadow-floating transition-opacity hover:bg-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/rail:pointer-events-auto group-hover/rail:opacity-100 group-focus-within/rail:pointer-events-auto group-focus-within/rail:opacity-100" onClick={() => moveRail(1)} size="icon-sm" title={m.style_library_next()} variant="secondary"><ChevronRight aria-hidden className="size-4" /></Button> : null}
      </div>
      {error && !open ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </section>

    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent closeLabel={m.style_library_close()} className="flex h-[min(760px,calc(100dvh-2rem))] w-[min(1040px,calc(100vw-2rem))] max-h-none max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none">
        <DialogHeader className="shrink-0 border-b border-border px-5 py-4">
          <DialogTitle>{m.style_library_dialog_title()}</DialogTitle><DialogDescription>{m.style_library_dialog_description()}</DialogDescription>
          <div className="relative mt-3"><Search aria-hidden className="absolute left-2.5 top-2 size-4 text-muted-foreground" /><Input className="h-8 pl-8" onChange={event => setQuery(event.target.value)} placeholder={m.style_library_search()} value={query} /></div>
          <div className="flex gap-1 overflow-x-auto pt-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"><Button aria-pressed={!selectedTag} onClick={() => setSelectedTag('')} size="sm" variant={!selectedTag ? 'secondary' : 'ghost'}>{m.style_library_all_categories()}</Button>{categories.map(tag => { const hasItems = items.some(item => item.tags.some(itemTag => itemTag.id === tag.id)); return <Button aria-pressed={selectedTag === tag.id} disabled={!hasItems} key={tag.id} onClick={() => setSelectedTag(current => current === tag.id ? '' : tag.id)} size="sm" variant={selectedTag === tag.id ? 'secondary' : 'ghost'}>{tag.label}</Button> })}</div>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {filtered.map(item => <HoverTooltip className="w-full" contentClassName="max-h-[min(60dvh,24rem)] overflow-y-auto" key={item.id} side="top" label={descriptionTooltip(item, m.style_library_apply_hint())}><StylePreviewCard item={item} className="w-full" imageClassName="aspect-[3/2]" applied={currentSummary === item.summary} busy={busy} onApply={() => void applyItem(item)}>
              <div className="grid h-[76px] grid-rows-[20px_32px_16px] gap-1 p-2"><span className="truncate text-sm font-medium">{item.name}</span><span className="line-clamp-2 overflow-hidden text-xs leading-4 text-muted-foreground">{item.summary}</span><div className="flex min-w-0 gap-1 overflow-hidden">{item.tags.slice(0, 2).map(tag => <Badge className="max-w-24 truncate" key={tag.id} variant="secondary">{tag.label}</Badge>)}</div></div>
            </StylePreviewCard></HoverTooltip>)}
          </div>
          {!filtered.length && !list.isPending ? <p className="py-12 text-center text-sm text-muted-foreground">{m.style_library_empty()}</p> : null}
        </div>
        {busy ? <div role="status" className="flex h-9 shrink-0 items-center gap-2 border-t border-border px-4 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" aria-hidden />{m.style_library_applying()}</div> : null}
        {error ? <p role="alert" className="shrink-0 border-t border-border px-4 py-2 text-xs text-destructive">{error}</p> : null}
      </DialogContent>
    </Dialog>
  </>
}

function StylePreviewCard({ item, className, imageClassName, nameClassName, applied, busy, onApply, children }: {
  item: StyleLibraryItem
  className: string
  imageClassName: string
  nameClassName?: string
  applied: boolean
  busy: boolean
  onApply(): void
  children?: ReactNode
}) {
  const m = useMessages()
  const images = item.media
  const [start, setStart] = useState(0)
  const visible = images.length ? [images[start % images.length]!] : []
  const move = (direction: number) => setStart(index => (index + direction + images.length) % images.length)
  const imageCenter = nameClassName ? 'calc((100% - 30px) / 2)' : 'calc((100% - 76px) / 2)'
  const imageBottom = nameClassName ? '36px' : '82px'
  return <div className={`group relative overflow-hidden rounded-md border border-border bg-background text-left transition-colors hover:border-primary ${className}`}>
    <button type="button" disabled={busy} onClick={onApply} aria-label={m.style_library_apply_template({ name: item.name })} className="group block w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(--ring-soft) disabled:cursor-wait disabled:opacity-60">
      <div className={`overflow-hidden bg-muted ${imageClassName}`}>
        <StyleLibraryImage src={visible[0]?.url} />
      </div>
      {applied ? <span className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-background text-foreground"><Check className="size-3" aria-hidden /></span> : null}
      <div className={nameClassName ?? 'grid h-[76px] grid-rows-[20px_32px_16px] gap-1 p-2'}>{children ?? <span className="truncate">{item.name}</span>}</div>
    </button>
    {images.length > 1 ? <>
      <Button aria-label={m.style_library_previous_preview()} className="absolute left-1.5 z-10 size-7 -translate-y-1/2 border-transparent bg-foreground/75 text-background opacity-0 shadow-floating transition-opacity hover:bg-foreground focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100" disabled={busy} onClick={() => move(-1)} size="icon-sm" style={{ top: imageCenter }} title={m.style_library_previous_preview()} type="button" variant="secondary"><ChevronLeft aria-hidden className="size-4" /></Button>
      <Button aria-label={m.style_library_next_preview()} className="absolute right-1.5 z-10 size-7 -translate-y-1/2 border-transparent bg-foreground/75 text-background opacity-0 shadow-floating transition-opacity hover:bg-foreground focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100" disabled={busy} onClick={() => move(1)} size="icon-sm" style={{ top: imageCenter }} title={m.style_library_next_preview()} type="button" variant="secondary"><ChevronRight aria-hidden className="size-4" /></Button>
      <span aria-live="polite" className="pointer-events-none absolute right-1.5 rounded-sm border-transparent bg-foreground/75 px-1.5 py-0.5 text-[11px] tabular-nums text-background opacity-0 shadow-floating transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" style={{ bottom: imageBottom }}>{((start % images.length) + 1)} / {images.length}</span>
    </> : null}
  </div>
}
