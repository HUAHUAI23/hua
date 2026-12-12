import * as uiMessages from '@mina/i18n/messages'
import { SelectField } from '@mina/ui/components/select-field'
/** 人物先按卡片阅读，AI 自动整理，作者只需修改需要定下来的设定。 */
import { useState } from 'react'
import { useQuery,useQueryClient } from '@tanstack/react-query'
import { AlertCircle, Plus, Pencil, RefreshCw, Users } from 'lucide-react'
import type { SaveScriptCast,ScriptCastEntry,ScriptDocumentSummary } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Switch } from '@mina/ui/components/switch'
import { Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { screenwritingClient } from '../api/screenwriting.client'
import { getErrorMessage } from '../../../lib/http'
import { castAttributes,castFields,type CastField } from '../domain/cast-fields'
import { castAttention,castAttentionCount,castAttentionLabel,castGroupLabel,groupCastEntries,type CastAttention } from '../domain/cast-presentation'

/** 状态只有两种语气：需要你处理的，和只是说明来源的。 */
const attentionPillClassName = (attention: CastAttention): string => cn(
  'inline-flex h-5 flex-none items-center rounded-full px-2 text-micro font-medium',
  attention === 'stale' || attention === 'needs_check'
    ? 'bg-warning/10 text-warning'
    : attention === 'author'
      ? 'bg-secondary text-foreground-secondary'
      : 'text-foreground-quaternary',
)

export function ScriptCastPanel({ scriptId, documents, zh }: { scriptId: string; documents: ScriptDocumentSummary[]; zh: boolean }) {
  const client = useQueryClient()
  const locale = zh ? 'zh-Hans' as const : 'en' as const
  const [open, setOpen] = useState(false), [selectedId, setSelectedId] = useState<string>()
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [search, setSearch] = useState('')
  const [draft, setDraft] = useState<SaveScriptCast>(), [attributes, setAttributes] = useState<CastField[]>([]), [mergeId, setMergeId] = useState('')
  const key = ['screenwriting', scriptId, 'cast']
  const cast = useQuery({ queryKey: key, queryFn: () => screenwritingClient.cast.list(scriptId),
    refetchInterval: query => open && query.state.data?.sync?.status === 'running' ? 2000 : false })
  const entries = (cast.data?.items ?? []).filter(item => item.status !== 'dismissed')
  const visible = entries.filter(item => [item.name, ...item.aliases].join(' ').toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const sections = groupCastEntries(visible)
  const selected = entries.find(item => item.id === selectedId) ?? visible[0]
  const sync = cast.data?.sync
  const attention = castAttentionCount(entries)
  const edit = (item?: ScriptCastEntry) => {
    setDraft(item ? { ...item, status: 'accepted', expectedRevision: item.revision } : { name: '', aliases: [], description: '', attributes: {}, status: 'accepted', expectedRevision: 0 })
    setAttributes(castFields(item?.attributes ?? {})); setMergeId(''); setError('')
  }
  const perform = async (action: () => ReturnType<typeof screenwritingClient.cast.list>) => {
    setBusy(true); setError('')
    try { const result = await action(); client.setQueryData(key, (previous: typeof cast.data) => ({ ...previous, ...result })); setDraft(undefined) }
    catch (cause) { setError(getErrorMessage(cause, uiMessages.ui_could_not_update_characters_try_again({}, { locale: zh ? "zh-Hans" : "en" }))) }
    finally { setBusy(false) }
  }
  // The switch is a preference, not an edit: it leaves any open profile draft alone.
  const toggleAutoSync = async (autoSync: boolean) => {
    setError('')
    client.setQueryData(key, (previous: typeof cast.data) => previous && { ...previous, autoSync })
    try { const result = await screenwritingClient.cast.settings(scriptId, { autoSync }); client.setQueryData(key, (previous: typeof cast.data) => ({ ...previous, ...result })) }
    catch (cause) {
      client.setQueryData(key, (previous: typeof cast.data) => previous && { ...previous, autoSync: !autoSync })
      setError(getErrorMessage(cause, uiMessages.ui_could_not_update_characters_try_again({}, { locale })))
    }
  }
  const save = () => {
    if (!draft) return
    const names = attributes.map(field => field.name.trim()).filter(Boolean)
    if (new Set(names).size !== names.length) { setError(uiMessages.ui_give_duplicate_settings_distinct_names({}, { locale: zh ? "zh-Hans" : "en" })); return }
    const target = entries.find(item => item.id === mergeId)
    void perform(() => screenwritingClient.cast.save(scriptId, { ...draft, attributes: castAttributes(attributes), ...(target ? { mergeIntoId: target.id, mergeIntoRevision: target.revision } : {}) }))
  }
  return <>
    <Button variant="ghost" size="sm" onClick={() => setOpen(true)}><Users className="size-4" />{uiMessages.canvas_assets_characters({}, { locale: zh ? "zh-Hans" : "en" })}{entries.length ? <span className="text-muted-foreground">{entries.length}</span> : null}</Button>
    <Dialog open={open} onOpenChange={value => { if (!busy) { setOpen(value); if (!value) setDraft(undefined) } }}>
      <DialogContent className="flex h-[min(48rem,90dvh)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
        <DialogHeader className="shrink-0 border-b border-border p-5 pr-12">
          <DialogTitle>{uiMessages.ui_story_characters({}, { locale: zh ? "zh-Hans" : "en" })}</DialogTitle>
          <DialogDescription>{uiMessages.script_cast_description({}, { locale })}</DialogDescription>
        </DialogHeader>

        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-xs">
          <span className="mr-auto flex items-center gap-1.5 text-muted-foreground" role="status">
            {busy || sync?.status === 'running' ? <RefreshCw aria-hidden="true" className="size-3.5 motion-safe:animate-spin" /> : null}
            {busy || sync?.status === 'running' ? uiMessages.ui_collecting_characters({}, { locale: zh ? "zh-Hans" : "en" })
              : sync?.status === 'failed' ? uiMessages.ui_collection_was_interrupted_your_draft_is_safe({}, { locale: zh ? "zh-Hans" : "en" })
                : sync?.status === 'complete' ? uiMessages.ui_profiles_updated_from_the_latest_draft({}, { locale: zh ? "zh-Hans" : "en" })
                  : cast.data?.autoSync === false ? uiMessages.script_cast_auto_sync_off({}, { locale })
                    : uiMessages.ui_characters_will_appear_here_as_you_write({}, { locale: zh ? "zh-Hans" : "en" })}
          </span>
          {attention ? (
            <span className={attentionPillClassName('needs_check')}>
              {uiMessages.ui_to_confirm({ value1: attention }, { locale: zh ? "zh-Hans" : "en" })}
            </span>
          ) : null}
          <HoverTooltip label={uiMessages.script_cast_auto_sync_hint({}, { locale })}>
            <label className="flex h-6 cursor-pointer items-center gap-1.5 rounded-md px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
              <Switch size="sm" disabled={busy || cast.isLoading} checked={cast.data?.autoSync ?? true}
                onCheckedChange={autoSync => void toggleAutoSync(autoSync)} />
              {uiMessages.script_cast_auto_sync({}, { locale })}
            </label>
          </HoverTooltip>
          <Button size="xs" variant="ghost" disabled={busy || sync?.status === 'running'} onClick={() => void perform(() => screenwritingClient.cast.refresh(scriptId, crypto.randomUUID()))}><RefreshCw className="size-3.5" />{uiMessages.ui_refresh({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
          <Button size="xs" disabled={busy} onClick={() => edit()}><Plus className="size-3.5" />{uiMessages.ui_add_character({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
        </div>
        {cast.error || error ? <p role="alert" className="border-b border-border px-4 py-2 text-caption text-destructive">{error || getErrorMessage(cast.error, uiMessages.ui_loading_failed({}, { locale: zh ? "zh-Hans" : "en" }))}</p> : null}

        <div className="grid min-h-0 flex-1 grid-cols-[15rem_minmax(0,1fr)] max-sm:grid-cols-1 max-sm:grid-rows-[auto_minmax(0,1fr)]">
          <nav aria-label={uiMessages.ui_character_list({}, { locale: zh ? "zh-Hans" : "en" })} className="flex min-h-0 flex-col gap-2 border-r border-border bg-sidebar p-2.5 max-sm:max-h-44 max-sm:border-b max-sm:border-r-0">
            <Input aria-label={uiMessages.ui_search_characters({}, { locale: zh ? "zh-Hans" : "en" })} placeholder={uiMessages.ui_name_or_alias({}, { locale: zh ? "zh-Hans" : "en" })} value={search} onChange={e => setSearch(e.target.value)} />
            <div className="min-h-0 space-y-3 overflow-y-auto">
              {sections.map(section => (
                <section key={section.group}>
                  <h3 className="px-2 pb-1 text-micro font-medium tracking-wide text-foreground-quaternary">
                    {castGroupLabel(section.group, locale)}
                    <span className="ml-1 tabular-nums">{section.items.length}</span>
                  </h3>
                  <div className="space-y-0.5">
                    {section.items.map(item => {
                      const active = selected?.id === item.id && !draft
                      return (
                        <button key={item.id} disabled={busy} onClick={() => { setSelectedId(item.id); setDraft(undefined) }} aria-pressed={active}
                          className={cn('flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent', active && 'bg-accent')}>
                          <span className="min-w-0 flex-1 truncate text-sm">{item.name}</span>
                          {castAttention(item) === 'stale' || castAttention(item) === 'needs_check'
                            ? <AlertCircle aria-label={castAttentionLabel(castAttention(item), locale)} className="size-3.5 flex-none text-warning" />
                            : null}
                        </button>
                      )
                    })}
                  </div>
                </section>
              ))}
              {!sections.length && entries.length ? (
                <p className="px-2 py-3 text-xs text-muted-foreground">{uiMessages.ui_no_matching_characters({}, { locale: zh ? "zh-Hans" : "en" })}</p>
              ) : null}
            </div>
          </nav>

          <div className="min-h-0 overflow-y-auto p-6 max-sm:p-4">
            {!draft && !selected ? <div className="grid h-full content-center justify-items-center gap-3 text-center"><Users className="size-9 text-foreground-quaternary" /><h3 className="text-sm font-semibold">{uiMessages.ui_build_your_cast_as_the_story_grows({}, { locale: zh ? "zh-Hans" : "en" })}</h3><p className="max-w-sm text-caption leading-6 text-muted-foreground">{uiMessages.ui_keep_writing_to_collect_characters_automatically_or_add_your({}, { locale: zh ? "zh-Hans" : "en" })}</p><Button variant="outline" onClick={() => edit()}>{uiMessages.ui_add_your_first_character({}, { locale: zh ? "zh-Hans" : "en" })}</Button></div> : null}

            {!draft && selected ? <article className="mx-auto max-w-2xl space-y-5" aria-label={uiMessages.ui_character_profile({}, { locale: zh ? "zh-Hans" : "en" })}>
              <header className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold">{selected.name}</h2>
                    <span className={attentionPillClassName(castAttention(selected))}>{castAttentionLabel(castAttention(selected), locale)}</span>
                  </div>
                  {selected.aliases.length ? <p className="mt-1 text-caption text-muted-foreground">{uiMessages.ui_also_known_as({}, { locale: zh ? "zh-Hans" : "en" })} · {selected.aliases.join(' · ')}</p> : null}
                </div>
                <Button variant="outline" size="sm" disabled={busy} onClick={() => edit(selected)}><Pencil className="size-3.5" />{uiMessages.ui_edit_character({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
              </header>

              {selected.sourceChanged ? <p className="flex gap-2 rounded-md border border-border bg-muted p-3 text-caption leading-6"><AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />{uiMessages.ui_the_source_has_changed_so_this_profile_no_longer({}, { locale: zh ? "zh-Hans" : "en" })}</p> : null}
              {selected.uncertainty ? <p className="flex gap-2 rounded-md border border-border bg-muted p-3 text-caption leading-6"><AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none text-warning" />{selected.uncertainty}</p> : null}

              <p className="whitespace-pre-wrap text-caption leading-7">{selected.description || (uiMessages.ui_no_description_yet_add_one_as_the_story_develops({}, { locale: zh ? "zh-Hans" : "en" }))}</p>

              {castFields(selected.attributes).length ? (
                <dl className="divide-y divide-border border-y border-border">
                  {castFields(selected.attributes).map((field, i) => (
                    <div className="grid gap-1 py-3 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4" key={i}>
                      <dt className="text-caption text-muted-foreground">{field.name}</dt>
                      <dd className="whitespace-pre-wrap text-caption leading-7">{describeSetting(selected.attributes[field.name])}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}

              {selected.sources.length ? <details className="text-xs text-muted-foreground"><summary className="w-fit cursor-pointer">{uiMessages.ui_source_passages({}, { locale: zh ? "zh-Hans" : "en" })}</summary><div className="mt-3 space-y-3">{selected.sources.map((source, i) => <div key={i}><p>{documents.find(doc => doc.id === source.documentId)?.title ?? (uiMessages.ui_writing_draft({}, { locale: zh ? "zh-Hans" : "en" }))}{source.proposalId ? '' : ` · v${source.version}`}</p><blockquote className="mt-1 whitespace-pre-wrap border-l-2 border-border pl-3 leading-6">{source.quote}</blockquote></div>)}</div></details> : null}
            </article> : null}

            {draft ? <fieldset disabled={busy} className="mx-auto max-w-2xl space-y-4">
              <h3 className="text-sm font-semibold">{draft.id ? uiMessages.ui_edit_character({}, { locale: zh ? "zh-Hans" : "en" }) : uiMessages.ui_add_character({}, { locale: zh ? "zh-Hans" : "en" })}</h3>
              <label className="grid gap-2 text-caption">{uiMessages.ui_name({}, { locale: zh ? "zh-Hans" : "en" })}<Input aria-label={uiMessages.ui_name_2({}, { locale: zh ? "zh-Hans" : "en" })} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
              <label className="grid gap-2 text-caption">{uiMessages.ui_aliases({}, { locale: zh ? "zh-Hans" : "en" })}<Input aria-label={uiMessages.ui_aliases({}, { locale: zh ? "zh-Hans" : "en" })} placeholder={uiMessages.ui_separate_with_commas({}, { locale: zh ? "zh-Hans" : "en" })} value={draft.aliases.join(', ')} onChange={e => setDraft({ ...draft, aliases: e.target.value.split(/[,，]/).map(s => s.trim()).filter(Boolean) })} /></label>
              <label className="grid gap-2 text-caption">{uiMessages.ui_description({}, { locale: zh ? "zh-Hans" : "en" })}<Textarea aria-label={uiMessages.ui_description_2({}, { locale: zh ? "zh-Hans" : "en" })} rows={4} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} /></label>
              {attributes.map((field, index) => <div key={index} className="space-y-2 rounded-md border border-border p-3"><Input aria-label={uiMessages.ui_setting_name({}, { locale: zh ? "zh-Hans" : "en" })} placeholder={uiMessages.ui_setting_name_2({}, { locale: zh ? "zh-Hans" : "en" })} value={field.name} onChange={e => setAttributes(items => items.map((item, at) => at === index ? { ...item, name: e.target.value } : item))} /><Textarea aria-label={uiMessages.ui_setting_content({}, { locale: zh ? "zh-Hans" : "en" })} value={field.text} onChange={e => setAttributes(items => items.map((item, at) => at === index ? { ...item, text: e.target.value } : item))} /><Button size="xs" variant="ghost" onClick={() => setAttributes(items => items.filter((_, at) => at !== index))}>{uiMessages.ui_remove_setting({}, { locale: zh ? "zh-Hans" : "en" })}</Button></div>)}
              <Button size="sm" variant="outline" onClick={() => setAttributes(items => [...items, { name: '', text: '', originalText: '', original: '' }])}>{uiMessages.ui_add_setting({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
              {draft.id ? <details className="text-caption"><summary className="cursor-pointer text-muted-foreground">{uiMessages.ui_duplicate_profile({}, { locale: zh ? "zh-Hans" : "en" })}</summary><SelectField
                aria-label={uiMessages.ui_merge_into({}, { locale: zh ? "zh-Hans" : "en" })}
                className="mt-2 h-8 w-full rounded-md border border-transparent bg-muted px-2 text-caption transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)"
                value={String(mergeId)}
                onValueChange={(nextValue) => setMergeId(nextValue)}
                options={[{ value: "", label: uiMessages.ui_choose_a_character({}, { locale: zh ? "zh-Hans" : "en" }) }, ...entries.filter(item => item.id !== draft.id).map(item => ({ value: String(item.id), label: item.name }))]}
              /></details> : null}
              <p className="text-xs leading-5 text-muted-foreground">{uiMessages.ui_saved_edits_become_your_explicit_choices_and_will_not({}, { locale: zh ? "zh-Hans" : "en" })}</p>
              <div className="flex flex-wrap gap-2"><Button disabled={!draft.name.trim()} onClick={save}>{uiMessages.ui_save_character({}, { locale: zh ? "zh-Hans" : "en" })}</Button><Button variant="ghost" onClick={() => setDraft(undefined)}>{uiMessages.storage_cancel({}, { locale: zh ? "zh-Hans" : "en" })}</Button>{draft.id ? <Button className="ml-auto" variant="ghost" onClick={() => void perform(() => screenwritingClient.cast.save(scriptId, { ...draft, status: 'dismissed' }))}>{uiMessages.ui_remove_character({}, { locale: zh ? "zh-Hans" : "en" })}</Button> : null}</div>
            </fieldset> : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </>
}

function describeSetting(value: unknown): string {
  if (Array.isArray(value)) return value.map(describeSetting).join('、')
  if (value && typeof value === 'object') return Object.entries(value).map(([key, item]) => `${key}：${describeSetting(item)}`).join('\n')
  return value == null ? '' : String(value)
}
