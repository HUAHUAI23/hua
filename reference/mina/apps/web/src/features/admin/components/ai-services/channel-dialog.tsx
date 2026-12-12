import { useState } from 'react'
import { ChevronDown, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { DEFAULT_ROUTE_WEIGHT, ROUTE_WEIGHT_MAX } from '@mina/contracts/schemas/ai-routing'
import type { PlatformChannel, SystemProvider } from '@mina/contracts/modules/admin'
import { AI_UPSTREAM_DEFINITIONS, apiFormatOf, effectiveUpstream, isMediaModelProvider, officialUpstream, upstreamAllowsCustomPaths, upstreamServes, type AiUpstream, type SiteUrls } from '@mina/contracts/schemas/ai-upstreams'
import type { ModelEndpointLimits } from '@mina/contracts/schemas/model-call'
import type { ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'
import { NumberStepper } from '../../../../components/form/NumberStepper'
import { aiProviderShortNames, mediaModelChoices } from '../../../../components/settings/ai-providers'
import { defaultConnectionName, upstreamPresets, upstreamPresetUrl, upstreamTitle } from '../../../../components/settings/ai-upstreams'
import { ConnectionField, MappingFields, mappingRecord, mappingRows, SecretField } from '../../../../components/settings/connection-fields'
import { cleanEndpoints, CustomizedMark, endpointsInvalid } from '../../../../components/settings/endpoint-fields'
import { UpstreamAddressFields, UpstreamKeyLink, UpstreamPicker, UpstreamSummary } from '../../../../components/settings/upstream-fields'
import { ModelCapabilityFields } from '../../../../components/settings/language-limits'
import { ModelChoicePicker } from '../../../../components/settings/model-choice-picker'
import { ApiClientError, getErrorMessage } from '../../../../lib/http'
import { createPlatformChannel, updatePlatformChannel } from '../../api/system-settings.client'
import { SystemModelPicker } from '../system-model-picker'
import { useAiServicesMutation } from './use-ai-services'

/**
 * Adds or edits one connection. A media connection starts from its channel (渠道) — the provider's
 * own API or a relay — and then needs only a key: the official address is fixed, a known relay's
 * is filled in, an empty name follows the channel, an empty model list serves everything and the
 * share starts equal to the others'. The channel is fixed once saved.
 */
export function ChannelDialog({ provider, providerName, channel, onClose }: {
  provider: SystemProvider
  providerName: string
  channel?: PlatformChannel
  onClose(): void
}) {
  const m = useMessages()
  const llm = provider === 'llm'
  const media = isMediaModelProvider(provider) ? provider : undefined
  const [upstream, setUpstream] = useState<AiUpstream | undefined>(() =>
    media ? (channel ? effectiveUpstream(media, channel.upstream, channel.baseUrl) : officialUpstream(media)) : undefined)
  const [name, setName] = useState(channel?.name ?? '')
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState(channel?.baseUrl ?? '')
  const [siteUrls, setSiteUrls] = useState<SiteUrls>(channel?.siteUrls ?? {})
  const [weight, setWeight] = useState(channel?.weight ?? DEFAULT_ROUTE_WEIGHT)
  const [models, setModels] = useState<string[]>(channel?.models ?? [])
  const [aliases, setAliases] = useState(mappingRows(channel?.modelAliases ?? {}))
  const [endpoints, setEndpoints] = useState<ProviderEndpoints>(channel?.endpoints ?? {})
  const [limits, setLimits] = useState<ModelEndpointLimits>(channel?.limits ?? {})
  const [detectedCleared, setDetectedCleared] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  // Only a single-address relay moves requests to paths of its own; another channel drops them.
  const cleanedEndpoints = media && upstream && upstreamAllowsCustomPaths(upstream, media) ? cleanEndpoints(endpoints) : {}
  const format = media && upstream ? apiFormatOf(upstream, media) : undefined
  const fallbackName = media && upstream ? defaultConnectionName(upstream, aiProviderShortNames[media], baseUrl, m) : ''
  // A collapsed section must not hide that the channel no longer uses the provider's own setup.
  const customized = aliases.length > 0 || Object.keys(limits).length > 0
  const [error, setError] = useState('')
  const allChoices = llm ? [] : [...mediaModelChoices(provider, 'image'), ...mediaModelChoices(provider, 'video')]
  // Only the models this channel offers.
  const choices = allChoices.filter(choice => !upstream || upstreamServes(upstream, provider, choice.value))
  const presets = media && upstream ? upstreamPresets(upstream, media, allChoices) : undefined
  const hasPresets = Boolean(presets && (presets.models.length || Object.keys(presets.aliases).length))
  /** A new channel takes what its channel brings: a relay's model names and models, and no address of the last pick. */
  const pickUpstream = (next: AiUpstream) => {
    if (!media) return
    const filled = upstreamPresets(next, media, allChoices)
    setUpstream(next); setAliases(mappingRows(filled.aliases)); setModels(filled.models)
    setBaseUrl(''); setSiteUrls({}); setEndpoints({})
  }
  const mutation = useAiServicesMutation(async () => {
    const modelAliases = mappingRecord(aliases)
    if (!modelAliases) throw new Error(m.ai_credentials_invalid_aliases())
    // Only a relay with one address of its own keeps it; the vendor's and a relay's known sites are fixed.
    const address = media && upstream && !upstreamAllowsCustomPaths(upstream, media) ? '' : baseUrl.trim()
    const fields = { name: name.trim() || fallbackName, baseUrl: address, weight, models, modelAliases, ...(llm ? { limits } : { endpoints: cleanedEndpoints, siteUrls }) }
    return channel
      ? updatePlatformChannel(channel.id, { expectedRevision: channel.revision, ...fields, ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}) })
      : createPlatformChannel(provider, { ...fields, ...(upstream ? { upstream } : {}), apiKey: apiKey.trim() })
  })
  const submit = () => {
    setError('')
    // The fields already say what is wrong with a path; saving simply waits for it.
    if (format && upstream && endpointsInvalid(format, cleanedEndpoints, baseUrl.trim() || upstreamPresetUrl(upstream) || '')) return
    mutation.mutate(undefined, {
      onSuccess: () => { toast.success(m.settings_saved()); onClose() },
      onError: failure => setError(failure instanceof ApiClientError && failure.code === 'SYSTEM_SETTINGS_CONFLICT' ? m.system_revision_conflict() : getErrorMessage(failure)),
    })
  }
  const reset = useAiServicesMutation(() => updatePlatformChannel(channel!.id, { expectedRevision: channel!.revision, resetDetected: true }))
  const busy = mutation.isPending
  // A relay often names models its own way, so its model names sit in the open; on the official
  // API they are a rare need (a private endpoint id) and stay under Advanced.
  const relay = Boolean(upstream && AI_UPSTREAM_DEFINITIONS[upstream].kind !== 'official')
  const aliasSection = <section className="grid gap-2">
    <div className="grid gap-1"><h3 className="m-0 text-sm font-medium">{m.ai_credentials_model_aliases()}</h3><p className="m-0 text-xs leading-5 text-muted-foreground">{m.ai_credentials_model_aliases_hint()}</p></div>
    <MappingFields rows={aliases} onChange={setAliases} {...(choices.length ? { keyOptions: choices } : {})} valuePlaceholder={m.ai_mapping_upstream_model()} />
  </section>
  const advanced = llm || !relay
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className="max-h-[90dvh] gap-0 overflow-y-auto rounded-md p-0 sm:max-w-[600px]" showCloseButton={!busy}>
      <DialogHeader className="px-5 pt-5 pb-4">
        <DialogTitle className="text-base">{channel ? m.system_channel_edit_title() : m.system_channel_add_title({ provider: providerName })}</DialogTitle>
        <DialogDescription className="leading-6">{m.system_channels_hint()}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => { event.preventDefault(); submit() }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-5 border-t border-border px-5 py-4">
          {media && upstream ? channel
            ? <UpstreamSummary upstream={upstream} providerName={providerName} />
            : <UpstreamPicker provider={media} providerName={providerName} value={upstream} onChange={pickUpstream} /> : null}
          {upstream && !channel && hasPresets ? <p className="-mt-2 mb-0 rounded-md bg-muted px-3 py-2 text-xs leading-5 text-foreground-secondary">{m.ai_upstream_presets_applied({ name: upstreamTitle(upstream, m) })}</p> : null}
          <ConnectionField label={m.ai_credentials_api_key()} hint={channel ? m.system_channel_key_keep({ preview: channel.keyPreview }) : m.ai_key_hint()}>
            <SecretField value={apiKey} onChange={setApiKey} required={!channel} {...(channel ? { placeholder: channel.keyPreview } : {})} />
          </ConnectionField>
          {upstream && !channel ? <UpstreamKeyLink upstream={upstream} /> : null}
          {media && upstream
            ? <UpstreamAddressFields provider={media} upstream={upstream} baseUrl={baseUrl} onBaseUrlChange={setBaseUrl} siteUrls={siteUrls} onSiteUrlsChange={setSiteUrls}
                endpoints={endpoints} onEndpointsChange={setEndpoints} />
            : <ConnectionField label={m.system_channel_endpoint()} hint={m.system_channel_endpoint_llm_hint()}>
              <Input className="h-8" type="url" required placeholder="https://api.example.com/v1" value={baseUrl} onChange={event => setBaseUrl(event.target.value)} />
            </ConnectionField>}
          <ConnectionField label={m.system_channel_name()} {...(fallbackName ? { hint: m.ai_connection_name_default({ name: fallbackName }) } : {})}>
            <Input className="h-8" required={!fallbackName} maxLength={80} placeholder={fallbackName || m.system_channel_name_placeholder()} value={name} onChange={event => setName(event.target.value)} />
          </ConnectionField>
          <div className="grid gap-5 sm:grid-cols-2">
            <ConnectionField label={m.system_channel_weight()} hint={m.system_channel_weight_hint()}>
              <NumberStepper ariaLabel={m.system_channel_weight()} min={0} max={ROUTE_WEIGHT_MAX} step={10} largeStep={100} value={weight} onChange={value => setWeight(value ?? 0)} />
            </ConnectionField>
            <ConnectionField label={m.system_channel_models()} hint={m.system_channel_models_hint()}>
              {llm
                ? <SystemModelPicker label={m.system_channel_models()} emptyLabel={m.system_channel_models_all()} provider="llm" capability="llm" multiple value={models} onChange={setModels} />
                : <ModelChoicePicker multiple allowCustom label={m.system_channel_models()} emptyLabel={m.system_channel_models_all()} options={choices} value={models} onChange={setModels} />}
            </ConnectionField>
          </div>
          {relay ? aliasSection : null}
          {advanced ? <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="border-t border-border pt-1">
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" className="h-8 w-full justify-start px-2 text-sm font-medium">
                {m.settings_advanced()}
                {customized && !advancedOpen ? <CustomizedMark /> : null}
                <ChevronDown aria-hidden className={cn('ml-auto size-4 text-muted-foreground transition-transform', customized && !advancedOpen && 'ml-0', advancedOpen && 'rotate-180')} />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="grid gap-6 px-0.5 pt-3">
              {llm ? <ModelCapabilityFields limits={limits} onChange={setLimits} detected={detectedCleared ? [] : channel?.detected ?? []} resetting={reset.isPending}
                {...(channel ? { onResetDetected: () => reset.mutate(undefined, { onSuccess: () => { setDetectedCleared(true); toast.success(m.ai_model_detected_reset_done()) }, onError: failure => setError(getErrorMessage(failure)) }) } : {})} /> : null}
              {aliasSection}
            </CollapsibleContent>
          </Collapsible> : null}
          {error ? <p role="alert" className="m-0 rounded-md bg-destructive/5 p-3 text-sm leading-6 text-destructive">{error}</p> : null}
        </fieldset>
        <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{m.settings_cancel()}</Button>
          <Button type="submit" disabled={busy || !(name.trim() || fallbackName) || (!channel && !apiKey.trim())}>{busy ? <Loader2 className="animate-spin" size={16} /> : null}{m.settings_save()}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
