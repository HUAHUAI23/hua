import { useState } from 'react'
import { ChevronDown, Loader2, RotateCcw } from 'lucide-react'
import { toast } from 'sonner'
import type { SystemProviderConfig, SystemProviderView } from '@mina/contracts/modules/admin'
import { defaultModelExecutionLimits, defaultQualityReviewSettings, systemProviderCapabilities } from '@mina/contracts/modules/admin'
import { formatDateTime } from '@mina/i18n'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Input } from '@mina/ui/components/input'
import { SelectField } from '@mina/ui/components/select-field'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'
import { useI18n } from '../../../../app/i18n-provider'
import { NumberStepper } from '../../../../components/form/NumberStepper'
import { LanguageCapacity, LanguageTimeouts, QualityReviewTimeouts, SettingsGroup } from '../../../../components/settings/language-limits'
import { ConnectionField } from '../../../../components/settings/connection-fields'
import { LanguageModelUses } from '../../../../components/settings/language-model-uses'
import { ModelChoicePicker } from '../../../../components/settings/model-choice-picker'
import { isTextOnlyLanguageModel, languageModelChoices } from '../../../language-models/domain/language-model-choices'
import { useLanguageModels } from '../../../language-models/hooks/use-language-models'
import { ApiClientError, getErrorMessage } from '../../../../lib/http'
import { resetSystemProvider, saveSystemProvider } from '../../api/system-settings.client'
import { SystemModelPicker } from '../system-model-picker'
import { useAiServicesMutation } from './use-ai-services'
import { AccountModelDefaults } from './account-model-defaults'

/** Whole minutes cover the usual choices; 3 is the shipped default, 5+ suits 2K/4K images. */
const TIMEOUT_PRESET_MINUTES = [1, 3, 5, 10] as const
const selectClass = 'h-8 w-full rounded-md border border-transparent bg-muted px-2 text-sm hover:bg-accent focus:border-input focus:bg-background focus:ring-2 focus:ring-(--ring-soft) focus:outline-none'

/**
 * How the platform offers this provider, apart from how it reaches it: which models are on, how
 * long a request may take, and for the language service its model tiers and limits.
 */
