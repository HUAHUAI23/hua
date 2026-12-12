import { useId, useState, type ReactNode } from 'react'
import { ChevronDown, Plus, X } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Command, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@mina/ui/components/command'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../app/i18n-provider'

export interface ModelChoice {
  disabled?: boolean
  /** Short name, the same one the canvas model menu shows. */
  label: string
  /** The platform model id stored in settings. */
  value: string
  /** The heading it is listed under; choices keep their order, and groups the order they first appear in. */
  group?: string
  /** A highlighted word, such as why it is recommended. */
  tag?: string
  /** One line on what it is good for. */
  note?: string
  /** A short fact after the note, such as a reference price. */
  meta?: string
  /** Whether it reads images, when known. */
  vision?: boolean
}

interface ModelChoicePickerProps {
  'aria-describedby'?: string
  /** Lets an id outside the list be entered, for models a relay or newer release adds. */
  allowCustom?: boolean
  /** Offers `emptyLabel` as a row that clears the choice; off where a choice is required. */
  clearable?: boolean
  /** Shown by the trigger, and offered as the "clear" row, when nothing is chosen. */
  emptyLabel: string
  id?: string
  label: string
  multiple?: boolean
  onChange(value: string[]): void
  options: readonly ModelChoice[]
  value: readonly string[]
  /** One line under the list, such as where its prices come from. */
  footer?: string
  /** `inline`: a small text button for a toolbar, such as a conversation's model; `field` by default. */
  variant?: 'field' | 'inline'
  /** Shown before the choice in the inline button. */
  icon?: ReactNode
  disabled?: boolean
  /** Restyles the field trigger to sit among another form's controls. */
  triggerClassName?: string
  /** The wrapper; a filter bar passes `w-auto` so the chip sizes to its text. */
  className?: string
}

const triggerClassName = 'h-8 w-full min-w-0 max-w-full justify-between bg-muted px-2 font-normal hover:bg-accent'
const inlineTriggerClassName = 'h-7 max-w-52 min-w-0 gap-1 px-2 text-xs font-normal text-foreground-secondary hover:text-foreground [&_svg:not([class*=size-])]:size-3.5'

/**
 * Picks platform models by name instead of asking for ids. Each row shows the short name with the
 * id beneath it, so someone reading a relay's docs can still match the exact id.
 */
