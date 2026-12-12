import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ChevronDown, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { PlatformChannel, SystemSettingsOverview } from '@mina/contracts/modules/admin'
import { bundleMemberServing, type AiUpstream, type BundleUse, type SiteUrls } from '@mina/contracts/schemas/ai-upstreams'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'
import { upstreamTitle } from '../../../../components/settings/ai-upstreams'
import { BundleAddressFields, BundleUseList, bundleKeyPreview, bundleUsesOf } from '../../../../components/settings/bundle-fields'
import { ConnectionField, SecretField } from '../../../../components/settings/connection-fields'
import { CustomizedMark } from '../../../../components/settings/endpoint-fields'
import { UpstreamKeyLink } from '../../../../components/settings/upstream-fields'
import { ApiClientError, getErrorMessage } from '../../../../lib/http'
import { BundleRealPersonSwitch } from '../../../media-review/components/BundleRealPersonSwitch'
import { useBundleReviewSync } from '../../../media-review/hooks/use-media-review'
import { createPlatformBundle, updatePlatformBundle } from '../../api/system-settings.client'
import { aiServicesQueryKey, useAiServicesMutation } from './use-ai-services'

/** A platform bundle: the channels one relay key opened, across the providers they serve. */
export interface PlatformBundle { id: string; upstream: AiUpstream; channels: PlatformChannel[] }

/** The use a bundle channel plays. */
export const platformBundleUse = (bundle: Pick<PlatformBundle, 'upstream'>, channel: PlatformChannel): BundleUse | undefined =>
  bundleMemberServing(bundle.upstream, channel.provider, channel.models)?.use

/**
 * Adds or edits a platform 蘑菇云 key. Like the personal form, a key is all it takes; the platform's
 * language models use the catalogue's relay names. Another key
 * is another bundle; real-person registration with the key is on unless turned off under Advanced.
 */