export function ServiceSettingsForm({ item }: { item: SystemProviderView }) {
  const { locale, messages: m } = useI18n()
  const [config, setConfig] = useState(item.config)
  const [error, setError] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const llm = item.provider === 'llm'
  // The platform's language models by official id, recommended ones first; any other id can be typed.
  const catalogue = useLanguageModels().data?.items
  const scriptChoices = languageModelChoices({ models: catalogue, listed: [config.mainModel, config.fastModel, config.judgeModel].filter(Boolean), use: 'script', m })
  const served: readonly string[] = systemProviderCapabilities[item.provider]
  const set = <K extends keyof SystemProviderConfig>(key: K, value: SystemProviderConfig[K]) => setConfig(current => ({ ...current, [key]: value }))
  const mutation = useAiServicesMutation((reset: boolean) => reset
    ? resetSystemProvider(item.provider, item.revision)
    : saveSystemProvider(item.provider, { expectedRevision: item.revision, config: { ...config, imageModels: config.imageModels.filter(Boolean), videoModels: config.videoModels.filter(Boolean) } }))
  const run = (reset: boolean) => {
    setError('')
    mutation.mutate(reset, {
      onSuccess: () => toast.success(m.settings_saved()),
      onError: failure => setError(failure instanceof ApiClientError && failure.code === 'SYSTEM_SETTINGS_CONFLICT' ? m.system_revision_conflict() : getErrorMessage(failure)),
    })
  }
  const changed = JSON.stringify(config) !== JSON.stringify(item.config)
  return <form className="grid gap-4" onSubmit={event => { event.preventDefault(); run(false) }}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid gap-1">
        <h2 className="m-0 text-sm font-semibold">{m.system_service_title()}</h2>
        <p className="m-0 max-w-2xl text-xs leading-5 text-muted-foreground">{llm ? m.system_service_hint_llm() : m.system_service_hint()}</p>
      </div>
      <span className="rounded-sm bg-muted px-2 py-1 text-xs text-muted-foreground">{item.source === 'database' ? m.system_source_database() : m.system_source_env()}{item.updatedAt ? ` · ${formatDateTime(item.updatedAt, locale)}` : ''}</span>
    </div>
    <fieldset className="grid min-w-0 gap-x-6 gap-y-5 md:grid-cols-2" disabled={mutation.isPending}>
      {llm ? <>
        <div className="md:col-span-2">
          <LanguageModelUses
            canvasWarning={isTextOnlyLanguageModel(catalogue, config.chatModel || config.mainModel) ? m.llm_canvas_text_only() : undefined}
            canvas={<ModelChoicePicker allowCustom label={m.llm_use_canvas()} emptyLabel={m.llm_same_as_script()}
              options={languageModelChoices({ models: catalogue, listed: [config.chatModel], use: 'canvas', m })} value={config.chatModel ? [config.chatModel] : []} onChange={values => set('chatModel', values[0] ?? '')} />}
            canvasHint={m.llm_use_canvas_hint_follow()}
            script={<ModelChoicePicker allowCustom clearable={false} label={m.llm_use_script()} emptyLabel={m.system_model_choose()}
              options={scriptChoices} value={config.mainModel ? [config.mainModel] : []} onChange={values => set('mainModel', values[0] ?? '')} />}
            scriptHint={m.llm_use_script_hint_platform()} />
        </div>
        <ConnectionField label={m.system_provider_name()}><Input className="h-8" required value={config.providerName} onChange={event => set('providerName', event.target.value)} /></ConnectionField>
      </> : <>
        <ConnectionField label={m.ai_credentials_capability_image()} hint={m.system_models_hint()}><SystemModelPicker label={m.ai_credentials_capability_image()} provider={item.provider} capability="image" multiple value={config.imageModels} onChange={values => set('imageModels', values)} /></ConnectionField>
        {served.includes('video') ? <ConnectionField label={m.ai_credentials_capability_video()} hint={m.system_models_hint()}><SystemModelPicker label={m.ai_credentials_capability_video()} provider={item.provider} capability="video" multiple value={config.videoModels} onChange={values => set('videoModels', values)} /></ConnectionField> : null}
        {/* Presets in minutes for the usual choice; the stepper keeps any exact value in seconds. */}
        <ConnectionField label={m.system_timeout()} hint={m.system_media_timeout_hint()}>
          <NumberStepper ariaLabel={m.system_timeout()} min={10} max={1800} step={10} largeStep={60} suffix={m.admin_runtime_unit_seconds()} value={Math.round(config.timeoutMs / 1000)} onChange={value => set('timeoutMs', (value ?? 180) * 1000)} />
          <ToggleGroup type="single" size="sm" aria-label={m.system_timeout_presets()} className="w-full gap-0.5 rounded-md bg-muted p-0.5"
            value={TIMEOUT_PRESET_MINUTES.some(minutes => minutes * 60_000 === config.timeoutMs) ? String(config.timeoutMs / 60_000) : ''}
            onValueChange={value => { if (value) set('timeoutMs', Number(value) * 60_000) }}>
            {TIMEOUT_PRESET_MINUTES.map(minutes => <ToggleGroupItem key={minutes} value={String(minutes)}
              className="h-6 flex-1 px-2.5 text-xs font-normal text-muted-foreground tabular-nums data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">{m.form_duration_minutes({ minutes })}</ToggleGroupItem>)}
          </ToggleGroup>
        </ConnectionField>
      </>}
      {llm ? <div className="md:col-span-2"><AccountModelDefaults config={config} catalogue={catalogue} onChange={values => set('accountModelDefaults', values)} /></div> : null}
      {llm ? <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="border-t border-border pt-1 md:col-span-2">
        <CollapsibleTrigger asChild><Button type="button" variant="ghost" className="h-8 w-full justify-between px-2 text-sm font-medium">{m.settings_advanced()}<ChevronDown aria-hidden className={cn('size-4 text-muted-foreground transition-transform', advancedOpen && 'rotate-180')} /></Button></CollapsibleTrigger>
        <CollapsibleContent className="grid gap-6 pt-3">
          <LanguageTimeouts limits={config.llmExecutionLimits ?? defaultModelExecutionLimits()}
            onChange={limits => set('llmExecutionLimits', limits)} />
          <QualityReviewTimeouts settings={config.qualityReview ?? defaultQualityReviewSettings()}
            onChange={settings => set('qualityReview', settings)} />
          <LanguageCapacity limits={config.llmRequestLimits ?? {}} onChange={limits => set('llmRequestLimits', limits)} />
          <SettingsGroup title={m.system_ai_models_more_title()}>
          <ConnectionField label={m.ai_credentials_structured_outputs()}><SelectField
            className={selectClass}
            value={String(config.structuredOutputMode)}
            onValueChange={(nextValue) => set('structuredOutputMode', nextValue as 'schema' | 'json' | 'text')}
            options={[{ value: 'schema', label: 'JSON Schema' }, { value: 'json', label: 'JSON' }, { value: 'text', label: m.system_structured_text() }]}
          /></ConnectionField>
          </SettingsGroup>
          <SettingsGroup title={m.llm_script_helpers_title()} hint={m.llm_script_helpers_hint()}>
          <ConnectionField label={m.llm_script_fast_model()}><ModelChoicePicker allowCustom label={m.llm_script_fast_model()} emptyLabel={m.llm_same_as_script()} options={scriptChoices} value={config.fastModel ? [config.fastModel] : []} onChange={values => set('fastModel', values[0] ?? '')} /></ConnectionField>
          <ConnectionField label={m.llm_script_judge_model()}><ModelChoicePicker allowCustom label={m.llm_script_judge_model()} emptyLabel={m.llm_same_as_script()} options={scriptChoices} value={config.judgeModel ? [config.judgeModel] : []} onChange={values => set('judgeModel', values[0] ?? '')} /></ConnectionField>
          </SettingsGroup>
        </CollapsibleContent>
      </Collapsible> : null}
      {error ? <div role="alert" className="rounded-md bg-destructive/5 p-3 text-sm text-destructive md:col-span-2">{error}</div> : null}
    </fieldset>
    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-4">
      <div className="grid gap-2">
        <p className="m-0 text-xs text-muted-foreground">{m.system_source_hint()}</p>
        {item.source === 'database' ? <Button type="button" className="h-8 w-fit px-0 text-muted-foreground" variant="link" disabled={mutation.isPending} onClick={() => { if (window.confirm(m.system_restore_confirm())) run(true) }}><RotateCcw size={13} />{m.system_restore()}</Button> : null}
      </div>
      <Button className="h-8" disabled={mutation.isPending || !changed} type="submit">{mutation.isPending ? <Loader2 className="animate-spin" size={16} /> : null}{m.settings_save()}</Button>
    </div>
  </form>
}
