import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Check, ChevronDown, ChevronRight, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { AiCredentialPublicProviderConfigSchema, CreateAiCredentialSchema, type AiCapability, type AiCredential, type AiCredentialProvider, type AiCredentialVersionInput } from '@mina/contracts/modules/ai-credentials'
import type { ModelEndpointLimits } from '@mina/contracts/schemas/model-call'
import { endpointsForCapability, type ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'
import { AI_UPSTREAM_DEFINITIONS, apiFormatOf, bundleUpstreams, effectiveUpstream, officialUpstream, upstreamAllowsCustomPaths, upstreamServes, type AiUpstream, type SiteUrls } from '@mina/contracts/schemas/ai-upstreams'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../app/i18n-provider'
import { aiCredentialProvidersFor, aiProviderModelHints, aiProviderNames, aiProviderShortNames, aiProviderSupportsModelAliases, mediaModelChoices } from '../../../components/settings/ai-providers'
import { defaultConnectionName, upstreamPresets, upstreamPresetUrl, upstreamTitle } from '../../../components/settings/ai-upstreams'
import { ConnectionField, MappingFields, mappingRecord, mappingRows, SecretField } from '../../../components/settings/connection-fields'
import { cleanEndpoints, CustomizedMark, endpointsInvalid } from '../../../components/settings/endpoint-fields'
import { UpstreamAddressFields, UpstreamKeyLink, UpstreamPicker, UpstreamSummary } from '../../../components/settings/upstream-fields'
import { ModelCapabilityFields } from '../../../components/settings/language-limits'
import { languageModelChoices } from '../../language-models/domain/language-model-choices'
import { useLanguageModels } from '../../language-models/hooks/use-language-models'
import { ModelChoicePicker } from '../../../components/settings/model-choice-picker'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { useAiCredentialMutations } from '../hooks/use-ai-credentials'
import { BundleConnectionDialog } from './bundle-connection-dialog'

/**
 * Adds or manages one personal connection: what it is for, whose models, then where the key comes
 * from (渠道) and the key itself. The official API needs nothing else; a relay brings its address
 * and, when it renames models, its model names. A saved connection keeps its channel.
 */
export function AiConnectionDialog({ initialCapability, credential, onClose }: { initialCapability?: AiCapability; credential?: AiCredential; onClose(): void }) {
  const m = useMessages(); const mutations = useAiCredentialMutations()
  const config = credential?.providerConfig
  const [step, setStep] = useState(credential ? 2 : initialCapability ? 1 : 0)
  const [capability, setCapability] = useState<AiCapability>(credential?.capability ?? initialCapability ?? 'image')
  const [provider, setProvider] = useState<AiCredentialProvider>(credential?.provider ?? (initialCapability === 'llm' ? 'openai_compatible' : 'google'))
  const [label, setLabel] = useState(credential?.label ?? ''); const [key, setKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(config?.provider === 'openai_compatible' ? config.baseUrl : config?.baseUrl ?? '')
  const catalogue = useLanguageModels().data?.items
  const scriptChoices = languageModelChoices({ models: catalogue, use: 'script', m })
  const [structured, setStructured] = useState(config?.provider === 'openai_compatible' ? config.supportsStructuredOutputs : true)
  const savedUpstream = config && config.provider !== 'openai_compatible' ? effectiveUpstream(config.provider, config.upstream, config.baseUrl) : undefined
  const [pickedUpstream, setPickedUpstream] = useState<AiUpstream | undefined>(savedUpstream)
  const [models, setModels] = useState<string[]>(config?.allowedModels ?? [])
  const [aliases, setAliases] = useState(mappingRows(config && config.provider !== 'openai_compatible' ? config.modelAliases ?? {} : {}))
  const [endpoints, setEndpoints] = useState<ProviderEndpoints>(config && config.provider !== 'openai_compatible' ? config.endpoints ?? {} : {})
  const [siteUrls, setSiteUrls] = useState<SiteUrls>(config && config.provider !== 'openai_compatible' ? config.siteUrls ?? {} : {})
  const [limits, setLimits] = useState<ModelEndpointLimits>(credential?.limits ?? {})
  const [detectedCleared, setDetectedCleared] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(Object.keys(credential?.limits ?? {}).length > 0)
  const [activate, setActivate] = useState(true); const [error, setError] = useState(''); const [endpointError, setEndpointError] = useState('')
  // An all-in-one relay is the first choice of a new connection: one key, every use, nothing else to fill.
  const [bundle, setBundle] = useState<AiUpstream>()
  const mediaCapability = capability === 'llm' ? 'image' : capability
  const busy = mutations.create.isPending || mutations.update.isPending
  const names = { image: m.ai_credentials_capability_image(), video: m.ai_credentials_capability_video(), llm: m.ai_credentials_capability_llm() }
  const providerNames = aiProviderNames
  const media = provider === 'openai_compatible' ? undefined : provider
  // Going back a step to another provider falls back to that provider's own API.
  const upstream = media ? (pickedUpstream && apiFormatOf(pickedUpstream, media) ? pickedUpstream : officialUpstream(media)) : undefined
  const relay = Boolean(upstream && AI_UPSTREAM_DEFINITIONS[upstream].kind !== 'official')
  const format = media && upstream ? apiFormatOf(upstream, media) : undefined
  const supportsAliases = aiProviderSupportsModelAliases(provider)
  const capabilityChoices = mediaModelChoices(provider, capability)
  // Only this provider's models for this capability, as this channel offers them: anything else could never run on the key.
  const modelChoices = capabilityChoices.filter(choice => !upstream || upstreamServes(upstream, provider, choice.value))
  // Only what this channel and use can send: the official API and a relay's known sites have no paths to move.
  const cleanedEndpoints = format && media && upstream && upstreamAllowsCustomPaths(upstream, media) ? endpointsForCapability(format, cleanEndpoints(endpoints), mediaCapability) : {}
  const presets = media && upstream ? upstreamPresets(upstream, media, capabilityChoices) : undefined
  const hasPresets = Boolean(presets && (presets.models.length || Object.keys(presets.aliases).length))
  /** A new connection takes what its channel brings: a relay's model names and models, and no address of the last pick. */
  const pickUpstream = (next: AiUpstream) => {
    if (!media) return
    const filled = upstreamPresets(next, media, capabilityChoices)
    setPickedUpstream(next); setAliases(mappingRows(filled.aliases)); setModels(filled.models)
    setBaseUrl(''); setSiteUrls({}); setEndpoints({}); setEndpointError('')
  }
  /** Another use or provider starts the connection over, from that provider's own API. */
  const restart = () => { setPickedUpstream(undefined); setAliases([]); setModels([]); setBaseUrl(''); setSiteUrls({}); setEndpoints({}) }
  // A collapsed section must not hide that the connection no longer uses the defaults.
  const customized = provider === 'openai_compatible'
    ? Boolean(models.length || !structured || Object.keys(limits).length)
    : Boolean((!relay && aliases.length) || models.length)
  const fallbackName = media && upstream ? `${defaultConnectionName(upstream, aiProviderShortNames[media], baseUrl, m)} · ${names[capability]}` : `${providerNames[provider]} · ${names[capability]}`
  const submit = async () => {
    setError(''); setEndpointError('')
    // The path fields already say what is wrong; saving waits for them.
    if (format && upstream && endpointsInvalid(format, cleanedEndpoints, baseUrl.trim() || upstreamPresetUrl(upstream) || '')) return
    try {
      const modelAliases = mappingRecord(aliases)
      if (!modelAliases) throw new Error(m.ai_credentials_invalid_aliases())
      // The official API's address is fixed; a relay carries its own address and paths, or the site addresses someone changed.
      const ownAddress = media && upstream && upstreamAllowsCustomPaths(upstream, media)
      const address = {
        ...(ownAddress && baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
        ...(Object.keys(cleanedEndpoints).length ? { endpoints: cleanedEndpoints } : {}),
        ...(relay && Object.keys(siteUrls).length ? { siteUrls } : {}),
      }
      const version: AiCredentialVersionInput = provider === 'openai_compatible'
        ? { ...(config?.provider === 'openai_compatible' ? config : {}), provider, capability: 'llm', apiKey: key, baseUrl, allowedModels: models, supportsStructuredOutputs: structured }
        : provider === 'google' ? { provider, upstream: upstream!, capability: mediaCapability, apiKey: key, allowedModels: models, ...(Object.keys(modelAliases).length ? { modelAliases } : {}), ...address }
          : provider === 'openai' ? { provider, upstream: upstream!, capability: 'image', apiKey: key, allowedModels: models, modelAliases, ...address }
            : { provider, upstream: upstream!, capability: mediaCapability, apiKey: key, allowedModels: models, modelAliases, ...address }
      const name = label.trim() || fallbackName
      if (credential) {
        const { apiKey: _key, ...nextConfig } = version
        // A connection saved before channels existed compares as the channel it is read as.
        const saved = config && config.provider !== 'openai_compatible' ? { ...config, upstream: savedUpstream } : config
        // An empty model list and no list both mean every model the upstream offers.
        const comparable = (value: unknown) => {
          const parsed: Record<string, unknown> = AiCredentialPublicProviderConfigSchema.parse(value)
          const { allowedModels, ...rest } = parsed
          return JSON.stringify(Array.isArray(allowedModels) && allowedModels.length ? parsed : rest)
        }
        const changed = comparable(nextConfig) !== comparable(saved)
        // The saved key goes on to the same addresses on its own; a new address needs it typed again.
        const addressOf = (value: { baseUrl?: string | undefined; siteUrls?: unknown; endpoints?: unknown } | undefined) =>
          JSON.stringify({ baseUrl: (value?.baseUrl ?? '').replace(/\/+$/, ''), siteUrls: value?.siteUrls ?? {}, endpoints: value?.endpoints ?? {} })
        if (changed && !key && addressOf(nextConfig) !== addressOf(saved)) throw new Error(m.ai_credentials_key_for_address())
        // The model's capacity is not part of the key, so changing it never asks for the key again.
        const limitsChanged = provider === 'openai_compatible' && JSON.stringify(limits) !== JSON.stringify(credential.limits ?? {})
        await mutations.update.mutateAsync({ credentialId: credential.id, input: { label: name, ...(key || changed ? { newVersion: key ? version : nextConfig } : {}),
          ...(limitsChanged ? { limits: Object.keys(limits).length ? limits : null } : {}) } })
      } else {
        const input = CreateAiCredentialSchema.parse({ ...version, label: name, activate, ...(provider === 'openai_compatible' && Object.keys(limits).length ? { limits } : {}) })
        await mutations.create.mutateAsync(input)
      }
      setKey(''); mutations.create.reset(); mutations.update.reset(); toast.success(m.ai_connected()); onClose()
    } catch (failure) {
      if (failure instanceof ApiClientError && failure.code === 'AI_CREDENTIAL_ENDPOINT_REJECTED') {
        setEndpointError(getErrorMessage(failure))
        // A language connection's address sits in the open; nothing to unfold for it.
      }
      else setError(getErrorMessage(failure))
      mutations.create.reset(); mutations.update.reset()
    }
  }
  // A relay often names models its own way, so its model names sit in the open; on the official API they stay under Advanced.
  const aliasSection = <section className="grid gap-2" aria-labelledby="connection-model-aliases">
    <div className="grid gap-1"><h3 id="connection-model-aliases" className="m-0 text-sm font-medium">{m.ai_credentials_model_aliases()}</h3><p className="m-0 text-xs leading-5 text-muted-foreground">{m.ai_credentials_model_aliases_hint()}</p></div>
    <MappingFields rows={aliases} onChange={setAliases} keyOptions={modelChoices} valuePlaceholder={m.ai_mapping_upstream_model()} />
  </section>
  if (bundle) return <BundleConnectionDialog upstream={bundle} onBack={() => setBundle(undefined)} onClose={onClose} />
  return <Dialog open onOpenChange={value => { if (!value && !busy) onClose() }}>
    <DialogContent className="max-h-[90dvh] gap-0 overflow-y-auto rounded-md p-0 sm:max-w-[600px]" showCloseButton={!busy}>
      <DialogHeader className="px-5 pt-5 pb-4"><DialogTitle className="text-base">{credential ? m.ai_manage() : m.ai_connect()}</DialogTitle><DialogDescription className="leading-6">{m.ai_personal_hint()}</DialogDescription></DialogHeader>
      {!credential ? <ol className="m-0 flex list-none justify-between gap-2 border-y border-border bg-background px-5 py-3">{[m.ai_step_use(), m.ai_step_provider(), m.ai_step_connect()].map((name, index) => <li key={name} aria-current={step === index ? 'step' : undefined} className={cn('flex items-center gap-2 text-xs sm:text-sm', index <= step ? 'text-foreground' : 'text-muted-foreground')}><span className={cn('grid size-6 shrink-0 place-items-center rounded-full text-xs', index === step ? 'bg-foreground text-background' : 'bg-muted')}>{index < step ? <Check size={13} /> : index + 1}</span><span>{name}</span></li>)}</ol> : null}
      <form onSubmit={event => { event.preventDefault(); if (step < 2) setStep(step + 1); else void submit() }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-5 px-5 py-4">
          {step === 0 ? bundleUpstreams().map(upstream => <button type="button" key={upstream} onClick={() => setBundle(upstream)}
            className="flex items-center gap-3 rounded-md border border-border px-3 py-3 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2"><strong className="text-sm font-semibold">{upstreamTitle(upstream, m)}</strong><span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary">{m.ai_bundle_recommended()}</span></span>
              <span className="mt-1 block text-xs text-muted-foreground">{m.ai_bundle_entry_hint()}</span>
            </span>
            <ChevronRight aria-hidden size={16} className="shrink-0 text-muted-foreground" />
          </button>) : null}
          {step === 0 && bundleUpstreams().length ? <div className="-my-1 flex items-center gap-3 text-xs text-muted-foreground"><span aria-hidden className="h-px flex-1 bg-border" />{m.ai_bundle_or_other()}<span aria-hidden className="h-px flex-1 bg-border" /></div> : null}
          {step === 0 ? <div role="radiogroup" aria-label={m.ai_step_use()} className="grid gap-3">{([{ value: 'image', hint: m.ai_image_hint() }, { value: 'video', hint: m.ai_video_hint() }, { value: 'llm', hint: m.ai_llm_hint() }] as const).map(({ value, hint }) => <button type="button" role="radio" aria-checked={capability === value} key={value} onClick={() => { if (value !== capability) restart(); setCapability(value); setProvider(aiCredentialProvidersFor(value)[0] ?? 'google') }} className={cn('flex items-center gap-3 rounded-md px-3 py-2 text-left transition-colors', capability === value ? 'bg-accent' : 'hover:bg-accent')}><span className="flex-1"><strong className="block text-sm font-semibold">{names[value]}</strong><span className="mt-1 block text-xs text-muted-foreground">{hint}</span></span>{capability === value ? <Check size={16} className="text-primary" /> : null}</button>)}</div> : null}
          {step === 1 ? <div role="radiogroup" aria-label={m.ai_step_provider()} className="grid gap-3">{aiCredentialProvidersFor(capability).map(value => <button type="button" role="radio" aria-checked={provider === value} key={value} onClick={() => { if (value !== provider) restart(); setProvider(value) }} className={cn('flex items-center gap-3 rounded-md px-3 py-2 text-left', provider === value ? 'bg-accent' : 'hover:bg-accent')}><span className="flex-1"><strong className="block text-base font-semibold">{providerNames[value]}</strong><span className="mt-1 block text-sm text-muted-foreground">{aiProviderModelHints[value]}</span></span>{provider === value ? <Check size={16} className="text-primary" /> : null}</button>)}</div> : null}
          {step === 2 ? <>
            <div className="flex flex-wrap items-center gap-2 text-sm"><span className="font-semibold">{providerNames[provider]}</span><ChevronRight size={14} className="text-muted-foreground" /><span className="text-muted-foreground">{names[capability]}</span></div>
            {media && upstream ? credential
              ? <UpstreamSummary upstream={upstream} providerName={providerNames[provider]} />
              : <UpstreamPicker provider={media} providerName={providerNames[provider]} value={upstream} onChange={pickUpstream} /> : null}
            {upstream && !credential && hasPresets ? <p className="-mt-2 mb-0 rounded-md bg-muted px-3 py-2 text-xs leading-5 text-foreground-secondary">{m.ai_upstream_presets_applied({ name: upstreamTitle(upstream, m) })}</p> : null}
            <ConnectionField label={m.ai_credentials_api_key()} hint={credential ? m.ai_credentials_api_key_reenter() : m.ai_key_hint()}><SecretField value={key} onChange={setKey} required={!credential} {...(credential ? { placeholder: credential.keyPreview } : {})} /></ConnectionField>
            {upstream && !credential ? <UpstreamKeyLink upstream={upstream} /> : null}
            {provider === 'openai_compatible' ? <>
              <ConnectionField label={m.ai_credentials_base_url()} hint={m.ai_base_url_hint()}><Input className="h-8" type="url" required placeholder="https://api.example.com/v1" value={baseUrl} aria-invalid={Boolean(endpointError)} onChange={event => { setBaseUrl(event.target.value); setEndpointError('') }} /></ConnectionField>
              {endpointError ? <p role="alert" className="m-0 text-xs leading-5 text-destructive">{endpointError}</p> : null}
              <ConnectionField label={m.ai_credentials_allowed_models()} hint={m.ai_models_hint()}>
                <ModelChoicePicker multiple label={m.ai_credentials_allowed_models()} emptyLabel={m.ai_models_all()} options={scriptChoices} value={models} onChange={setModels} />
              </ConnectionField>
              <p className="m-0 text-xs leading-5 text-muted-foreground">{m.model_defaults_connection_hint()} <Link className="text-primary hover:underline" to="/account/agent">{m.model_defaults_configure()}</Link></p>
            </> : media && upstream ? <UpstreamAddressFields provider={media} upstream={upstream} capability={mediaCapability} models={capabilityChoices.map(choice => choice.value)} baseUrl={baseUrl}
              onBaseUrlChange={value => { setBaseUrl(value); setEndpointError('') }} siteUrls={siteUrls} onSiteUrlsChange={value => { setSiteUrls(value); setEndpointError('') }}
              endpoints={endpoints} onEndpointsChange={setEndpoints} {...(endpointError ? { error: endpointError } : {})} /> : null}
            {relay && supportsAliases ? aliasSection : null}
            <ConnectionField label={m.ai_connection_name()} hint={m.ai_connection_name_default({ name: fallbackName })}><Input className="h-8" maxLength={80} placeholder={fallbackName} value={label} onChange={event => setLabel(event.target.value)} /></ConnectionField>
            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="border-t border-border pt-1">
              <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost" className="h-8 w-full justify-start px-2 text-sm font-medium">
                  {m.settings_advanced()}
                  {customized && !advancedOpen ? <CustomizedMark /> : null}
                  <ChevronDown aria-hidden className={cn('ml-auto size-4 text-muted-foreground transition-transform', customized && !advancedOpen && 'ml-0', advancedOpen && 'rotate-180')} />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="grid gap-5 px-0.5 pt-3">
                {provider === 'openai_compatible' ? <>
                  <label className="flex items-center gap-2 text-sm"><Checkbox checked={structured} onCheckedChange={value => setStructured(value === true)} />{m.ai_credentials_structured_outputs()}</label>
                  <div className="border-t border-border pt-4">
                    <ModelCapabilityFields limits={limits} onChange={setLimits} detected={detectedCleared ? [] : credential?.detected ?? []} resetting={mutations.update.isPending}
                      {...(credential ? { onResetDetected: () => { void mutations.update.mutateAsync({ credentialId: credential.id, input: { resetDetected: true } })
                        .then(() => { setDetectedCleared(true); toast.success(m.ai_model_detected_reset_done()) }, failure => setError(getErrorMessage(failure))) } } : {})} />
                  </div>
                </> : <>
                  {!relay && supportsAliases ? aliasSection : null}
                  <ConnectionField label={m.ai_credentials_allowed_models()} hint={m.ai_models_hint()}>
                    <ModelChoicePicker multiple label={m.ai_credentials_allowed_models()} emptyLabel={m.ai_models_all()} options={modelChoices} value={models} onChange={setModels} />
                  </ConnectionField>
                </>}
              </CollapsibleContent>
            </Collapsible>
            {!credential ? <label className="flex items-start gap-2.5 rounded-md bg-muted p-3 text-sm"><Checkbox className="mt-0.5" checked={activate} onCheckedChange={value => setActivate(value === true)} /><span>{m.ai_credentials_activate_after_save()}<span className="mt-1 block text-xs leading-5 text-muted-foreground">{m.ai_personal_hint()}</span></span></label> : null}
          </> : null}
          {error ? <p role="alert" className="m-0 rounded-md bg-destructive/5 p-3 text-sm leading-6 text-destructive">{error}</p> : null}
        </fieldset>
        <div className="flex items-center justify-between gap-3 border-t border-border bg-background px-5 py-3"><Button type="button" variant="outline" disabled={busy} onClick={() => { if (step > 0 && !credential) setStep(step - 1); else onClose() }}>{step > 0 && !credential ? m.settings_back() : m.settings_cancel()}</Button><Button className="h-8 px-5" type="submit" disabled={busy}>{busy ? <Loader2 className="animate-spin" size={16} /> : null}{step < 2 ? m.settings_next() : m.ai_connect_save()}{step < 2 ? <ChevronRight size={15} /> : null}</Button></div>
      </form>
    </DialogContent>
  </Dialog>
}
