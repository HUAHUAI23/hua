import { Check, FileText, Image, Library, Loader2, Star } from 'lucide-react'
import type { AssetLibraryItemWithRelations } from '@mina/contracts/modules/assets'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@mina/ui/components/select'
import { cn } from '@mina/ui/lib/utils'
import { useDialogReturnFocus } from '../../../hooks/use-dialog-return-focus'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { MediaImage } from '../../../components/media/MediaImage'
import { assetTagLabel } from '../domain/asset-labels'
import { useGlobalAssetPicker } from '../hooks/use-global-asset-picker'

const textKinds = ['text'] as const

/** The same reference surface serves prompts and style conversations. */
export function GlobalAssetPicker({ kinds = textKinds, onSelect, onClose, returnFocus }: {
  kinds?: readonly ('text' | 'image')[]
  onSelect(asset: AssetLibraryItemWithRelations): void | Promise<void>
  returnFocus?: (() => void) | undefined
  onClose(): void
}) {
  const onCloseAutoFocus = useDialogReturnFocus(returnFocus)
  const m = useMessages()
  const picker = useGlobalAssetPicker(kinds, onSelect, onClose)
  const items = picker.assets.data?.pages.flatMap(page => page.items) ?? []
  const pending = picker.choose.isPending
  const selected = picker.selected
  const filtered = Boolean(picker.search || picker.tagId || picker.folderId || picker.favoriteOnly)
  const reset = () => { picker.setSearch(''); picker.setTagId(''); picker.setFolderId(''); picker.setFavoriteOnly(false); picker.setSelected(undefined) }
  return <Dialog open onOpenChange={open => { if (!open && !pending) onClose() }}>
    <DialogContent onCloseAutoFocus={onCloseAutoFocus} closeLabel={m.common_cancel()} className="nodrag nopan nowheel flex h-[min(680px,90dvh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl"
      data-mina-canvas-ignore="true" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      <DialogHeader className="gap-2 px-5 pt-5 pb-4 pr-12">
        <DialogTitle>{m.canvas_assets_global()}</DialogTitle>
        <DialogDescription>{kinds.length === 1 && kinds[0] === 'text' ? m.assets_reference_text_hint() : m.assets_reference_hint()}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 px-5 pb-4">
        {kinds.length > 1 ? <div role="group" aria-label={m.assets_filter_kind()} className="flex w-fit gap-0.5 rounded-md bg-muted p-0.5">
          {kinds.map(kind => <Button key={kind} variant="ghost" type="button" disabled={pending} aria-pressed={kind === picker.kind} className={cn(kind === picker.kind && 'bg-background')}
            onClick={() => { picker.setKind(kind); picker.setSelected(undefined); picker.choose.reset() }}>
            {kind === 'text' ? <FileText aria-hidden /> : <Image aria-hidden />}{kind === 'text' ? m.assets_kind_text() : m.assets_kind_image()}
          </Button>)}
        </div> : null}
        <Input autoFocus type="search" aria-label={m.assets_search_label()} placeholder={m.assets_search_placeholder()} maxLength={200} value={picker.search} disabled={pending}
          onChange={event => { picker.setSearch(event.target.value); picker.setSelected(undefined) }} />
        <div className="flex flex-wrap gap-2">
          <Select disabled={pending} value={picker.folderId || '__all'} onValueChange={value => { picker.setFolderId(value === '__all' ? '' : value); picker.setSelected(undefined) }}>
            <SelectTrigger aria-label={m.assets_folder()} className="w-40"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="__all">{m.canvas_assets_all_folders()}</SelectItem>{picker.folders.data?.items.map(folder => <SelectItem key={folder.id} value={folder.id}>{folder.name}</SelectItem>)}</SelectContent>
          </Select>
          <Select disabled={pending} value={picker.tagId || '__all'} onValueChange={value => { picker.setTagId(value === '__all' ? '' : value); picker.setSelected(undefined) }}>
            <SelectTrigger aria-label={m.assets_filter_tags()} className="w-40"><SelectValue /></SelectTrigger>
            <SelectContent><SelectItem value="__all">{m.canvas_assets_all_tags()}</SelectItem>{picker.tags.data?.items.map(tag => <SelectItem key={tag.id} value={tag.id}>{assetTagLabel(tag, m)}</SelectItem>)}</SelectContent>
          </Select>
          <Button type="button" variant="ghost" disabled={pending} aria-pressed={picker.favoriteOnly} className={cn(picker.favoriteOnly && 'bg-accent')} onClick={() => { picker.setFavoriteOnly(!picker.favoriteOnly); picker.setSelected(undefined) }}><Star aria-hidden />{m.assets_favorites()}</Button>
          {filtered ? <Button type="button" variant="ghost" disabled={pending} onClick={reset}>{m.canvas_assets_reset()}</Button> : null}
        </div>
      </div>
      <div className="flex min-h-0 flex-1 border-y border-border">
        <div className="min-w-0 flex-1 overflow-y-auto p-4" aria-busy={picker.assets.isFetching}>
          {picker.assets.isPending ? <div role="status" aria-label={m.canvas_assets_loading()} className="grid h-full place-items-center"><Loader2 className="size-5 animate-spin" /></div>
            : picker.assets.isError && !picker.assets.data ? <div role="alert" className="grid justify-items-center gap-3 py-10"><p>{m.canvas_assets_load_failed()}</p><Button variant="outline" onClick={() => void picker.assets.refetch()}>{m.canvas_assets_retry()}</Button></div>
              : !items.length ? <div className="grid justify-items-center gap-2 px-4 py-12 text-center"><Library className="size-5 text-muted-foreground" aria-hidden /><p className="text-sm">{m.assets_reference_empty()}</p><p className="text-xs leading-5 text-muted-foreground">{m.assets_reference_empty_hint()}</p>{filtered ? <Button variant="outline" onClick={reset}>{m.canvas_assets_reset()}</Button> : null}</div>
                : <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{items.map(item => <Button key={item.id} type="button" variant="ghost" disabled={pending} aria-pressed={selected?.id === item.id}
                  className={cn('relative h-auto min-w-0 flex-col items-stretch gap-0 overflow-hidden whitespace-normal rounded-md border border-border p-0 text-left font-normal', selected?.id === item.id && 'border-primary bg-accent')}
                  onClick={() => { picker.setSelected(item); picker.choose.reset() }}>
                  <span className="relative block aspect-[4/3] overflow-hidden bg-muted">
                    {item.textContent !== undefined ? <span className="line-clamp-5 whitespace-pre-wrap break-words p-3 text-xs leading-5 text-muted-foreground">{item.textContent}</span>
                      : item.mediaObject ? <MediaImage alt={item.displayName} className="size-full object-cover" source={{ type: 'media', media: { mediaObjectId: item.mediaObject.id, url: item.mediaObject.url } }} loading="lazy" /> : null}
                    {selected?.id === item.id ? <span className="absolute top-2 right-2 rounded-sm bg-primary p-0.5 text-primary-foreground"><Check className="size-4" /></span> : null}
                  </span>
                  <span className="grid min-w-0 gap-1 p-2.5"><span className="truncate text-xs font-medium">{item.displayName}</span><span className="truncate text-micro text-muted-foreground">{item.tags.map(tag => assetTagLabel(tag, m)).join(' · ') || (item.textContent !== undefined ? m.assets_kind_text() : m.assets_kind_image())}</span></span>
                </Button>)}</div>}
          {picker.assets.hasNextPage ? <div className="mt-4 text-center"><Button variant="outline" disabled={picker.assets.isFetching} onClick={() => void picker.assets.fetchNextPage()}>{picker.assets.isFetchNextPageError ? m.canvas_assets_retry() : m.assets_load_more()}</Button></div> : null}
        </div>
        <aside className="hidden w-64 shrink-0 overflow-y-auto border-l border-border p-4 md:block">
          {selected ? <><p className="mb-3 break-words text-sm font-medium">{selected.displayName}</p>
            {selected.textContent !== undefined ? <p className="whitespace-pre-wrap break-words text-caption leading-6 text-muted-foreground">{selected.textContent}</p>
              : selected.mediaObject ? <MediaImage alt={selected.displayName} className="w-full rounded-md object-contain" source={{ type: 'media', media: { mediaObjectId: selected.mediaObject.id, url: selected.mediaObject.url } }} /> : null}
          </> : <p className="text-xs leading-5 text-muted-foreground">{m.canvas_assets_preview_hint()}</p>}
        </aside>
      </div>
      {selected?.textContent !== undefined ? <Collapsible className="mx-5 mt-3 max-h-28 overflow-y-auto rounded-md bg-muted p-2 md:hidden">
        <CollapsibleTrigger asChild><Button type="button" variant="ghost" size="sm">{m.canvas_assets_preview_details()}</Button></CollapsibleTrigger>
        <CollapsibleContent><p className="mt-2 whitespace-pre-wrap break-words text-xs leading-5">{selected.textContent}</p></CollapsibleContent>
      </Collapsible> : null}
      <div className="px-5 pt-3">{picker.choose.error ? <p role="alert" className="text-xs text-destructive">{getErrorMessage(picker.choose.error, m.canvas_assets_attach_failed())}</p> : null}</div>
      <DialogFooter className="m-0 rounded-none border-0 bg-background px-5 py-4">
        <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>{m.common_cancel()}</Button>
        <Button type="button" disabled={pending || !selected} onClick={() => { if (selected) picker.choose.mutate(selected.id) }}>{pending ? <Loader2 aria-hidden className="animate-spin" /> : null}{m.assets_reference_insert()}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