export function PlatformBundleDialog({ upstream, bundle, onClose }: {
  upstream: AiUpstream
  bundle?: PlatformBundle
  onClose(): void
}) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const name = upstreamTitle(upstream, m)
  const review = useBundleReviewSync('platform')
  const isVideo = (channel: PlatformChannel) => platformBundleUse({ upstream }, channel) === 'video'
  const savedUses = bundle ? [...new Set(bundle.channels.map(channel => platformBundleUse(bundle, channel)).filter((use): use is BundleUse => Boolean(use)))] : undefined
  const savedSites = Object.assign({}, ...(bundle?.channels.filter(channel => channel.provider !== 'llm').map(channel => channel.siteUrls) ?? [])) as SiteUrls
  const [label, setLabel] = useState(bundle?.channels[0]?.name ?? '')
  const [apiKey, setApiKey] = useState('')
  const [realPersonChoice, setRealPersonChoice] = useState<boolean>()
  const realPerson = realPersonChoice ?? review.isOn(bundle?.channels.filter(isVideo).map(channel => channel.id) ?? [])
  const [syncing, setSyncing] = useState(false)
  const [uses, setUses] = useState<BundleUse[]>(savedUses ?? bundleUsesOf(upstream))
  const [siteUrls, setSiteUrls] = useState<SiteUrls>(savedSites)
  const [llmBaseUrl, setLlmBaseUrl] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [error, setError] = useState('')
  const llmOn = uses.includes('llm')
  const customized = Object.keys(siteUrls).length > 0 || Boolean(llmBaseUrl) || !realPerson
  const mutation = useAiServicesMutation(async () => {
    const llm = llmOn && llmBaseUrl.trim() ? { baseUrl: llmBaseUrl.trim() } : undefined
    if (!bundle) {
      const before = new Set(queryClient.getQueryData<SystemSettingsOverview>(aiServicesQueryKey)?.items.flatMap(item => item.channels.map(channel => channel.id)))
      const overview = await createPlatformBundle({ upstream, uses, name: label.trim() || name, apiKey: apiKey.trim(), ...(Object.keys(siteUrls).length ? { siteUrls } : {}), ...(llm ? { llm } : {}) })
      return { overview, video: videoChannels(overview, channel => Boolean(channel.bundleId) && !before.has(channel.id)) }
    }
    const overview = await updatePlatformBundle(bundle.id, {
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(label.trim() && label.trim() !== bundle.channels[0]?.name ? { name: label.trim() } : {}),
      ...(JSON.stringify([...uses].sort()) !== JSON.stringify([...savedUses ?? []].sort()) ? { uses } : {}),
      ...(JSON.stringify(siteUrls) !== JSON.stringify(savedSites) ? { siteUrls } : {}),
      ...(llm ? { llm } : {}),
    })
    return { overview, video: videoChannels(overview, channel => channel.bundleId === bundle.id) }
  })
  /** The bundle's video channels as saved, to keep registration in step with the switch. */
  function videoChannels(overview: SystemSettingsOverview, ofBundle: (channel: PlatformChannel) => boolean): string[] {
    return overview.items.flatMap(item => item.channels).filter(channel => channel.upstream === upstream && ofBundle(channel) && isVideo(channel)).map(channel => channel.id)
  }
  const busy = mutation.isPending || syncing
  const canSave = !busy && (Boolean(bundle) || Boolean(apiKey.trim()))
  const submit = () => {
    setError('')
    mutation.mutate(undefined, {
      onSuccess: async ({ video }) => {
        // The key is saved either way; registration then follows the switch.
        if (uses.includes('video')) {
          setSyncing(true)
          const registered = await review.sync(video, realPerson).catch(() => false).finally(() => setSyncing(false))
          if (realPerson && !registered) toast.warning(m.media_review_bundle_not_ready())
        }
        toast.success(m.settings_saved()); onClose()
      },
      onError: failure => {
        if (failure instanceof ApiClientError && failure.code === 'AI_CREDENTIAL_ENDPOINT_REJECTED') setAdvancedOpen(true)
        setError(failure instanceof ApiClientError && failure.code === 'SYSTEM_SETTINGS_CONFLICT' ? m.system_revision_conflict() : getErrorMessage(failure))
      },
    })
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className="max-h-[90dvh] gap-0 overflow-y-auto rounded-md p-0 sm:max-w-[600px]" showCloseButton={!busy}>
      <DialogHeader className="px-5 pt-5 pb-4">
        <DialogTitle className="text-base">{bundle ? m.ai_bundle_manage_title({ name }) : m.ai_bundle_connect_title({ name })}</DialogTitle>
        <DialogDescription className="leading-6">{m.ai_bundle_dialog_hint({ name })}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => { event.preventDefault(); submit() }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-5 border-t border-border px-5 py-4">
          <ConnectionField label={m.ai_credentials_api_key()} hint={bundle ? m.ai_bundle_key_admin_hint({ preview: bundleKeyPreview(bundle.channels.map(channel => channel.keyPreview), m) }) : m.ai_key_hint()}>
            <SecretField value={apiKey} onChange={setApiKey} required={!bundle} {...(bundle?.channels[0] ? { placeholder: bundle.channels[0].keyPreview } : {})} />
          </ConnectionField>
          {!bundle ? <UpstreamKeyLink upstream={upstream} /> : null}
          <BundleUseList upstream={upstream} value={uses} onChange={setUses} />
          <ConnectionField label={m.system_channel_name()} hint={m.ai_connection_name_default({ name })}>
            <Input className="h-8" maxLength={80} placeholder={name} value={label} onChange={event => setLabel(event.target.value)} />
          </ConnectionField>
          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="border-t border-border pt-1">
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" className="h-8 w-full justify-start px-2 text-sm font-medium">
                {m.settings_advanced()}
                {customized && !advancedOpen ? <CustomizedMark /> : null}
                <ChevronDown aria-hidden className={cn('ml-auto size-4 text-muted-foreground transition-transform', customized && !advancedOpen && 'ml-0', advancedOpen && 'rotate-180')} />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="grid gap-6 px-0.5 pt-3">
              {uses.includes('video') ? <BundleRealPersonSwitch checked={realPerson} disabled={review.loading && Boolean(bundle)} onChange={setRealPersonChoice} /> : null}
              <BundleAddressFields upstream={upstream} uses={uses} siteUrls={siteUrls} onSiteUrlsChange={setSiteUrls} llmBaseUrl={llmBaseUrl} onLlmBaseUrlChange={setLlmBaseUrl} />
            </CollapsibleContent>
          </Collapsible>
          {error ? <p role="alert" className="m-0 rounded-md bg-destructive/5 p-3 text-sm leading-6 text-destructive">{error}</p> : null}
        </fieldset>
        <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{m.settings_cancel()}</Button>
          <Button type="submit" disabled={!canSave}>{busy ? <Loader2 className="animate-spin" size={16} /> : null}{m.settings_save()}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
