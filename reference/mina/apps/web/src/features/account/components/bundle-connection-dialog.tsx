/**
 * Connecting an all-in-one relay (蘑菇云) with a personal key: type the key, keep or narrow the
 * uses — and save. The language model, addresses, model names and which models each use opens are
 * already set; the addresses and real-person registration (on) wait under Advanced. Another key of
 * the relay is another connection from the same entry. Managing an existing bundle is the same form,
 * with the saved key kept unless a new one is typed.
 */
import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { ChevronDown, ChevronLeft, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import type { AiCredential, AiCredentialBundleLlm } from '@mina/contracts/modules/ai-credentials'
import { AI_UPSTREAM_DEFINITIONS, bundleMemberOf, type AiUpstream, type BundleUse, type SiteUrls } from '@mina/contracts/schemas/ai-upstreams'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../app/i18n-provider'
import { upstreamTitle } from '../../../components/settings/ai-upstreams'
import { BundleAddressFields, BundleModelsStatus, BundleUseList, bundleUsesOf, useBundleModels } from '../../../components/settings/bundle-fields'
import { ConnectionField, SecretField } from '../../../components/settings/connection-fields'
import { CustomizedMark } from '../../../components/settings/endpoint-fields'
import { languageModelChoices } from '../../language-models/domain/language-model-choices'
import { useLanguageModels } from '../../language-models/hooks/use-language-models'
import { ModelChoicePicker } from '../../../components/settings/model-choice-picker'
import { UpstreamKeyLink } from '../../../components/settings/upstream-fields'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { BundleRealPersonSwitch } from '../../media-review/components/BundleRealPersonSwitch'
import { useBundleReviewSync } from '../../media-review/hooks/use-media-review'
import { discoverUpstreamModels } from '../api/ai-credentials.client'
import { useAiCredentialMutations } from '../hooks/use-ai-credentials'

interface Saved {
  bundleId: string
  label: string
  uses: BundleUse[]
  siteUrls: SiteUrls
  llm?: AiCredentialBundleLlm & { baseUrl: string }
}

/** What a saved bundle holds, read back from its active connections. */
const savedOf = (upstream: AiUpstream, members: readonly AiCredential[]): Saved | undefined => {
  const active = members.filter(member => member.state === 'active')
  const first = active[0] ?? members[0]
  if (!first?.bundleId) return undefined
  const uses = new Set<BundleUse>()
  let siteUrls: SiteUrls = {}
  let llm: Saved['llm']
  for (const member of active) {
    const config = member.providerConfig
    const role = bundleMemberOf(upstream, config.provider === 'openai_compatible' ? 'llm' : config.provider, member.capability)
    if (role) uses.add(role.use)
    if (config.provider === 'openai_compatible') llm = { baseUrl: config.baseUrl, mainModel: config.mainModel, chatModel: config.chatModel,
      allowedModels: config.allowedModels ?? [], ...(config.fastModel ? { fastModel: config.fastModel } : {}), ...(config.judgeModel ? { judgeModel: config.judgeModel } : {}) }
    else siteUrls = { ...siteUrls, ...config.siteUrls }
  }
  return { bundleId: first.bundleId, label: first.label, uses: [...uses], siteUrls, ...(llm ? { llm } : {}) }
}

export function BundleConnectionDialog({ upstream, members, onBack, onClose }: {
  upstream: AiUpstream
  /** The bundle being managed; absent when connecting. */
  members?: readonly AiCredential[]
  /** Back to choosing what to connect, when this was opened from there. */
  onBack?: () => void
  onClose(): void
}) {
  const m = useMessages(); const mutations = useAiCredentialMutations()
  const name = upstreamTitle(upstream, m)
  const saved = members ? savedOf(upstream, members) : undefined
  const llmDefault = AI_UPSTREAM_DEFINITIONS[upstream].llmBaseUrl ?? ''
  const catalogue = useLanguageModels().data?.items
  const review = useBundleReviewSync('account')
  const videoIdsOf = (credentials: readonly AiCredential[]) => credentials.filter(credential => credential.capability === 'video' && credential.state === 'active').map(credential => credential.id)
  const [apiKey, setApiKey] = useState('')
  const [uses, setUses] = useState<BundleUse[]>(saved?.uses ?? bundleUsesOf(upstream))
  const [siteUrls, setSiteUrls] = useState<SiteUrls>(saved?.siteUrls ?? {})
  // The relay's own language address is shown as the default; only a changed one is kept.
  const [llmBaseUrl, setLlmBaseUrl] = useState(saved?.llm && saved.llm.baseUrl.replace(/\/+$/, '') !== llmDefault ? saved.llm.baseUrl : '')
  const [allowedModels, setAllowedModels] = useState<string[]>(saved?.llm?.allowedModels ?? [])
  const [label, setLabel] = useState(saved?.label ?? '')
  const [activate, setActivate] = useState(true)
  const [realPersonChoice, setRealPersonChoice] = useState<boolean>()
  const realPerson = realPersonChoice ?? review.isOn(members ? videoIdsOf(members) : [])
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [error, setError] = useState('')
  const [keyError, setKeyError] = useState('')
  const [syncing, setSyncing] = useState(false)
  const busy = mutations.createBundle.isPending || mutations.updateBundle.isPending || syncing
  const llmOn = uses.includes('llm')
  const models = useBundleModels(input => discoverUpstreamModels({ upstream, ...input }), {
    enabled: llmOn, apiKey, bundleId: saved?.bundleId, baseUrl: llmBaseUrl,
  })
  const modelChoices = languageModelChoices({ models: catalogue, upstream, use: 'script', m })
  const customized = Object.keys(siteUrls).length > 0 || Boolean(llmBaseUrl) || Boolean(allowedModels.length) || !realPerson
  const canSave = !busy && (saved ? true : Boolean(apiKey.trim()))

  const submit = async () => {
    setError(''); setKeyError('')
    const llm: AiCredentialBundleLlm | undefined = llmOn ? {
      ...(saved?.llm ?? {}), allowedModels,
      ...(llmBaseUrl.trim() ? { baseUrl: llmBaseUrl.trim() } : {}),
    } : undefined
    try {
      let result: AiCredential[]
      if (!saved) {
        result = await mutations.createBundle.mutateAsync({
          upstream, uses, label: label.trim() || name, activate, apiKey: apiKey.trim(),
          ...(Object.keys(siteUrls).length ? { siteUrls } : {}), ...(llm && Object.keys(llm).length ? { llm } : {}),
        })
      } else {
        const llmChanged = llm && JSON.stringify(llm) !== JSON.stringify(saved.llm)
        result = await mutations.updateBundle.mutateAsync({ bundleId: saved.bundleId, input: {
          ...(label.trim() && label.trim() !== saved.label ? { label: label.trim() } : {}),
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          ...(JSON.stringify([...uses].sort()) !== JSON.stringify([...saved.uses].sort()) ? { uses } : {}),
          ...(JSON.stringify(siteUrls) !== JSON.stringify(saved.siteUrls) ? { siteUrls } : {}),
          ...(llmChanged ? { llm } : {}),
        } })
      }
      // The key is saved either way; registration then follows the switch.
      if (uses.includes('video')) {
        setSyncing(true)
        const registered = await review.sync(videoIdsOf(result), realPerson).catch(() => false).finally(() => setSyncing(false))
        if (realPerson && !registered) toast.warning(m.media_review_bundle_not_ready())
      }
      toast.success(saved ? m.settings_saved() : m.ai_connected())
      onClose()
    } catch (failure) {
      if (failure instanceof ApiClientError && failure.code === 'AI_CREDENTIAL_KEY_REQUIRED') setKeyError(getErrorMessage(failure))
      else if (failure instanceof ApiClientError && failure.code === 'AI_CREDENTIAL_ENDPOINT_REJECTED') { setAdvancedOpen(true); setError(getErrorMessage(failure)) }
      else setError(getErrorMessage(failure))
    }
  }

  return <Dialog open onOpenChange={value => { if (!value && !busy) onClose() }}>
    <DialogContent className="max-h-[90dvh] gap-0 overflow-y-auto rounded-md p-0 sm:max-w-[600px]" showCloseButton={!busy}>
      <DialogHeader className="px-5 pt-5 pb-4">
        <DialogTitle className="text-base">{saved ? m.ai_bundle_manage_title({ name }) : m.ai_bundle_connect_title({ name })}</DialogTitle>
        <DialogDescription className="leading-6">{m.ai_bundle_dialog_hint({ name })}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => { event.preventDefault(); void submit() }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-5 border-t border-border px-5 py-4">
          <ConnectionField label={m.ai_credentials_api_key()} hint={saved ? m.ai_bundle_key_edit_hint() : m.ai_key_hint()}>
            <SecretField value={apiKey} onChange={value => { setApiKey(value); setKeyError('') }} required={!saved}
              {...(saved && members?.[0] ? { placeholder: members[0].keyPreview } : {})} />
          </ConnectionField>
          {keyError ? <p role="alert" className="-mt-3 mb-0 text-xs leading-5 text-destructive">{keyError}</p> : null}
          {!saved ? <UpstreamKeyLink upstream={upstream} /> : null}
          <BundleUseList upstream={upstream} value={uses} onChange={setUses} />
          {llmOn ? <p className="m-0 text-xs leading-5 text-muted-foreground">{m.model_defaults_connection_hint()} <Link className="text-primary hover:underline" to="/account/agent">{m.model_defaults_configure()}</Link></p> : null}
          <ConnectionField label={m.ai_connection_name()} hint={m.ai_connection_name_default({ name })}>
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
              {uses.includes('video') ? <BundleRealPersonSwitch checked={realPerson} disabled={review.loading && Boolean(saved)} onChange={setRealPersonChoice} /> : null}
              <BundleAddressFields upstream={upstream} uses={uses} siteUrls={siteUrls} onSiteUrlsChange={setSiteUrls} llmBaseUrl={llmBaseUrl} onLlmBaseUrlChange={setLlmBaseUrl} />
              {llmOn ? <ConnectionField label={m.ai_credentials_allowed_models()} hint={m.ai_models_hint()}>
                <ModelChoicePicker multiple label={m.ai_credentials_allowed_models()} emptyLabel={m.ai_models_all()} options={modelChoices} value={allowedModels} onChange={setAllowedModels} />
                <BundleModelsStatus status={models} />
              </ConnectionField> : null}
            </CollapsibleContent>
          </Collapsible>
          {!saved ? <label className="flex items-start gap-2.5 rounded-md bg-muted p-3 text-sm"><Checkbox className="mt-0.5" checked={activate} onCheckedChange={value => setActivate(value === true)} />
            <span>{m.ai_bundle_activate()}<span className="mt-1 block text-xs leading-5 text-muted-foreground">{m.ai_personal_hint()}</span></span></label> : null}
          {error ? <p role="alert" className="m-0 rounded-md bg-destructive/5 p-3 text-sm leading-6 text-destructive">{error}</p> : null}
        </fieldset>
        <div className="flex items-center justify-between gap-3 border-t border-border bg-background px-5 py-3">
          {onBack
            ? <Button type="button" variant="outline" disabled={busy} onClick={onBack}><ChevronLeft size={15} />{m.settings_back()}</Button>
            : <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{m.settings_cancel()}</Button>}
          <Button className="h-8 px-5" type="submit" disabled={!canSave}>{busy ? <Loader2 className="animate-spin" size={16} /> : null}{m.ai_connect_save()}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
