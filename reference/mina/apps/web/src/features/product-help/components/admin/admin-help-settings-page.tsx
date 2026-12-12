import { useEffect, useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AdminHelpSettings, HelpActivity, HelpArea, HelpAssistantPart, HelpLocale, HelpMessage } from '@mina/contracts/modules/product-help'
import { Loader2, Play, Square } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { SelectField } from '@mina/ui/components/select-field'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { Textarea } from '@mina/ui/components/textarea'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'

import { useI18n } from '../../../../app/i18n-provider'
import { SettingsRow, SettingsSection } from '../../../../components/settings/settings-rows'
import { getErrorMessage } from '../../../../lib/http'
import { usePlatformLanguageModels } from '../../../language-models/hooks/use-language-models'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { useAdminAccess } from '../../../admin/hooks/use-admin-access'
import {
  getHelpIndex, getHelpSettings, helpAdminKeys, listHelpEmbeddingModels, saveHelpSettings, saveHelpVector, trialHelp,
} from '../../api/help-admin.client'
import { HelpActivityLine, HelpAssistantParts, HelpUnavailableNotice } from '../HelpMessageView'
import { areaLabel, HELP_AREAS, HELP_LOCALES, localeLabel } from './help-admin-shared'
import { retrievalReasonLabel } from './admin-help-feedback-page'

type Settings = Pick<AdminHelpSettings, 'prompts' | 'recommendedModel' | 'suggestions'>
const settingsOf = (view: AdminHelpSettings): Settings => ({ prompts: view.prompts, ...(view.recommendedModel ? { recommendedModel: view.recommendedModel } : {}), suggestions: view.suggestions })
const FOLLOW = '__follow__'