export function ModelChoicePicker({
  allowCustom = false, clearable = true, emptyLabel, footer, id, label, multiple = false, onChange, options, value,
  variant = 'field', icon, disabled = false, triggerClassName: fieldTriggerClassName, className,
  'aria-describedby': describedBy,
}: ModelChoicePickerProps) {
  const m = useMessages(); const listId = useId()
  const [open, setOpen] = useState(false); const [search, setSearch] = useState('')
  const known = new Map(options.map((option) => [option.value, option.label]))
  // Saved ids that are no longer listed stay visible, so a selection is never silently dropped.
  const choices: ModelChoice[] = [...options, ...value.filter((item) => !known.has(item)).map((item) => ({ label: item, value: item, disabled: !allowCustom }))]
  const query = search.trim().toLowerCase()
  const matching = choices.filter((choice) => `${choice.label} ${choice.value} ${choice.note ?? ''}`.toLowerCase().includes(query))
  const groups = [...new Set(matching.map((choice) => choice.group ?? ''))].map((group) => ({ group, items: matching.filter((choice) => (choice.group ?? '') === group) }))
  // Described choices need room for their line; plain ids keep the field's width.
  const rich = options.some((option) => option.note || option.meta)
  const canAddCustom = allowCustom && query.length > 0 && search.trim().length <= 300
    && !choices.some((choice) => choice.value.toLowerCase() === query)
  const nameOf = (model: string) => known.get(model) ?? model
  const choose = (model: string) => {
    if (multiple) onChange(value.includes(model) ? value.filter((item) => item !== model) : [...value, model])
    else { onChange([model]); setOpen(false) }
    setSearch('')
  }
  const summary = !value.length ? emptyLabel
    : multiple ? (value.length === 1 ? nameOf(value[0]!) : m.system_models_selected({ count: value.length }))
      : nameOf(value[0]!)

  return (
    <div className={cn('grid min-w-0 gap-2', variant === 'field' && 'w-full', className)}>
      {/* Modal: the list is portaled out of any dialog it sits in, whose scroll lock would otherwise swallow its wheel and touch scrolling. */}
      <Popover modal open={open} onOpenChange={(next) => { setOpen(next); if (!next) setSearch('') }}>
        <PopoverTrigger asChild>
          {variant === 'inline' ? (
            <Button
              aria-controls={listId} aria-describedby={describedBy} aria-expanded={open} aria-label={`${label} · ${summary}`} disabled={disabled}
              className={inlineTriggerClassName} id={id} role="combobox" size="sm" type="button" variant="ghost"
            >
              {icon}
              <span className="min-w-0 truncate" title={summary}>{summary}</span>
              <ChevronDown aria-hidden className="size-3 shrink-0 opacity-70" />
            </Button>
          ) : (
            <Button
              aria-controls={listId} aria-describedby={describedBy} aria-expanded={open} aria-label={label} disabled={disabled}
              className={cn(triggerClassName, fieldTriggerClassName)} id={id} role="combobox" type="button" variant="ghost"
            >
              <span className={cn('min-w-0 truncate', !value.length && 'text-muted-foreground')} title={summary}>{summary}</span>
              <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </Button>
          )}
        </PopoverTrigger>
        <PopoverContent align="start" className={cn('max-w-[calc(100vw-2rem)] p-0', rich || variant === 'inline' ? 'w-[max(var(--radix-popover-trigger-width),26rem)]' : 'w-[var(--radix-popover-trigger-width)] min-w-64')}>
          <Command loop shouldFilter={false}>
            {/* Only a list that takes a typed id asks for one. */}
            <CommandInput aria-label={allowCustom ? m.system_model_search() : m.system_model_search_listed()} maxLength={300} onValueChange={setSearch}
              placeholder={allowCustom ? m.system_model_search() : m.system_model_search_listed()} value={search} />
            <CommandList aria-label={label} id={listId}>
              {clearable && !query ? (
                <>
                  <CommandGroup>
                    <CommandItem data-checked={!value.length} onSelect={() => { onChange([]); setOpen(false) }} value="__empty">
                      <span className="text-muted-foreground">{emptyLabel}</span>
                    </CommandItem>
                  </CommandGroup>
                  <CommandSeparator />
                </>
              ) : null}
              {groups.map(({ group, items }, index) => (
                <CommandGroup heading={group || undefined} key={group || index}>
                  {items.map((choice) => <ChoiceRow choice={choice} checked={value.includes(choice.value)} key={choice.value} onSelect={() => choose(choice.value)} />)}
                </CommandGroup>
              ))}
              <CommandGroup>
                {canAddCustom ? (
                  <CommandItem onSelect={() => choose(search.trim())} value="__custom">
                    <Plus aria-hidden className="size-4 text-muted-foreground" />
                    <span className="break-all">{m.ai_model_use_custom({ model: search.trim() })}</span>
                  </CommandItem>
                ) : null}
              </CommandGroup>
              {!matching.length && !canAddCustom ? <p className="m-0 px-3 py-2 text-xs text-muted-foreground">{m.ai_model_no_match()}</p> : null}
            </CommandList>
          </Command>
          {footer ? <p className="m-0 border-t border-border px-3 py-2 text-xs leading-5 text-muted-foreground">{footer}</p> : null}
        </PopoverContent>
      </Popover>
      {multiple && value.length > 1 ? (
        <div className="flex flex-wrap gap-1">
          {value.map((model) => (
            <span className="inline-flex max-w-full items-center gap-1 rounded-sm bg-muted pl-2 text-xs" key={model} title={model}>
              <span className="truncate">{nameOf(model)}</span>
              <Button
                aria-label={m.system_model_remove({ model: nameOf(model) })} className="size-6 shrink-0 rounded-sm"
                onClick={() => onChange(value.filter((item) => item !== model))} size="icon" type="button" variant="ghost"
              >
                <X aria-hidden className="size-3" />
              </Button>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** One choice: its name and why it is recommended, then what it is for, its price and whether it reads images. */
function ChoiceRow({ choice, checked, onSelect }: { choice: ModelChoice; checked: boolean; onSelect(): void }) {
  const m = useMessages()
  const facts = [choice.meta, choice.vision === true ? m.llm_vision() : choice.vision === false ? m.llm_text_only() : undefined].filter(Boolean)
  return (
    <CommandItem disabled={choice.disabled ?? false} data-checked={checked} onSelect={onSelect} value={choice.value}>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{choice.label}</span>
          {choice.tag ? <span className="shrink-0 rounded-sm bg-accent px-1.5 text-micro leading-5 font-medium text-foreground-secondary">{choice.tag}</span> : null}
        </span>
        {choice.label !== choice.value ? <span className="truncate text-xs text-muted-foreground">{choice.value}</span> : null}
        {choice.note ? <span className="truncate text-xs text-muted-foreground">{choice.note}</span> : null}
        {facts.length ? <span className="truncate text-xs text-foreground-quaternary tabular-nums">{facts.join(' · ')}</span> : null}
      </span>
    </CommandItem>
  )
}
