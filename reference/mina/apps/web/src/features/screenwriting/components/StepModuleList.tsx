import { useState } from 'react'
import { AlertCircle, ChevronDown, Library, Plus, Puzzle, Search, X } from 'lucide-react'
import type { PlaybookStep, ScriptPlaybookModuleSummary } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { matchesModule, stepModules, type ModuleParticipation } from '../domain/module-library'
import { FieldHeader } from './method-editor-ui'
import { SegmentedChoice } from './SegmentedChoice'

/**
 * The modules a step runs with, always visible: each row names the module,
 * says whether it joins every run or only when its conditions hold, and can
 * be removed in place. "Add" opens an inline search over the method's library.
 */
export function StepModuleList({ modules, onChange, onCreate, onImport, onOpen, readOnly, step }: {
  modules: readonly ScriptPlaybookModuleSummary[]
  onChange(moduleKey: string, participation: ModuleParticipation | 'off'): void
  onCreate?: (() => void) | undefined
  onImport?: (() => void) | undefined
  onOpen(moduleKey: string): void
  readOnly?: boolean
  step: PlaybookStep
}) {
  const m = useMessages()
  const [picking, setPicking] = useState(false)
  const [query, setQuery] = useState('')
  const rows = stepModules(step, modules)
  const taken = new Set(rows.map(row => row.key))
  const available = modules.filter(module => !taken.has(module.key) && matchesModule(module, query))
  const participation = [
    { value: 'always' as const, label: m.script_step_module_always(), title: m.script_step_module_always_hint() },
    { value: 'on_demand' as const, label: m.script_step_module_on_demand(), title: m.script_step_module_on_demand_hint() },
  ]
  return <section className="grid min-w-0 gap-1.5" aria-label={m.script_step_modules()}>
    <FieldHeader action={!readOnly ? <Button aria-expanded={picking} size="xs" variant="ghost" onClick={() => { setPicking(value => !value); setQuery('') }}>
      {picking ? <ChevronDown aria-hidden="true" className="rotate-180" /> : <Plus aria-hidden="true" />}{picking ? m.script_step_references_done() : m.script_step_add_module()}
    </Button> : undefined}>{m.script_step_modules()}</FieldHeader>
    {rows.length ? <ul className="grid min-w-0 divide-y divide-border-subtle overflow-hidden rounded-md border border-border">
      {rows.map(row => {
        const name = row.module?.name ?? m.script_step_module_missing()
        const conditions = row.module?.activateWhen.filter(condition => condition.trim()) ?? []
        const missingConditions = row.participation === 'on_demand' && row.module && !conditions.length
        return <li key={row.key} className="grid min-w-0 gap-0.5 py-1.5 pl-3 pr-1.5">
          <div className="flex min-h-6 min-w-0 items-center gap-2">
            <Puzzle aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <button type="button" className={cn('min-w-0 flex-1 truncate rounded-sm text-left text-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)',
              !row.module && 'text-destructive')} disabled={!row.module} onClick={() => onOpen(row.key)} title={name}>{name}</button>
            <SegmentedChoice ariaLabel={m.script_step_module_participation({ name })} disabled={readOnly} options={participation} size="xs"
              value={row.participation} onChange={value => onChange(row.key, value)} />
            {!readOnly ? <Button aria-label={m.script_step_remove_module({ name })} className="text-muted-foreground" size="icon-xs" variant="ghost" onClick={() => onChange(row.key, 'off')}><X aria-hidden="true" /></Button> : null}
          </div>
          {row.participation === 'on_demand' ? missingConditions
            ? <p className="flex items-start gap-1 pl-5.5 text-xs leading-5 text-destructive"><AlertCircle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />{m.script_step_module_conditions_missing()}</p>
            : <p className="truncate pl-5.5 text-xs leading-5 text-muted-foreground" title={conditions.join('\n')}>{m.script_step_module_conditions({ conditions: conditions.join(m.script_list_separator()) })}</p>
            : null}
        </li>
      })}
    </ul> : <p className="text-sm text-foreground-quaternary">{m.script_step_modules_empty()}</p>}
    {picking ? <div className="mt-1 grid gap-2 rounded-md border border-border p-2">
      <div className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" />
        <Input autoFocus aria-label={m.script_step_module_search()} className="pl-8" placeholder={m.script_step_module_search()} value={query} onChange={event => setQuery(event.target.value)} />
      </div>
      <ul className="grid max-h-56 min-w-0 gap-0.5 overflow-y-auto overscroll-contain">
        {available.map(module => <li key={module.key}>
          <button type="button" className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)"
            onClick={() => onChange(module.key, 'always')}>
            <Plus aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{module.name}</span>
          </button>
        </li>)}
      </ul>
      {!available.length ? <p className="px-2 text-xs text-muted-foreground">{query ? m.script_playbook_no_module_matches() : m.script_step_module_picker_empty()}</p> : null}
      {onCreate || onImport ? <div className="flex flex-wrap gap-1 border-t border-border-subtle pt-2">
        {onCreate ? <Button size="xs" variant="ghost" onClick={onCreate}><Plus aria-hidden="true" />{m.script_playbook_add_module()}</Button> : null}
        {onImport ? <Button size="xs" variant="ghost" onClick={onImport}><Library aria-hidden="true" />{m.script_library_import()}</Button> : null}
      </div> : null}
    </div> : null}
  </section>
}