/** The assistant's prompts, its recommended model, the questions on an empty card, the vector model, and a trial console. */
export function AdminHelpSettingsPage() {
  const { messages: m } = useI18n()
  const allowed = useAdminAccess().administer
  const queryClient = useQueryClient()
  const view = useQuery({ queryKey: helpAdminKeys.settings(), queryFn: getHelpSettings, enabled: allowed })
  const platformModels = usePlatformLanguageModels(allowed)
  const [settings, setSettings] = useState<Settings>()
  const [promptLocale, setPromptLocale] = useState<HelpLocale>('zh-Hans')
  const [suggestionLocale, setSuggestionLocale] = useState<HelpLocale>('zh-Hans')
  const [suggestionArea, setSuggestionArea] = useState<HelpArea>('general')
  useEffect(() => { if (view.data) setSettings(settingsOf(view.data)) }, [view.data])

  const save = useMutation({
    mutationFn: () => saveHelpSettings({ ...settings!, baseVersion: view.data!.version }),
    onSuccess: next => { queryClient.setQueryData(helpAdminKeys.settings(), next); void queryClient.invalidateQueries({ queryKey: helpAdminKeys.releases() }); toast.success(m.help_admin_saved_publish()) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const dirty = Boolean(settings && view.data && JSON.stringify(settings) !== JSON.stringify(settingsOf(view.data)))
  const suggestionKey = `${suggestionLocale}:${suggestionArea}`

  return <AdminPageShell title={m.help_admin_settings_title()}>
    {view.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(view.error)}</p> : null}
    {view.isPending && allowed ? <Skeleton className="h-96" /> : null}
    {settings && view.data ? <div className="grid max-w-4xl gap-8">
      <SettingsSection title={m.help_admin_prompt_title()} action={<Tabs value={promptLocale} onValueChange={value => setPromptLocale(value as HelpLocale)}>
        <TabsList>{HELP_LOCALES.map(entry => <TabsTrigger key={entry} value={entry}>{localeLabel(m, entry)}</TabsTrigger>)}</TabsList>
      </Tabs>}>
        <div className="p-3">
          <Textarea value={settings.prompts[promptLocale] ?? ''} aria-label={m.help_admin_prompt_title()} placeholder={m.help_admin_prompt_default()}
            onChange={event => setSettings({ ...settings, prompts: { ...settings.prompts, [promptLocale]: event.target.value } })}
            className="min-h-64 font-mono text-sm leading-6" />
        </div>
      </SettingsSection>

      <SettingsSection title={m.help_admin_answering_title()}>
        <SettingsRow label={m.help_admin_recommended_model()}>
          <SelectField className="w-full" value={settings.recommendedModel ?? FOLLOW}
            options={[{ value: FOLLOW, label: m.help_admin_follow_default() }, ...(platformModels.data?.items ?? []).map(item => ({ value: item.id, label: item.displayName }))]}
            onValueChange={value => {
              const { recommendedModel: _, ...rest } = settings
              setSettings({ ...rest, ...(value === FOLLOW ? {} : { recommendedModel: value }) })
            }} />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={m.help_admin_suggestions_title()} action={<div className="flex items-center gap-2">
        <SelectField className="w-40" value={suggestionArea} options={HELP_AREAS.map(area => ({ value: area, label: areaLabel(m, area) }))} onValueChange={value => setSuggestionArea(value as HelpArea)} />
        <Tabs value={suggestionLocale} onValueChange={value => setSuggestionLocale(value as HelpLocale)}>
          <TabsList>{HELP_LOCALES.map(entry => <TabsTrigger key={entry} value={entry}>{localeLabel(m, entry)}</TabsTrigger>)}</TabsList>
        </Tabs>
      </div>}>
        <div className="p-3">
          <Textarea key={suggestionKey} defaultValue={(settings.suggestions[suggestionKey] ?? []).join('\n')} aria-label={m.help_admin_suggestions_title()}
            placeholder={m.help_admin_suggestions_placeholder()} className="min-h-28 text-sm"
            onChange={event => {
              const lines = event.target.value.split('\n').map(line => line.trim()).filter(Boolean).slice(0, 8)
              setSettings(current => {
                const suggestions = { ...current!.suggestions }
                if (lines.length) suggestions[suggestionKey] = lines
                else delete suggestions[suggestionKey]
                return { ...current!, suggestions }
              })
            }} />
        </div>
      </SettingsSection>

      <div className="sticky bottom-0 z-10 flex items-center justify-end gap-2 border-t border-border bg-surface-container-lowest py-3">
        {dirty ? <span className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />{m.help_admin_unsaved()}</span>
          : !view.data.published ? <span className="mr-auto text-xs text-muted-foreground">{m.help_admin_settings_unpublished()}</span> : null}
        <Button variant="ghost" disabled={!dirty || save.isPending} onClick={() => setSettings(settingsOf(view.data!))}>{m.help_admin_discard()}</Button>
        <Button disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? <Loader2 className="animate-spin" /> : null}{m.help_admin_save()}</Button>
      </div>

      <VectorSettings />
      <TrialConsole />
    </div> : null}
  </AdminPageShell>
}

/** The platform embedding model. A change builds a new index before it takes over; clearing it turns vectors off. */
function VectorSettings() {
  const { messages: m } = useI18n()
  const queryClient = useQueryClient()
  const listId = useId()
  const index = useQuery({ queryKey: helpAdminKeys.index(), queryFn: getHelpIndex })
  const models = useQuery({ queryKey: helpAdminKeys.embeddingModels(), queryFn: listHelpEmbeddingModels })
  const [model, setModel] = useState('')
  const [dimensions, setDimensions] = useState('')
  useEffect(() => {
    if (!index.data) return
    setModel(index.data.embeddingModel ?? '')
    setDimensions(index.data.dimensions ? String(index.data.dimensions) : '')
  }, [index.data?.revision])
  const save = useMutation({
    mutationFn: () => saveHelpVector({ ...(model.trim() ? { embeddingModel: model.trim(), dimensions: Number(dimensions) } : {}), expectedRevision: index.data!.revision }),
    onSuccess: next => { queryClient.setQueryData(helpAdminKeys.index(), next); toast.success(m.help_admin_saved()) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const dims = Number(dimensions)
  const valid = !model.trim() || (Number.isInteger(dims) && dims >= 8 && dims <= 8192)
  const dirty = Boolean(index.data) && (model.trim() !== (index.data?.embeddingModel ?? '') || (model.trim() ? dims !== index.data?.dimensions : false))
  return <SettingsSection title={m.help_admin_vector_title()} action={<Button size="sm" disabled={!dirty || !valid || save.isPending} onClick={() => save.mutate()}>
    {save.isPending ? <Loader2 className="animate-spin" /> : null}{m.help_admin_save()}
  </Button>}>
    {index.data && !index.data.platformEnabled ? <div className="px-4 py-2.5"><Badge variant="secondary">{m.help_admin_platform_off()}</Badge></div> : null}
    <SettingsRow label={m.help_admin_vector_model()}>
      <Input list={listId} value={model} placeholder={m.help_admin_vector_off()} onChange={event => setModel(event.target.value)} className="w-full" />
      <datalist id={listId}>{models.data?.map(item => <option key={item} value={item} />)}</datalist>
    </SettingsRow>
    <SettingsRow label={m.help_admin_vector_dimensions()}>
      <Input inputMode="numeric" value={dimensions} disabled={!model.trim()} onChange={event => setDimensions(event.target.value.replace(/\D/g, ''))} className="w-full" aria-invalid={!valid} />
    </SettingsRow>
  </SettingsSection>
}

/** Asks one question against the drafts or the active release, on the administrator's own AI access. Nothing is saved. */
function TrialConsole() {
  const { messages: m, locale } = useI18n()
  const [question, setQuestion] = useState('')
  const [area, setArea] = useState<HelpArea>('general')
  const [content, setContent] = useState<'draft' | 'active'>('draft')
  const [running, setRunning] = useState(false)
  const [text, setText] = useState('')
  const [activities, setActivities] = useState<HelpActivity[]>([])
  const [result, setResult] = useState<HelpMessage>()
  const abort = useRef<AbortController>(undefined)
  const run = async () => {
    abort.current = new AbortController()
    setRunning(true); setText(''); setActivities([]); setResult(undefined)
    try {
      for await (const event of trialHelp({ question, content, context: { area, locale: locale as HelpLocale } }, abort.current.signal)) {
        if (event.type === 'delta') setText(current => current + event.text)
        else if (event.type === 'activity') setActivities(current => [...current, event.activity])
        else if (event.type === 'done') setResult(event.message)
      }
    } catch (error) {
      if (!abort.current.signal.aborted) toast.error(getErrorMessage(error))
    } finally { setRunning(false) }
  }
  return <SettingsSection title={m.help_admin_trial_title()}>
    <div className="grid gap-3 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <SelectField className="w-44" value={area} options={HELP_AREAS.map(entry => ({ value: entry, label: areaLabel(m, entry) }))} onValueChange={value => setArea(value as HelpArea)} />
        <ToggleGroup type="single" variant="outline" size="sm" value={content} onValueChange={value => { if (value) setContent(value as 'draft' | 'active') }}>
          <ToggleGroupItem value="draft">{m.help_admin_trial_draft()}</ToggleGroupItem>
          <ToggleGroupItem value="active">{m.help_admin_trial_active()}</ToggleGroupItem>
        </ToggleGroup>
        {running
          ? <Button size="sm" variant="outline" className="ml-auto" onClick={() => abort.current?.abort()}><Square />{m.help_stop()}</Button>
          : <Button size="sm" className="ml-auto" disabled={!question.trim()} onClick={() => void run()}><Play />{m.help_admin_trial_run()}</Button>}
      </div>
      <Textarea value={question} placeholder={m.help_placeholder()} aria-label={m.help_admin_trial_title()} onChange={event => setQuestion(event.target.value)} className="min-h-20 text-sm" />
      {running || result ? <div className="grid gap-2 rounded-md bg-accent/40 p-3">
        {result?.unavailable ? <HelpUnavailableNotice code={result.unavailable.code} message={result.unavailable.message} /> : null}
        {activities.map((activity, index) => <HelpActivityLine key={index} activity={activity} />)}
        <HelpAssistantParts parts={result ? result.parts as HelpAssistantPart[] : [{ type: 'text', text }]} streaming={running} />
        {result ? <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          {result.model ? <span>{result.model}</span> : null}
          {result.retrieval ? <span>{result.retrieval.mode === 'hybrid' ? m.help_admin_hybrid() : `${m.help_keyword_search()}${result.retrieval.reason ? ` · ${retrievalReasonLabel(m, result.retrieval.reason)}` : ''}`}</span> : null}
        </div> : null}
      </div> : null}
    </div>
  </SettingsSection>
}
