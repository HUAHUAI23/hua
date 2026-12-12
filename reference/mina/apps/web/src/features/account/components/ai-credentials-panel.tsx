import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronRight, Loader2, MoreHorizontal, Plus } from 'lucide-react'
import { toast } from 'sonner'
import type { AiCapability, AiCredential } from '@mina/contracts/modules/ai-credentials'
import { bundleMemberOf, effectiveUpstream, type AiUpstream, type BundleUse } from '@mina/contracts/schemas/ai-upstreams'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'
import { useI18n } from '../../../app/i18n-provider'
import { aiProviderShortNames } from '../../../components/settings/ai-providers'
import { connectionUpstreamTag, upstreamTitle } from '../../../components/settings/ai-upstreams'
import { bundleKeyPreview, useNames } from '../../../components/settings/bundle-fields'
import { cooldownText } from '../../../components/settings/channel-health'
import { sharePercents, TrafficSplitBar, TrafficSplitDialog, TrafficSplitLegend, type SplitMember } from '../../../components/settings/traffic-split'
import { getErrorMessage } from '../../../lib/http'
import { useAuth } from '../../auth/components/auth-provider'
import { useAiCredentialMutations, useAiCredentialOverview, usePublicAiPlatformSettings } from '../hooks/use-ai-credentials'
import { useBillingOverview } from '../hooks/use-account-queries'
import { getAccountMembership } from '../../growth/api/growth.client'
import { growthKeys } from '../../growth/api/growth-keys'
import { connectionDiagnostic, isConnectionNotice } from '../domain/connection-diagnostics'
import { AccountPageShell } from './account-page-shell'
import { AiConnectionDialog } from './ai-connection-dialog'
import { BundleConnectionDialog } from './bundle-connection-dialog'
import { MediaReviewLine } from '../../media-review/components/MediaReviewLine'
import { useMediaReviewBindings } from '../../media-review/hooks/use-media-review'

/** A connection the router may send traffic to: the same rule the server's pool uses. */
const usable = (credential: AiCredential): boolean => credential.state === 'active' && credential.verificationStatus !== 'invalid'

/** The all-in-one relay a connection was opened by, read from any of its connections. */
/** The channel a media connection goes through; language connections have none. */
const upstreamOfCredential = (credential: AiCredential): AiUpstream | undefined => {
  const config = credential.providerConfig
  return config.provider === 'openai_compatible' ? undefined : effectiveUpstream(config.provider, config.upstream, config.baseUrl)
}

const bundleUpstreamOf = (credential: AiCredential): AiUpstream | undefined => {
  const config = credential.providerConfig
  return credential.bundleId && config.provider !== 'openai_compatible' ? effectiveUpstream(config.provider, config.upstream, config.baseUrl) : undefined
}

/** A saved bundle: the connections one relay key opened, shown and managed as one. */
interface Bundle { id: string; upstream: AiUpstream; members: AiCredential[] }

/** Active connections in list order, a bundle's connections folded into one entry where its first one stood. */
const groupBundles = (items: readonly AiCredential[]): (AiCredential | Bundle)[] => {
  const upstreams = new Map<string, AiUpstream>()
  for (const item of items) { const upstream = bundleUpstreamOf(item); if (item.bundleId && upstream) upstreams.set(item.bundleId, upstream) }
  const bundles = new Map<string, Bundle>()
  const rows: (AiCredential | Bundle)[] = []
  for (const item of items) {
    const upstream = item.bundleId ? upstreams.get(item.bundleId) : undefined
    if (!item.bundleId || !upstream) { rows.push(item); continue }
    const bundle = bundles.get(item.bundleId)
    if (bundle) { bundle.members.push(item); continue }
    const next = { id: item.bundleId, upstream, members: [item] }
    bundles.set(item.bundleId, next); rows.push(next)
  }
  return rows
}
const isBundle = (row: AiCredential | Bundle): row is Bundle => 'members' in row

