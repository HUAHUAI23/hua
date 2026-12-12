import { useId, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, Loader2, Plus, X } from 'lucide-react'
import type { SystemModelOption, SystemProvider } from '@mina/contracts/modules/admin'
import { Button } from '@mina/ui/components/button'
import { Command, CommandInput, CommandItem, CommandList } from '@mina/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { addSystemModel, getSystemModels } from '../api/system-settings.client'

export const systemModelsQueryKey = ['admin', 'system-models'] as const

/** A saved catalogue entry is distinct from choosing it for the current configuration. */
export function SystemModelPicker({ provider, capability, value, onChange, multiple = false, label, id, required = false, emptyLabel, 'aria-describedby': describedBy }: {
  provider: SystemProvider; capability: SystemModelOption['capability']; value: string[]; onChange(value: string[]): void;
  multiple?: boolean; label: string; id?: string; required?: boolean
  /** What an empty choice means here: no connection restriction, all offered models, or a default. */
  emptyLabel?: string
  'aria-describedby'?: string
}) {
  const m = useMessages(); const queryClient = useQueryClient(); const listId = useId()
  const [open, setOpen] = useState(false); const [search, setSearch] = useState('')
  const query = useQuery({ queryKey: systemModelsQueryKey, queryFn: getSystemModels })
  const options = query.data?.items.filter(item => item.provider === provider && item.capability === capability) ?? []
  const choices = [...options, ...value.filter(modelId => !options.some(option => option.modelId === modelId)).map(modelId => ({ provider, capability, modelId, label: modelId, origin: 'custom' as const }))]
  const matching = choices.filter(item => `${item.label} ${item.modelId}`.toLowerCase().includes(search.trim().toLowerCase()))
  const choose = (modelId: string) => {
    onChange(multiple ? value.includes(modelId) ? value.filter(item => item !== modelId) : [...value, modelId] : [modelId])
    if (!multiple) setOpen(false)
  }
  const mutation = useMutation({ mutationFn: addSystemModel, onSuccess: (response, variables) => {
    queryClient.setQueryData(systemModelsQueryKey, response)
    const modelId = variables.modelId; if (!value.includes(modelId)) onChange(multiple ? [...value, modelId] : [modelId])
    setSearch(''); setOpen(false)
  } })
  const canAdd = search.trim().length > 0 && search.trim().length <= 300 && !choices.some(item => item.modelId.toLowerCase() === search.trim().toLowerCase())
  return <div className="grid min-w-0 gap-2">
    {/* Modal: the list is portaled out of the channel dialog, whose scroll lock would otherwise swallow its wheel scrolling. */}
    <Popover modal open={open} onOpenChange={next => { setOpen(next); if (!next) { setSearch(''); mutation.reset() } }}>
      <PopoverTrigger asChild><Button id={id} type="button" variant="ghost" role="combobox" aria-label={label} aria-describedby={describedBy} aria-expanded={open} aria-controls={listId} className="h-8 w-full justify-between bg-muted px-2 font-normal hover:bg-accent">
        <span className="truncate">{value.length ? multiple ? m.system_models_selected({ count: value.length }) : choices.find(item => item.modelId === value[0])?.label ?? value[0] : emptyLabel ?? (multiple ? m.system_models_all() : m.system_model_choose())}</span><ChevronDown size={16} className="shrink-0 text-muted-foreground" />
      </Button></PopoverTrigger>
      <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-64 max-w-[calc(100vw-2rem)] p-0">
        <Command shouldFilter={false} loop>
          <CommandInput aria-label={m.system_model_search()} placeholder={m.system_model_search()} value={search} onValueChange={setSearch} maxLength={300} disabled={mutation.isPending} />
          <CommandList id={listId} aria-label={label}>
            {query.isPending ? <p role="status" className="px-2 text-xs text-muted-foreground">{m.ai_credentials_loading()}</p> : null}
            {query.isError ? <div role="alert" className="p-2 text-xs text-destructive">{getErrorMessage(query.error)}<Button variant="link" onClick={() => void query.refetch()}>{m.settings_retry()}</Button></div> : null}
            {!search && (multiple || !required) ? <CommandItem value="__default" onSelect={() => { onChange([]); setOpen(false) }}><Check size={16} className={cn(!value.length ? 'opacity-100' : 'opacity-0')} />{emptyLabel ?? (multiple ? m.system_models_all() : m.system_model_default())}</CommandItem> : null}
            {matching.map(item => <CommandItem key={item.modelId} value={item.modelId} disabled={mutation.isPending || (multiple && value.length >= 64 && !value.includes(item.modelId))} onSelect={() => choose(item.modelId)}>
              <Check size={16} className={cn('shrink-0', value.includes(item.modelId) ? 'opacity-100' : 'opacity-0')} /><span className="grid min-w-0"><span className="truncate">{item.label}</span>{item.label !== item.modelId ? <span className="truncate text-xs text-muted-foreground">{item.modelId}</span> : null}</span>
            </CommandItem>)}
            {canAdd ? <CommandItem value="__add" disabled={mutation.isPending || !query.data || (multiple && value.length >= 64)} onSelect={() => mutation.mutate({ provider, capability, modelId: search.trim(), label: search.trim().slice(0, 120) })}>
              {mutation.isPending ? <Loader2 size={16} className="animate-spin" /> : <Plus size={16} />}<span className="break-all">{m.system_model_add({ model: search.trim() })}</span>
            </CommandItem> : null}
            {!matching.length && !canAdd && !query.isPending && !query.isError ? <p className="px-2 text-xs text-muted-foreground">{m.system_model_empty()}</p> : null}
          </CommandList>
        </Command>
        <p className="m-0 border-t border-border px-3 py-2 text-xs leading-5 text-muted-foreground">{m.system_model_saved_hint()}</p>
        {mutation.isError ? <p role="alert" className="m-0 px-3 pb-2 text-xs text-destructive">{getErrorMessage(mutation.error)}</p> : null}
      </PopoverContent>
    </Popover>
    {multiple && value.length ? <div className="flex flex-wrap gap-1">{value.map(modelId => <span key={modelId} className="inline-flex max-w-full items-center gap-1 rounded-sm bg-muted pl-2 text-xs"><span className="truncate">{choices.find(item => item.modelId === modelId)?.label ?? modelId}</span><button type="button" className="grid size-6 shrink-0 place-items-center rounded-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft)" aria-label={m.system_model_remove({ model: modelId })} onClick={() => onChange(value.filter(item => item !== modelId))}><X size={12} /></button></span>)}</div> : null}
  </div>
}
