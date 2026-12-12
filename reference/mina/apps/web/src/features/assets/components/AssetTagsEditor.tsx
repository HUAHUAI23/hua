import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AssetTag } from '@mina/contracts/modules/assets'
import { Plus } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { assetKeys } from '../api/asset-keys'
import { createAssetTag } from '../api/assets.client'
import { assetTagLabel } from '../domain/asset-labels'

/** Select existing tags or create one inline, shared by text and media assets. */
export function AssetTagsEditor({ tags, value, onChange, onPendingChange, disabled = false }: {
  tags: readonly AssetTag[]
  value: readonly string[]
  onChange(ids: string[]): void
  onPendingChange?(pending: boolean): void
  disabled?: boolean
}) {
  const m = useMessages()
  const client = useQueryClient()
  const [name, setName] = useState('')
  const [created, setCreated] = useState<AssetTag[]>([])
  const add = useMutation({ mutationFn: createAssetTag,
    onMutate: () => onPendingChange?.(true),
    onSettled: () => onPendingChange?.(false),
    onSuccess: tag => {
    setCreated(current => [...current.filter(item => item.id !== tag.id), tag])
    onChange([...new Set([...value, tag.id])].slice(0, 20))
    setName('')
    void client.invalidateQueries({ queryKey: assetKeys.tags() })
  } })
  const all = [...tags, ...created.filter(tag => !tags.some(item => item.id === tag.id))]
  const pending = disabled || add.isPending
  const create = () => {
    if (!name.trim() || pending || value.length >= 20) return
    const existing = all.find(tag => tag.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase())
    if (existing) { onChange([...new Set([...value, existing.id])]); setName('') }
    else add.mutate({ name: name.trim() })
  }
  return <div className="grid gap-2">
    <Label>{m.assets_filter_tags()}</Label>
    <p className="m-0 text-xs leading-5 text-muted-foreground">{m.assets_tags_hint()}</p>
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={m.assets_filter_tags()}>
      {all.map(tag => <Button key={tag.id} type="button" size="sm" variant="ghost" aria-pressed={value.includes(tag.id)}
        className={cn('border border-transparent', value.includes(tag.id) && 'border-border bg-accent')}
        disabled={pending || (!value.includes(tag.id) && value.length >= 20)}
        onClick={() => onChange(value.includes(tag.id) ? value.filter(id => id !== tag.id) : [...value, tag.id])}>{assetTagLabel(tag, m)}</Button>)}
    </div>
    <div className="flex gap-2">
      <Input aria-label={m.assets_text_custom_tag()} placeholder={m.assets_text_custom_tag()} value={name} maxLength={60}
        disabled={pending || value.length >= 20} onChange={event => setName(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); create() } }} />
      <Button type="button" variant="outline" disabled={!name.trim() || pending || value.length >= 20} onClick={create}><Plus aria-hidden />{m.assets_text_add_tag()}</Button>
    </div>
    {add.isError ? <p className="m-0 text-xs text-destructive" role="alert">{getErrorMessage(add.error)}</p> : null}
  </div>
}
