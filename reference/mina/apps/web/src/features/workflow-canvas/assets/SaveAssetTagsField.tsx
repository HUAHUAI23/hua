import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, Loader2 } from 'lucide-react'
import type { AssetTag } from '@mina/contracts/modules/assets'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { assetKeys } from '../../assets/api/asset-keys'
import { listAssetTags } from '../../assets/api/assets.client'

const MAX_TAGS = 20

export function SaveAssetTagsField({ disabled, value, onChange }: {
  disabled: boolean
  value: string[]
  onChange(tagIds: string[]): void
}) {
  const m = useMessages()
  const [search, setSearch] = useState('')
  const tags = useQuery({ queryKey: assetKeys.tags(), queryFn: listAssetTags })
  const availableTags = (tags.data?.items ?? []).filter((tag) => !tag.deletedAt)
  const normalizedSearch = search.normalize('NFKC').trim().toLocaleLowerCase()
  const visibleTags = availableTags.filter((tag) => !normalizedSearch
    || `${tag.name} ${tag.slug}`.normalize('NFKC').toLocaleLowerCase().includes(normalizedSearch))
  const hiddenSelected = normalizedSearch
    ? availableTags.filter((tag) => value.includes(tag.id) && !visibleTags.some((candidate) => candidate.id === tag.id))
    : []
  const renderTag = (tag: AssetTag) => {
    const selected = value.includes(tag.id)
    return <button type="button" key={tag.id} aria-pressed={selected} title={tag.name}
      disabled={disabled || (!selected && value.length >= MAX_TAGS)}
      className={cn('inline-flex h-8 max-w-full items-center gap-1.5 rounded-md px-2.5 text-xs outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) disabled:cursor-not-allowed disabled:opacity-45',
        selected ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}
      onClick={() => onChange(selected ? value.filter((id) => id !== tag.id) : [...value, tag.id])}>
      <Check aria-hidden="true" className={cn('size-3.5 shrink-0', !selected && 'invisible')} />
      <span className="truncate">{tag.name}</span>
    </button>
  }

  return <fieldset className="min-w-0 space-y-2" disabled={disabled} aria-busy={tags.isPending}>
    <legend className="mb-2 text-sm font-medium">{m.canvas_assets_tags_label()}</legend>
    {tags.isPending ? <Loader2 aria-label={m.canvas_assets_tags_label()} className="size-4 animate-spin text-muted-foreground" /> : null}
    {tags.isError ? <button type="button" disabled={disabled}
      className="text-xs text-primary hover:underline focus-visible:ring-2 focus-visible:ring-(--ring-soft)"
      onClick={() => void tags.refetch()}>{m.canvas_assets_tags_retry()}</button> : null}
    {availableTags.length > 8 ? <Input value={search} disabled={disabled} maxLength={60}
      aria-label={m.canvas_assets_tags_search()} placeholder={m.canvas_assets_tags_search()}
      onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault() }}
      onChange={(event) => setSearch(event.target.value)} /> : null}
    <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
      {[...hiddenSelected, ...visibleTags].map(renderTag)}
    </div>
    {!tags.isPending && !tags.isError && !visibleTags.length ? <p className="text-xs text-muted-foreground">
      {normalizedSearch ? m.canvas_assets_tags_no_matches() : m.canvas_assets_tags_empty()}
    </p> : null}
    {value.length >= MAX_TAGS ? <p className="text-xs text-muted-foreground" role="status">{m.canvas_assets_tags_limit()}</p> : null}
  </fieldset>
}
