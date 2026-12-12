import { useEffect, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { MarketTag, MarketTagScope, SaveMarketTag } from '@mina/contracts/modules/market'
import { Loader2, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Switch } from '@mina/ui/components/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../../app/i18n-provider'
import { NumberStepper } from '../../../../components/form/NumberStepper'
import { getErrorMessage } from '../../../../lib/http'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { createAdminTag, deleteAdminTag, listAdminTags, updateAdminTag } from '../../api/market.client'
import { marketKeys } from '../../api/market-keys'
import { useIsAdmin } from '../../hooks/use-market'
import { MarketEmptyState } from '../market-empty-state'
import { MarketTagChip } from '../market-tag-chip'

const segment = 'h-7 flex-1 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'
type Editing = { tag?: MarketTag }

/**
 * Tags read as a plain list — the two names, where they apply, their order — and change in one small
 * dialog. The on/off switch stays in the row; permanent deletion gets a separate confirmation.
 */
export function AdminMarketTagsPage() {
  const { messages: m } = useI18n()
  const admin = useIsAdmin()
  const queryClient = useQueryClient()
  const tags = useQuery({ queryKey: marketKeys.adminTags(), queryFn: listAdminTags, enabled: admin })
  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: marketKeys.admin() }),
      queryClient.invalidateQueries({ queryKey: marketKeys.all }),
    ])
  }
  const toggle = useMutation({ mutationFn: ({ id, input }: { id: string; input: SaveMarketTag }) => updateAdminTag(id, input), onSuccess: invalidate, onError: error => toast.error(getErrorMessage(error)) })
  const [editing, setEditing] = useState<Editing>()
  const [deleting, setDeleting] = useState<MarketTag>()
  const remove = useMutation({
    mutationFn: (id: string) => deleteAdminTag(id),
    onSuccess: async () => { setDeleting(undefined); toast.success(m.admin_market_tag_deleted()); await invalidate() },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const items = [...(tags.data ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.nameZhHans.localeCompare(b.nameZhHans))
  const scopeLabel = (scope: MarketTagScope) => scope === 'both' ? m.admin_market_scope_both() : scope === 'script' ? m.market_kind_script() : m.market_kind_studio()
  return <AdminPageShell access="operate" title={m.admin_market_tags_title()} description={m.admin_market_tags_description()}>
    <section className="min-w-0 overflow-hidden rounded-md border border-border">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-2.5">
        <span className="text-caption text-muted-foreground">{tags.data ? m.admin_market_tags_count({ total: items.length, enabled: items.filter(tag => tag.enabled).length }) : ''}</span>
        <Button size="sm" className="ml-auto" onClick={() => setEditing({})}><Plus aria-hidden="true" />{m.admin_market_tag_add()}</Button>
      </div>
      {tags.isPending ? <div className="grid gap-2 p-3"><Skeleton className="h-11" /><Skeleton className="h-11" /></div> : null}
      {tags.isError ? <p role="alert" className="m-0 p-4 text-sm text-destructive">{getErrorMessage(tags.error)}</p> : null}
      {tags.data && !items.length ? <MarketEmptyState compact mark="add" title={m.admin_market_tags_empty()} description={m.admin_market_tags_empty_hint()} /> : null}
      {items.length ? <div className="overflow-x-auto"><Table className="min-w-[40rem]">
        <TableHeader><TableRow className="hover:bg-transparent">
          {[m.admin_market_tag_name(), m.admin_market_tag_scope(), m.admin_market_tag_order(), m.admin_market_tag_enabled(), ''].map((label, index) =>
            <TableHead key={index} className="h-9 px-4 text-xs font-normal text-muted-foreground">{label}</TableHead>)}
        </TableRow></TableHeader>
        <TableBody>{items.map(tag => <TableRow key={tag.id} className="group hover:bg-accent">
          <TableCell className="px-4 py-2.5">
            <span className="grid gap-0.5">
              <span className={cn('text-sm font-medium', tag.enabled ? 'text-foreground' : 'text-muted-foreground')}>{tag.nameZhHans}</span>
              <span className="text-xs text-muted-foreground">{tag.nameEn}</span>
            </span>
          </TableCell>
          <TableCell className="px-4 text-caption text-foreground-secondary">{scopeLabel(tag.scope)}</TableCell>
          <TableCell className="px-4 text-caption text-muted-foreground tabular-nums">{tag.sortOrder}</TableCell>
          <TableCell className="px-4">
            <Switch aria-label={m.admin_market_tag_enabled_for({ name: tag.nameZhHans })} checked={tag.enabled}
              disabled={toggle.isPending || remove.isPending}
              onCheckedChange={enabled => toggle.mutate({ id: tag.id, input: { nameZhHans: tag.nameZhHans, nameEn: tag.nameEn, scope: tag.scope, sortOrder: tag.sortOrder, enabled } })} />
          </TableCell>
          <TableCell className="w-20 px-2 text-right">
            <span className="inline-flex items-center gap-1">
              <Button size="icon-sm" variant="ghost" disabled={toggle.isPending || remove.isPending} className="text-muted-foreground hover:text-foreground" aria-label={m.admin_market_tag_edit({ name: tag.nameZhHans })} onClick={() => setEditing({ tag })}><Pencil aria-hidden="true" /></Button>
              <Button size="icon-sm" variant="ghost" disabled={toggle.isPending || remove.isPending} className="text-muted-foreground hover:text-destructive" aria-label={m.admin_market_tag_delete({ name: tag.nameZhHans })} onClick={() => setDeleting(tag)}><Trash2 aria-hidden="true" /></Button>
            </span>
          </TableCell>
        </TableRow>)}</TableBody>
      </Table></div> : null}
    </section>
    <TagDialog editing={editing} nextOrder={(items.at(-1)?.sortOrder ?? -10) + 10} onClose={() => setEditing(undefined)} onSaved={invalidate} />
    <AlertDialog open={Boolean(deleting)} onOpenChange={open => { if (!open && !remove.isPending) setDeleting(undefined) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.admin_market_tag_delete_title()}</AlertDialogTitle>
          <AlertDialogDescription>{m.admin_market_tag_delete_description({ name: deleting?.nameZhHans ?? '' })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>{m.market_cancel()}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={remove.isPending} onClick={event => { event.preventDefault(); if (deleting) remove.mutate(deleting.id) }}>
            {remove.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.admin_market_tag_delete_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </AdminPageShell>
}

function TagDialog({ editing, nextOrder, onClose, onSaved }: { editing: Editing | undefined; nextOrder: number; onClose(): void; onSaved(): Promise<void> }) {
  const { messages: m } = useI18n()
  const [draft, setDraft] = useState<SaveMarketTag>({ nameZhHans: '', nameEn: '', scope: 'both', sortOrder: 0, enabled: true })
  useEffect(() => {
    if (!editing) return
    const tag = editing.tag
    setDraft(tag ? { nameZhHans: tag.nameZhHans, nameEn: tag.nameEn, scope: tag.scope, sortOrder: tag.sortOrder, enabled: tag.enabled }
      : { nameZhHans: '', nameEn: '', scope: 'both', sortOrder: nextOrder, enabled: true })
  }, [editing])
  const save = useMutation({
    mutationFn: () => {
      const input = { ...draft, nameZhHans: draft.nameZhHans.trim(), nameEn: draft.nameEn.trim() }
      return editing?.tag ? updateAdminTag(editing.tag.id, input) : createAdminTag(input)
    },
    onSuccess: async () => { toast.success(m.admin_market_settings_saved()); await onSaved(); onClose() },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const valid = Boolean(draft.nameZhHans.trim() && draft.nameEn.trim())
  return <Dialog open={Boolean(editing)} onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent closeLabel={m.market_close()} className="max-w-md">
      <DialogHeader>
        <DialogTitle>{editing?.tag ? m.admin_market_tag_edit_title() : m.admin_market_tag_add()}</DialogTitle>
        <DialogDescription>{m.admin_market_tag_dialog_hint()}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-5">
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label={m.admin_market_tag_zh()}>
            <Input autoFocus value={draft.nameZhHans} maxLength={40} placeholder={m.admin_market_tag_zh_placeholder()} onChange={event => setDraft({ ...draft, nameZhHans: event.target.value })} />
          </FormField>
          <FormField label={m.admin_market_tag_en()}>
            <Input value={draft.nameEn} maxLength={40} placeholder={m.admin_market_tag_en_placeholder()} onChange={event => setDraft({ ...draft, nameEn: event.target.value })} />
          </FormField>
        </div>
        <FormField label={m.admin_market_tag_scope()} hint={draft.scope === 'script' ? m.admin_market_scope_script_hint() : draft.scope === 'studio' ? m.admin_market_scope_studio_hint() : m.admin_market_scope_both_hint()}>
          <ToggleGroup type="single" size="sm" value={draft.scope ?? 'both'} onValueChange={value => { if (value) setDraft({ ...draft, scope: value as MarketTagScope }) }} className="w-full gap-0.5 rounded-md bg-muted p-0.5">
            <ToggleGroupItem value="both" className={segment}>{m.admin_market_scope_both()}</ToggleGroupItem>
            <ToggleGroupItem value="script" className={segment}>{m.market_kind_script()}</ToggleGroupItem>
            <ToggleGroupItem value="studio" className={segment}>{m.market_kind_studio()}</ToggleGroupItem>
          </ToggleGroup>
        </FormField>
        <FormField label={m.admin_market_tag_order()} hint={m.admin_market_tag_order_hint()}>
          <NumberStepper ariaLabel={m.admin_market_tag_order()} className="w-40" min={0} max={10000} step={10} value={draft.sortOrder} onChange={value => setDraft({ ...draft, sortOrder: value ?? 0 })} />
        </FormField>
        <div className="flex min-h-9 flex-wrap items-center gap-2 border-t border-border pt-4">
          <span className="mr-1 text-xs text-muted-foreground">{m.admin_market_tag_preview()}</span>
          {draft.nameZhHans.trim() || draft.nameEn.trim()
            ? <span aria-hidden="true" className="pointer-events-none flex flex-wrap items-center gap-1">
                {draft.nameZhHans.trim() ? <MarketTagChip tabIndex={-1} active>{draft.nameZhHans.trim()}</MarketTagChip> : null}
                {draft.nameEn.trim() ? <MarketTagChip tabIndex={-1} active>{draft.nameEn.trim()}</MarketTagChip> : null}
              </span>
            : <span className="text-xs text-foreground-quaternary">{m.admin_market_tag_preview_empty()}</span>}
        </div>
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>{m.market_cancel()}</Button>
        <Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.admin_market_save()}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}

/** A labelled control with its explanation under it, the dialog's one field shape. */
function FormField({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="grid gap-1.5">
    <span className="text-xs font-medium text-foreground-secondary">{label}</span>
    {children}
    {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
  </div>
}
