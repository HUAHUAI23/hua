import { MoguReferralSettings } from './ai-services/mogu-referral-settings'
import { AccountGenerationDefaults } from './ai-services/account-generation-defaults'
import { SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { SystemProvider } from '@mina/contracts/modules/admin'
import { bundleUpstreams, type AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { upstreamTitle } from '../../../components/settings/ai-upstreams'
import { AdminPageShell } from './AdminPageShell'
import { BundlePanel, platformBundles } from './ai-services/bundle-panel'
import { ChannelList } from './ai-services/channel-list'
import { ModelRoutes } from './ai-services/model-routes'
import { ServiceSettingsForm } from './ai-services/service-settings-form'
import { LanguageModelCatalog } from '../../language-models/components/LanguageModelCatalog'
import { useAiServices } from './ai-services/use-ai-services'

/**
 * The platform's AI services, one provider at a time: its channels (who serves and how each is
 * doing), how each model's traffic is split between them, and how the provider is offered. An
 * all-in-one relay (蘑菇云) comes first, as a tab of its own: one key there serves every provider.
 */
export function AdminAiServicesPanel() {
  const m = useMessages()
  const query = useAiServices()
  const [tab, setTab] = useState<SystemProvider | `bundle:${AiUpstream}` | 'generation-defaults'>(() => bundleUpstreams()[0] ? `bundle:${bundleUpstreams()[0]!}` : 'google')
  const bundle = tab.startsWith('bundle:') ? tab.slice('bundle:'.length) as AiUpstream : undefined
  const generationDefaults = tab === 'generation-defaults'
  const provider = bundle || generationDefaults ? undefined : tab as SystemProvider
  const item = query.data?.items.find(entry => entry.provider === provider)
  const tabClass = (selected: boolean) => cn('relative flex h-8 shrink-0 items-center gap-2 rounded-md px-3 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none', selected ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-accent')
  const liveDot = (live: number) => <>
    {live > 1 ? <span className="text-xs tabular-nums text-muted-foreground">{live}</span> : null}
    <span className={cn('size-1.5 rounded-full', live ? 'bg-success' : 'bg-border')} /><span className="sr-only">{live ? m.system_configured() : m.system_missing()}</span>
  </>
  const names: Record<SystemProvider, string> = { google: 'Google', volcengine: 'Volcengine · 火山方舟', openai: 'OpenAI', llm: m.ai_credentials_capability_llm() }
  const hints: Record<SystemProvider, string> = { google: m.system_google_hint(), volcengine: m.system_volcengine_hint(), openai: m.system_openai_hint(), llm: m.system_llm_hint() }
  return <AdminPageShell title={m.admin_system_title()} description={m.admin_system_description()}>
    {query.isPending ? <div role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground"><Loader2 className="animate-spin" size={18} />{m.ai_credentials_loading()}</div> : null}
    {query.isError ? <div role="alert" className="rounded-md border border-destructive/20 p-5 text-sm text-destructive">{getErrorMessage(query.error)}<Button className="ml-3" variant="outline" onClick={() => void query.refetch()}>{m.settings_retry()}</Button></div> : null}
    {query.data ? <>
      <div role="tablist" aria-label={m.admin_system_title()} className="flex gap-1 overflow-x-auto border-b border-border pb-2">
        {bundleUpstreams().map(upstream => {
          const live = platformBundles(query.data, upstream).filter(entry => entry.channels.some(channel => channel.enabled)).length
          return <button key={upstream} type="button" role="tab" aria-selected={bundle === upstream} aria-controls="provider-settings" id={`provider-bundle-${upstream}`} onClick={() => setTab(`bundle:${upstream}`)} className={tabClass(bundle === upstream)}>
            {upstreamTitle(upstream, m)}{liveDot(live)}
          </button>
        })}
        {bundleUpstreams().length ? <span aria-hidden className="mx-1 my-1.5 w-px shrink-0 bg-border" /> : null}
        {query.data.items.map(entry => <button key={entry.provider} type="button" role="tab" aria-selected={provider === entry.provider} aria-controls="provider-settings" id={`provider-${entry.provider}`} onClick={() => setTab(entry.provider)} className={tabClass(provider === entry.provider)}>
          {names[entry.provider]}{liveDot(entry.channels.filter(channel => channel.enabled).length)}
        </button>)}
        <Button type="button" variant="ghost" role="tab" aria-selected={generationDefaults} aria-controls="provider-settings" id="provider-generation-defaults" onClick={() => setTab('generation-defaults')} className={tabClass(generationDefaults)}>
          <SlidersHorizontal aria-hidden className="size-4" />{m.admin_generation_defaults_tab()}
        </Button>
      </div>
      {generationDefaults ? <div role="tabpanel" id="provider-settings" aria-labelledby="provider-generation-defaults" className="grid max-w-5xl gap-10"><AccountGenerationDefaults /></div> : null}
      {!generationDefaults ? <p className="-mt-2 mb-0 text-xs leading-5 text-muted-foreground">{bundle ? m.ai_bundle_tab_hint() : hints[provider!]}</p> : null}
      {bundle ? <div role="tabpanel" id="provider-settings" aria-labelledby={`provider-bundle-${bundle}`} className="grid max-w-5xl gap-10">
        <BundlePanel upstream={bundle} overview={query.data} />
        {bundle === 'mogu' ? <MoguReferralSettings /> : null}
      </div> : null}
      {item ? <div role="tabpanel" id="provider-settings" aria-labelledby={`provider-${item.provider}`} className="grid max-w-5xl gap-10">
        <ChannelList provider={item.provider} providerName={names[item.provider]} channels={item.channels} traffic={query.data.traffic} />
        <ModelRoutes provider={item.provider} channels={item.channels} routes={item.routes} />
        {item.provider === 'llm' ? <LanguageModelCatalog /> : null}
        <ServiceSettingsForm key={`${item.provider}:${item.revision}`} item={item} />
        {!query.data.encryptionAvailable ? <p role="status" className="m-0 text-sm leading-6 text-warning">{m.system_encryption_unavailable()}</p> : null}
      </div> : null}
    </> : null}
  </AdminPageShell>
}