export function AiCredentialsPanel() {
  const { locale, messages: m } = useI18n(); const { user } = useAuth(); const overview = useAiCredentialOverview(); const mutations = useAiCredentialMutations()
  const [dialog, setDialog] = useState<{ capability?: AiCapability; credential?: AiCredential; bundle?: Bundle }>()
  const [splitting, setSplitting] = useState<AiCapability>()
  const [error, setError] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<{ label: string; members: AiCredential[] }>()
  const [bundleBusy, setBundleBusy] = useState<string>()
  const bundleUseNames = useNames(m)
  const [deleteError, setDeleteError] = useState('')
  // 真人素材备案 lives on video connections; the list says per connection whether it works.
  const reviewBindings = useMediaReviewBindings('account')
  const reviewBindingOf = (credentialId: string) => reviewBindings.data?.find(binding => binding.connection.id === credentialId)
  const capabilities = [{ value: 'image', label: m.ai_credentials_capability_image(), hint: m.ai_image_hint() }, { value: 'video', label: m.ai_credentials_capability_video(), hint: m.ai_video_hint() }, { value: 'llm', label: m.ai_credentials_capability_llm(), hint: m.ai_llm_hint() }] as const
  const labelOf = (capability: AiCapability) => capabilities.find(item => item.value === capability)?.label ?? capability
  const items = overview.data?.items ?? []
  const activeItems = items.filter(item => item.state === 'active')
  const retiredItems = items.filter(item => item.state === 'retired')
  const sourceOf = (capability: AiCapability) => overview.data?.settings.find(setting => setting.capability === capability)?.source ?? 'system'
  const poolOf = (capability: AiCapability) => items.filter(item => item.capability === capability && usable(item))
  // Removing the last usable connection of a capability that uses them would leave it with nothing.
  const lastInPool = (credential: AiCredential) => sourceOf(credential.capability) === 'user' && usable(credential) && poolOf(credential.capability).length === 1
  /** The same, for several connections at once: they hold every usable connection of a capability in use. */
  const emptiesPool = (members: readonly AiCredential[]) => (['image', 'video', 'llm'] as const).some(capability => {
    const pool = poolOf(capability)
    return sourceOf(capability) === 'user' && pool.length > 0 && pool.every(item => members.some(member => member.id === item.id))
  })
  /** Provider and channel (官方 / 蘑菇云 / 中转 · host), the two things that tell connections apart. */
  const sourceLine = (item: AiCredential): string => {
    const config = item.providerConfig
    const tag = config.provider === 'openai_compatible' ? '' : connectionUpstreamTag(config.provider, config.upstream, config.baseUrl, m)
    return [aiProviderShortNames[item.provider], tag].filter(Boolean).join(' · ')
  }
  // A bundle takes one share of a pool: for any model only one of its connections can serve, so they move together.
  const membersOf = (capability: AiCapability): SplitMember[] => groupBundles(poolOf(capability)).map((row, index) => isBundle(row)
    ? { id: `bundle:${row.id}`, name: row.members[0]!.label, tone: index, detail: `${upstreamTitle(row.upstream, m)} · ${row.members[0]!.keyPreview}` }
    : { id: row.id, name: row.label, tone: index, detail: `${sourceLine(row)} · ${row.keyPreview}` })
  const weightsOf = (capability: AiCapability) => Object.fromEntries(groupBundles(poolOf(capability)).map(row => isBundle(row)
    ? [`bundle:${row.id}`, Math.max(...row.members.map(member => member.weight))] : [row.id, row.weight]))
  /** A bundle's share back onto each of its connections. */
  const expandWeights = (capability: AiCapability, weights: Record<string, number>) => Object.fromEntries(poolOf(capability).map(item => [item.id,
    weights[item.bundleId && weights[`bundle:${item.bundleId}`] !== undefined ? `bundle:${item.bundleId}` : item.id] ?? item.weight]))
  const busy = Boolean(bundleBusy) || mutations.select.isPending || mutations.verify.isPending || mutations.retire.isPending || mutations.restore.isPending || mutations.revoke.isPending || mutations.delete.isPending
  const run = async (operation: () => Promise<unknown>) => { setError(''); try { await operation(); toast.success(m.settings_saved()) } catch (failure) { setError(getErrorMessage(failure)) } }
  const choose = (capability: AiCapability, source: 'system' | 'user') => run(() => mutations.select.mutateAsync({
    capability, expectedRevision: overview.data?.settings.find(setting => setting.capability === capability)?.revision ?? 0, selection: { source },
  }))
  const card = (credential: AiCredential) => {
    const inPool = sourceOf(credential.capability) === 'user' && usable(credential)
    // Shares as the split reads them, a bundle counting once.
    const weights = Object.entries(weightsOf(credential.capability))
    const share = inPool ? sharePercents(weights.map(([, weight]) => weight))[weights.findIndex(([id]) => id === credential.id)] ?? 0 : undefined
    const cooling = credential.state === 'active' ? cooldownText(credential.health, m) : undefined
    const locked = lastInPool(credential)
    // A revoked key is void for good: the only way on is a new key, so that is the one action offered.
    const revoked = credential.revoked === true
    // A relay without a model list is reachable; that is worth a quiet note, not a red failure.
    const notice = isConnectionNotice(credential.lastErrorCode)
    const failed = Boolean(credential.lastErrorCode) && !notice && !revoked
    return <article key={credential.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-3 last:border-0">
      <div className="flex min-w-0 items-center gap-3"><div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 max-w-64 truncate text-sm font-semibold">{credential.label}</h3>
          {share !== undefined ? <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary tabular-nums">{share ? m.ai_connection_share({ percent: share }) : m.ai_split_standby()}</span> : null}
        </div>
        <p className="mt-1.5 mb-0 text-xs text-muted-foreground">{sourceLine(credential)} · {labelOf(credential.capability)} · {credential.keyPreview}</p>
        {cooling ? <p className="mt-1 mb-0 text-xs text-warning">{m.ai_connection_cooling({ time: cooling })}</p> : null}
        {credential.capability === 'video' && credential.provider === 'volcengine' && credential.state === 'active' ? <div className="mt-1.5">
          <MediaReviewLine binding={reviewBindingOf(credential.id)} connectionId={credential.id} connectionName={credential.label} disabled={busy} scope="account" upstream={upstreamOfCredential(credential)} />
        </div> : null}
      </div></div>
      <div className="flex flex-wrap items-center gap-2"><span className={cn('mr-2 text-xs', revoked ? 'text-destructive' : notice ? 'text-muted-foreground' : failed ? 'text-destructive' : credential.verificationStatus === 'verified' ? 'text-success' : credential.verificationStatus === 'invalid' ? 'text-destructive' : 'text-muted-foreground')}>{revoked ? m.ai_credentials_status_revoked() : notice ? m.ai_credentials_status_reachable() : failed ? m.ai_test_failed_label() : credential.verificationStatus === 'verified' ? m.ai_credentials_status_verified() : credential.verificationStatus === 'invalid' ? m.ai_credentials_status_invalid() : m.ai_credentials_status_unverified()}</span>
        {revoked ? <Button size="sm" variant="outline" disabled={busy} onClick={() => {
          setError('')
          // A paused one comes back first, so the new key goes straight into use.
          if (credential.state === 'active') setDialog({ credential })
          else void mutations.restore.mutateAsync(credential.id).then(restored => setDialog({ credential: restored })).catch(failure => setError(getErrorMessage(failure)))
        }}>{m.ai_reenter_key()}</Button> : credential.state === 'active' ? <>
          <Button size="sm" variant="outline" disabled={busy} title={credential.capability === 'llm' ? (m.ai_test_llm_hint?.() ?? m.ai_personal_hint()) : m.ai_test_hint()} onClick={() => { setError(''); void mutations.verify.mutateAsync(credential.id).then(result => {
            if (result.credential.verificationStatus === 'verified' && !result.credential.lastErrorCode) toast.success(m.ai_test_passed())
            else if (isConnectionNotice(result.credential.lastErrorCode)) toast(connectionDiagnostic(result.credential.lastErrorCode, m))
          }).catch(failure => setError(getErrorMessage(failure))) }}>{mutations.verify.isPending && mutations.verify.variables === credential.id ? <Loader2 size={14} className="animate-spin" /> : null}{m.ai_test()}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDialog({ credential })}>{m.ai_manage()}</Button>
        </> : <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(() => mutations.restore.mutateAsync(credential.id))}>{mutations.restore.isPending && mutations.restore.variables === credential.id ? <Loader2 size={14} className="animate-spin" /> : null}{m.ai_restore()}</Button>}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" disabled={busy} aria-label={m.ai_connection_actions({ name: credential.label })}><MoreHorizontal size={16} /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {credential.state === 'active' ? <DropdownMenuItem onSelect={() => {
              if (locked && !window.confirm(m.ai_connection_pause_last_confirm({ purpose: labelOf(credential.capability) }))) return
              void run(() => mutations.retire.mutateAsync({ credentialId: credential.id }))
            }}>{m.ai_archive()}</DropdownMenuItem> : null}
            {revoked ? null : <DropdownMenuItem onSelect={() => { if (window.confirm(m.ai_credentials_revoke_confirm())) void run(() => mutations.revoke.mutateAsync({ credentialId: credential.id })) }}>{m.ai_revoke()}</DropdownMenuItem>}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => { setDeleteError(''); setDeleteTarget({ label: credential.label, members: [credential] }) }}>{m.ai_delete()}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {credential.state === 'active' && credential.lastErrorCode && !revoked
        ? <p {...(notice ? {} : { role: 'alert' })} className={cn('m-0 w-full text-xs leading-5', notice ? 'text-muted-foreground' : 'text-destructive')}>{connectionDiagnostic(credential.lastErrorCode, m)}</p> : null}
    </article>
  }
  /** Runs one action over a bundle's connections, keeping the bundle's buttons busy meanwhile. */
  const forBundle = async (bundle: Bundle, action: (credential: AiCredential) => Promise<unknown>) => {
    setError(''); setBundleBusy(bundle.id)
    try { await mutations.eachOf(bundle.members.map(member => member.id), id => action(bundle.members.find(member => member.id === id)!)); return true }
    catch (failure) { setError(getErrorMessage(failure)); return false }
    finally { setBundleBusy(undefined) }
  }
  const testBundle = async (bundle: Bundle) => {
    let ok = 0
    const done = await forBundle(bundle, async credential => {
      const { verificationStatus, lastErrorCode } = (await mutations.verify.mutateAsync(credential.id)).credential
      // A relay without a model list is reachable, as a single connection's test says too.
      if (isConnectionNotice(lastErrorCode) || (verificationStatus === 'verified' && !lastErrorCode)) ok += 1
    })
    if (!done) return
    const summary = m.ai_bundle_tested({ ok, total: bundle.members.length })
    if (ok === bundle.members.length) toast.success(summary); else toast(summary)
  }
  const bundleCard = (bundle: Bundle) => {
    const first = bundle.members[0]!
    const uses = [...new Set(bundle.members.map(member => {
      const config = member.providerConfig
      return bundleMemberOf(bundle.upstream, config.provider === 'openai_compatible' ? 'llm' : config.provider, member.capability)?.use
    }).filter((use): use is BundleUse => Boolean(use)))]
    const failures = bundle.members.filter(member => (member.lastErrorCode && !isConnectionNotice(member.lastErrorCode)) || member.verificationStatus === 'invalid')
    const verified = bundle.members.every(member => member.verificationStatus === 'verified' || isConnectionNotice(member.lastErrorCode))
    const reachable = bundle.members.some(member => isConnectionNotice(member.lastErrorCode))
    const locked = emptiesPool(bundle.members)
    const cooling = bundle.members.map(member => cooldownText(member.health, m)).find(Boolean)
    const working = bundleBusy === bundle.id
    return <article key={`bundle:${bundle.id}`} className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-3 last:border-0">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 max-w-64 truncate text-sm font-semibold">{first.label}</h3>
          {uses.map(use => <span key={use} className="rounded-full bg-muted px-2 py-0.5 text-xs text-foreground-secondary">{bundleUseNames[use]}</span>)}
        </div>
        <p className="mt-1.5 mb-0 text-xs text-muted-foreground">{upstreamTitle(bundle.upstream, m)} · {bundleKeyPreview(bundle.members.map(member => member.keyPreview), m)}</p>
        {cooling ? <p className="mt-1 mb-0 text-xs text-warning">{m.ai_connection_cooling({ time: cooling })}</p> : null}
        {bundle.members.filter(member => member.capability === 'video' && member.provider === 'volcengine').map(member => <div className="mt-1.5" key={member.id}>
          <MediaReviewLine binding={reviewBindingOf(member.id)} connectionId={member.id} connectionName={member.label} disabled={busy} scope="account" upstream={bundle.upstream} />
        </div>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cn('mr-2 text-xs', failures.length ? 'text-destructive' : verified && !reachable ? 'text-success' : 'text-muted-foreground')}>
          {failures.length ? m.ai_test_failed_label() : verified ? reachable ? m.ai_credentials_status_reachable() : m.ai_credentials_status_verified() : m.ai_credentials_status_unverified()}
        </span>
        <Button size="sm" variant="outline" disabled={busy} title={m.ai_test_hint()} onClick={() => void testBundle(bundle)}>{working && mutations.verify.isPending ? <Loader2 size={14} className="animate-spin" /> : null}{m.ai_test()}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDialog({ bundle })}>{m.ai_manage()}</Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" disabled={busy} aria-label={m.ai_connection_actions({ name: first.label })}><MoreHorizontal size={16} /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => {
              if (locked && !window.confirm(m.ai_connection_pause_last_confirm({ purpose: new Intl.ListFormat(locale).format(uses.map(use => bundleUseNames[use])) || first.label }))) return
              void forBundle(bundle, credential => mutations.retire.mutateAsync({ credentialId: credential.id })).then(done => { if (done) toast.success(m.settings_saved()) })
            }}>{m.ai_archive()}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => { if (window.confirm(m.ai_credentials_revoke_confirm())) void forBundle(bundle, credential => mutations.revoke.mutateAsync({ credentialId: credential.id })).then(done => { if (done) toast.success(m.settings_saved()) }) }}>{m.ai_revoke()}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => { setDeleteError(''); setDeleteTarget({ label: first.label, members: bundle.members }) }}>{m.ai_delete()}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {failures.map(member => member.lastErrorCode ? <p key={member.id} role="alert" className="m-0 w-full text-xs leading-5 text-destructive">{labelOf(member.capability)} · {aiProviderShortNames[member.provider]} · {connectionDiagnostic(member.lastErrorCode, m)}</p> : null)}
    </article>
  }
  const deleteLocked = deleteTarget ? emptiesPool(deleteTarget.members) : false
  return <AccountPageShell title={m.ai_credentials_title()}>
    <section className="grid gap-6">
      {/* The navigation names the page; it opens on what it is for — connecting a provider. */}
      <h1 className="sr-only">{m.ai_credentials_title()}</h1>
      {overview.isPending ? <p role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground"><Loader2 size={16} className="animate-spin" />{m.ai_credentials_loading()}</p> : null}
      {overview.isError ? <div role="alert" className="text-sm text-destructive">{getErrorMessage(overview.error)}<Button className="ml-3" variant="outline" onClick={() => void overview.refetch()}>{m.settings_retry()}</Button></div> : null}
      {overview.data ? <>
        {error ? <p role="alert" className="m-0 text-sm text-destructive">{error}</p> : null}
        <section aria-labelledby="saved-connections">
          <div className="flex flex-wrap items-center justify-between gap-3"><h2 id="saved-connections" className="m-0 text-sm font-semibold">{m.ai_service_personal()} <span className="ml-1 font-normal text-muted-foreground">{groupBundles(activeItems).length}</span></h2><Button onClick={() => setDialog({})}><Plus size={16} />{m.ai_connect()}</Button></div>
          <p className="mt-1 mb-3 text-xs leading-5 text-muted-foreground">{m.ai_connections_hint()}</p>
          {activeItems.length ? <div className="border-y border-border">{groupBundles(activeItems).map(row => isBundle(row) ? bundleCard(row) : card(row))}</div> : <p className="m-0 border-y border-border py-4 text-sm text-muted-foreground">{overview.data.platform.systemCredentialsEnabled ? m.ai_no_connections_hint() : m.ai_platform_disabled()}</p>}
        </section>
        {retiredItems.length ? <Collapsible className="-mt-4">
          <CollapsibleTrigger className="group flex h-8 w-full items-center gap-1.5 rounded-md px-1 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
            <ChevronRight aria-hidden="true" className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />{m.ai_archived()} · {retiredItems.length}
          </CollapsibleTrigger>
          <CollapsibleContent>{retiredItems.map(card)}</CollapsibleContent>
        </Collapsible> : null}
        <section aria-labelledby="service-assignments">
          <h2 id="service-assignments" className="m-0 text-sm font-semibold">{m.ai_assignments_title()}</h2>
          <p className="mt-1 mb-3 max-w-2xl text-xs leading-5 text-muted-foreground">{m.ai_assignments_hint()}</p>
          {!overview.data.platform.systemCredentialsEnabled ? <p className="mt-0 mb-3 max-w-2xl text-xs leading-5 text-warning">
            {user?.role === 'admin' ? m.ai_platform_off_admin_hint() : m.ai_platform_off_hint()}
            {user?.role === 'admin' ? <Link className="ml-2 text-foreground underline underline-offset-2 hover:text-foreground-secondary" to="/admin/ai-policy">{m.ai_platform_enable_link()}</Link> : null}
          </p> : null}
          <div className="border-y border-border">
            {capabilities.map(({ value, label, hint }) => {
              const source = sourceOf(value)
              const pool = poolOf(value)
              const platformOn = overview.data.platform.systemCredentialsEnabled
              const members = membersOf(value)
              return <div key={value} className="grid gap-3 border-b border-border-subtle py-3 last:border-0">
                <div className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-5">
                  <div><h3 className="m-0 text-sm font-medium">{label}</h3><p className="mt-1 mb-0 text-xs text-muted-foreground">{hint}</p></div>
                  <div className="flex flex-wrap items-center gap-3 sm:justify-end">
                    <CapabilityBillingNote source={source} platformOn={platformOn} />
                    <ToggleGroup type="single" size="sm" aria-label={label} value={source} disabled={busy} className="gap-0.5 rounded-md bg-muted p-0.5"
                      onValueChange={next => { if (next && next !== source) void choose(value, next as 'system' | 'user') }}>
                      <ToggleGroupItem value="system" disabled={!platformOn} className="h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">{m.ai_service_platform()}</ToggleGroupItem>
                      {pool.length ? <ToggleGroupItem value="user" className="h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">{m.ai_pool_mine()}</ToggleGroupItem>
                        : <HoverTooltip label={m.ai_pool_mine_unavailable()}><ToggleGroupItem value="user" disabled className="h-7 px-3 text-xs font-normal text-muted-foreground">{m.ai_pool_mine()}</ToggleGroupItem></HoverTooltip>}
                    </ToggleGroup>
                  </div>
                </div>
                {source === 'user' && pool.length ? <div className="grid items-center gap-x-5 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                  {members.length > 1 ? <div className="grid min-w-0 gap-1.5">
                    <TrafficSplitBar members={members} weights={weightsOf(value)} className="max-w-md" />
                    <TrafficSplitLegend members={members} weights={weightsOf(value)} />
                  </div> : <p className="m-0 truncate text-xs text-muted-foreground">{m.ai_pool_single({ name: pool[0]!.label })}</p>}
                  {members.length > 1 ? <div className="flex items-center gap-2 sm:justify-end">
                    <span className="text-xs text-muted-foreground">{m.ai_pool_summary({ count: members.length })}</span>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSplitting(value)}>{m.ai_pool_adjust()}</Button>
                  </div> : null}
                </div> : null}
              </div>
            })}
          </div>
        </section>
      </> : null}
    </section>
    {dialog?.bundle ? <BundleConnectionDialog upstream={dialog.bundle.upstream} members={dialog.bundle.members} onClose={() => setDialog(undefined)} />
      : dialog ? <AiConnectionDialog {...(dialog.capability ? { initialCapability: dialog.capability } : {})} {...(dialog.credential ? { credential: dialog.credential } : {})} onClose={() => setDialog(undefined)} /> : null}
    {splitting ? <TrafficSplitDialog
      title={m.ai_pool_dialog_title({ use: labelOf(splitting) })}
      description={m.ai_pool_dialog_hint()}
      members={membersOf(splitting)}
      initial={weightsOf(splitting)}
      onClose={() => setSplitting(undefined)}
      onSave={async weights => {
        await mutations.select.mutateAsync({ capability: splitting, expectedRevision: overview.data?.settings.find(setting => setting.capability === splitting)?.revision ?? 0, selection: { source: 'user', weights: expandWeights(splitting, weights) } })
        toast.success(m.settings_saved())
      }}
    /> : null}
    <AlertDialog open={!!deleteTarget} onOpenChange={open => { if (!open && !mutations.delete.isPending) setDeleteTarget(undefined) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.ai_delete_title({ name: deleteTarget?.label ?? '' })}</AlertDialogTitle>
          <AlertDialogDescription>{deleteLocked ? m.ai_connection_last_in_pool() : deleteTarget && deleteTarget.members.length > 1 ? m.ai_bundle_delete_hint() : m.ai_delete_hint()}</AlertDialogDescription>
        </AlertDialogHeader>
        {deleteError ? <p role="alert" className="m-0 text-sm text-destructive">{deleteError}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={mutations.delete.isPending || Boolean(bundleBusy)}>{m.settings_cancel()}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={busy || deleteLocked} onClick={event => {
            event.preventDefault()
            if (!deleteTarget) return
            setDeleteError('')
            const target = deleteTarget
            setBundleBusy(target.members[0]!.bundleId ?? target.members[0]!.id)
            void mutations.eachOf(target.members.map(member => member.id), id => mutations.delete.mutateAsync(id)).then(() => {
              setDeleteTarget(undefined); toast.success(m.ai_deleted())
            }).catch(failure => setDeleteError(getErrorMessage(failure))).finally(() => setBundleBusy(undefined))
          }}>{mutations.delete.isPending || bundleBusy ? <Loader2 size={16} className="animate-spin" /> : null}{m.ai_delete_confirm()}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </AccountPageShell>
}

/**
 * How a capability's work is paid for, with the one figure that matters for that choice:
 * the credit balance on the platform's AI, the membership tier on the account's own keys.
 */
function CapabilityBillingNote({ source, platformOn }: { source: 'system' | 'user'; platformOn: boolean }) {
  const { locale, messages: m } = useI18n()
  const growthOn = usePublicAiPlatformSettings().data?.growthEnabled === true
  const balance = useBillingOverview().data?.creditBalance
  const membership = useQuery({ queryKey: growthKeys.membership(), queryFn: getAccountMembership, enabled: source === 'user' && growthOn, staleTime: 60_000 }).data
  if (source === 'system') {
    if (!platformOn) return <span className="text-xs leading-5 text-destructive">{m.ai_platform_disabled()}</span>
    return <span className="text-xs leading-5 text-muted-foreground tabular-nums">
      {balance === undefined ? m.ai_credentials_billing_platform()
        : m.ai_credentials_billing_platform_balance({ balance: new Intl.NumberFormat(locale, { maximumFractionDigits: 1, notation: 'compact' }).format(balance) })}
    </span>
  }
  if (growthOn && membership && !membership.tier) {
    return <Link to="/account/membership" className="text-xs leading-5 text-warning underline underline-offset-2 hover:text-foreground">{m.ai_credentials_billing_membership_needed()}</Link>
  }
  return <span className="text-xs leading-5 text-muted-foreground">
    {growthOn && membership?.tier ? m.ai_credentials_billing_membership({ tier: membership.tier.name }) : m.ai_credentials_billing_byok()}
  </span>
}
