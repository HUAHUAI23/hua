import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { MarketDraft, MarketExample, MarketKind, MarketSellerListingDetail, MarketSourcePackage, MarketTrialScope, MarketVersionStatus, MarketVisibility } from '@mina/contracts/modules/market'
import { MARKET_LIMITS } from '@mina/contracts/modules/market'
import { formatDate } from '@mina/i18n'
import { Link, useNavigate } from '@tanstack/react-router'
import { Archive, ArchiveRestore, ArrowUpRight, Check, ChevronRight, Loader2, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { AlertDialog, AlertDialogAction, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { Textarea } from '@mina/ui/components/textarea'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../../app/i18n-provider'
import { PresetNumberField } from '../../../../components/form/PresetNumberField'
import { MediaImage } from '../../../../components/media/MediaImage'
import { getErrorMessage } from '../../../../lib/http'
import {
  archiveSellerListing,
  delistSellerListing,
  discardSellerDraft,
  getSellerListing,
  listMarketSources,
  relistSellerListing,
  saveSellerDraft,
  submitSellerListing,
  updateSellerPrice,
  updateSellerVisibility,
  unarchiveSellerListing,
  withdrawSellerVersion,
} from '../../api/market.client'
import { marketKeys } from '../../api/market-keys'
import { chainDescription, chainLabel, kindLabel, localeLabel, priceLabel, priceSplit, TRIAL_CHAINS, versionStatusLabel } from '../../domain/market-format'
import { useMarketAccess, useMarketTags } from '../../hooks/use-market'
import { MarketEmptyState } from '../market-empty-state'
import { MarketMarkdown } from '../market-markdown'
import { MarketTagOption } from '../market-tag-chip'
import { ListingStatusLabel, StatusDot, type StatusTone } from '../market-status'
import { CoverEditor } from './cover-editor'

type Step = 'source' | 'info' | 'cover' | 'trial' | 'price' | 'review'
const STEPS: Step[] = ['source', 'info', 'cover', 'trial', 'price', 'review']
const segmentClassName = 'h-7 flex-1 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'

/**
 * Listing a package in five steps. Every step has a default that works untouched, and the form saves
 * itself as it changes, so the seller can leave at any point and come back.
 */
export function ListingEditorPage({ listingId }: { listingId: string }) {
  const { messages: m } = useI18n()
  const listing = useQuery({ queryKey: marketKeys.sellerListing(listingId), queryFn: () => getSellerListing(listingId) })
  if (listing.isPending) return <Frame><Skeleton className="h-96" /></Frame>
  if (listing.isError) return <Frame><p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(listing.error)}</p></Frame>
  if (listing.data.archivedAt || listing.data.status === 'removed') return <InactiveListing listing={listing.data} />
  return <Editor key={listing.data.id} listing={listing.data} title={m.market_editor_title()} />
}

function InactiveListing({ listing }: { listing: MarketSellerListingDetail }) {
  const { messages: m } = useI18n()
  const queryClient = useQueryClient()
  const archived = Boolean(listing.archivedAt)
  const action = useMutation({
    mutationFn: () => archived ? unarchiveSellerListing(listing.id) : archiveSellerListing(listing.id),
    onSuccess: async () => { toast.success(archived ? m.market_seller_restored() : m.market_seller_archived()); await queryClient.invalidateQueries({ queryKey: marketKeys.seller() }) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  return <Frame><MarketEmptyState compact mark="listing" title={archived ? m.market_seller_archived() : m.market_status_removed()} description={archived ? m.market_seller_archived_hint() : m.market_seller_removed_hint()}
    actions={<>
      <Button disabled={action.isPending} onClick={() => action.mutate()}>{action.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : archived ? <ArchiveRestore aria-hidden="true" /> : <Archive aria-hidden="true" />}{archived ? m.market_seller_restore() : m.market_seller_archive()}</Button>
      <Button asChild variant="ghost"><Link to="/account/market/listings">{m.market_seller_title()}</Link></Button>
    </>} /></Frame>
}

function Frame({ children }: { children: React.ReactNode }) {
  return <div className="h-full overflow-y-auto bg-surface-container-lowest px-6 py-5 max-md:px-4"><div className="mx-auto grid w-full max-w-6xl gap-4">{children}</div></div>
}

function Editor({ listing, title }: { listing: MarketSellerListingDetail; title: string }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const access = useMarketAccess()
  const sources = useQuery({ queryKey: marketKeys.sources(listing.kind), queryFn: () => listMarketSources(listing.kind) })
  const tags = useMarketTags(listing.kind)
  const [step, setStep] = useState<Step>('source')
  // A step counts as done once the seller has been there; an untouched default is not their choice yet.
  const [visited, setVisited] = useState<ReadonlySet<Step>>(() => new Set<Step>(listing.versionNo > 0 ? STEPS : ['source']))
  const go = (next: Step) => { setVisited(current => new Set(current).add(next)); setStep(next) }
  const [draft, setDraft] = useState<MarketDraft>(() => ({ visibility: 'hidden', ...listing.draft }))
  const draftRef = useRef(draft)
  const pasteAreaRef = useRef<HTMLDivElement | null>(null)
  const [declared, setDeclared] = useState(false)
  const [declarationPromptOpen, setDeclarationPromptOpen] = useState(false)
  const [declarationHighlighted, setDeclarationHighlighted] = useState(false)
  const declarationRef = useRef<HTMLButtonElement>(null)
  const dirty = useRef(false)
  const autoSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const mutationScope = { id: `market-listing:${listing.id}` }
  const stopAutosave = () => { dirty.current = false; clearTimeout(autoSaveTimer.current) }
  const source = sources.data?.find(item => item.id === draft.sourcePackageId)

  useEffect(() => {
    if (!declarationHighlighted) return
    const timer = setTimeout(() => setDeclarationHighlighted(false), 3500)
    return () => clearTimeout(timer)
  }, [declarationHighlighted])

  // The first source and the lowest price are chosen for the seller; everything else has its own default.
  useEffect(() => {
    if (!draft.sourcePackageId && sources.data?.[0]) update({ sourcePackageId: sources.data[0].id, title: draft.title || sources.data[0].name, summary: draft.summary || sources.data[0].description.slice(0, MARKET_LIMITS.summary) })
  }, [sources.data])
  useEffect(() => {
    if (draft.price === undefined && access.data) update({ price: access.data.priceSteps[0] ?? access.data.priceMin })
  }, [access.data])

  const save = useMutation({
    scope: mutationScope,
    mutationFn: (next: MarketDraft) => saveSellerDraft(listing.id, next),
    onSuccess: (_result, saved) => { if (saved === draftRef.current) dirty.current = false },
  })
  useEffect(() => {
    if (!dirty.current) return
    autoSaveTimer.current = setTimeout(() => { if (dirty.current) save.mutate(draft) }, 800)
    return () => clearTimeout(autoSaveTimer.current)
  }, [draft])
  function update(patch: Partial<MarketDraft>) {
    const next = { ...draftRef.current, ...patch }
    dirty.current = true
    draftRef.current = next
    setDraft(next)
    return next
  }

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: marketKeys.sellerListing(listing.id) }),
      queryClient.invalidateQueries({ queryKey: marketKeys.sellerListings() }),
      queryClient.invalidateQueries({ queryKey: marketKeys.listings() }),
    ])
  }
  const submit = useMutation({
    scope: mutationScope,
    onMutate: stopAutosave,
    mutationFn: async () => { await saveSellerDraft(listing.id, draftRef.current); return submitSellerListing(listing.id) },
    onSuccess: async () => { dirty.current = false; toast.success(m.market_editor_submitted()); await refresh(); void navigate({ to: '/account/market/listings' }) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const action = useMutation({
    scope: mutationScope,
    onMutate: kind => { if (kind === 'withdraw' || kind === 'discard') stopAutosave() },
    mutationFn: async (kind: 'withdraw' | 'delist' | 'relist' | 'discard' | 'price' | 'visibility'): Promise<boolean> => {
      if (kind === 'withdraw') await withdrawSellerVersion(listing.id)
      else if (kind === 'delist') await delistSellerListing(listing.id)
      else if (kind === 'relist') await relistSellerListing(listing.id)
      else if (kind === 'price') await updateSellerPrice(listing.id, draft.price ?? 0)
      else if (kind === 'visibility') await updateSellerVisibility(listing.id, draft.visibility ?? 'hidden')
      else {
        if (listing.status === 'draft' && !listing.pendingVersion) await saveSellerDraft(listing.id, draftRef.current)
        return (await discardSellerDraft(listing.id)).deleted
      }
      return false
    },
    onSuccess: async (deleted, kind) => {
      if (deleted) {
        toast.success(m.market_seller_deleted())
        queryClient.removeQueries({ queryKey: marketKeys.sellerListing(listing.id) })
        await queryClient.invalidateQueries({ queryKey: marketKeys.sellerListings() })
        void navigate({ to: '/account/market/listings' })
        return
      }
      if (kind === 'discard' || kind === 'withdraw') {
        const next = await getSellerListing(listing.id)
        if (next.archivedAt) {
          queryClient.setQueryData(marketKeys.sellerListing(listing.id), next)
          toast.success(m.market_seller_archived())
          await queryClient.invalidateQueries({ queryKey: marketKeys.seller() })
          return
        }
        draftRef.current = next.draft
        setDraft(next.draft)
      }
      toast.success(m.market_editor_action_done())
      await refresh()
    },
    onError: error => toast.error(getErrorMessage(error)),
  })

  const live = listing.status === 'published' || listing.status === 'delisted' || listing.status === 'suspended'
  const stepValid: Record<Step, boolean> = {
    source: Boolean(draft.sourcePackageId),
    info: Boolean(draft.title?.trim() && draft.summary?.trim()),
    cover: Boolean(draft.cover),
    trial: true,
    price: draft.price !== undefined && Boolean(draft.visibility),
    review: false,
  }
  const stepDone = (value: Step) => value !== step && visited.has(value) && stepValid[value]
  const stepLabel = (value: Step) => ({ source: m.market_editor_step_source(), info: m.market_editor_step_info(), cover: m.market_editor_step_cover(), trial: m.market_editor_step_trial(), price: m.market_editor_step_price(), review: m.market_editor_step_review() })[value]
  const index = STEPS.indexOf(step)
  const stepDescription = (value: Step) => ({
    source: m.market_editor_step_source_description(), info: m.market_editor_step_info_description(), cover: m.market_editor_step_cover_description(),
    trial: m.market_editor_step_trial_description(), price: m.market_editor_step_price_description(), review: m.market_editor_step_review_description(),
  })[value]

  return <div ref={pasteAreaRef} className="h-full min-h-0 overflow-y-auto bg-surface-container-lowest px-6 py-5 [scrollbar-gutter:stable] max-md:px-4 max-md:py-4">
    <div className="mx-auto grid w-full max-w-6xl gap-5 pb-10">
      <h1 className="sr-only">{title}</h1>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <Link to="/account/market/listings" className="rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">{m.market_seller_title()}</Link>
        <ChevronRight aria-hidden="true" className="size-3.5 text-foreground-quaternary" />
        <span className={cn('min-w-0 truncate text-sm font-medium', draft.title ? 'text-foreground' : 'text-muted-foreground')}>{draft.title || m.market_untitled()}</span>
        <span className="text-xs text-muted-foreground">{kindLabel(listing.kind, m)}</span>
        <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground" aria-live="polite">
          {save.isPending ? <><Loader2 aria-hidden="true" className="size-3.5 animate-spin" />{m.market_editor_saving()}</>
            : save.isSuccess ? <><Check aria-hidden="true" className="size-3.5" />{m.market_editor_saved()}</> : null}
        </span>
      </div>

      {live || listing.pendingVersion || listing.lastRejected ? <div className="grid gap-2">
      {live ? <ListingNotice status={<ListingStatusLabel status={listing.status} />}
        text={listing.status === 'delisted' ? m.market_editor_delisted_hint() : listing.status === 'suspended' ? m.market_editor_suspended_hint() : m.market_editor_published_hint()}>
        <Button asChild variant="ghost" size="sm"><Link to="/market/$listingId" params={{ listingId: listing.id }}>{m.market_editor_open_listing()}<ArrowUpRight aria-hidden="true" /></Link></Button>
        {listing.status === 'published' ? <Button variant="outline" size="sm" disabled={action.isPending} onClick={() => action.mutate('delist')}>{m.market_editor_delist()}</Button> : null}
        {listing.status === 'delisted' ? <Button size="sm" disabled={action.isPending} onClick={() => action.mutate('relist')}>{m.market_editor_relist()}</Button> : null}
      </ListingNotice> : null}
      {listing.pendingVersion ? <ListingNotice status={<StatusDot tone="warning" label={m.market_version_no({ no: listing.pendingVersion.versionNo })} />} text={live ? m.market_editor_pending_update() : m.market_editor_pending_first()}>
        <Button size="sm" variant="ghost" disabled={action.isPending} onClick={() => action.mutate('withdraw')}>{m.market_editor_withdraw()}</Button>
      </ListingNotice> : null}
      {listing.lastRejected ? <ListingNotice status={<StatusDot tone="destructive" label={versionStatusLabel('rejected', m)} />}
        text={m.market_editor_rejected({ reason: listing.lastRejected.rejectReason ?? '' })} /> : null}
      </div> : null}

      <div className="grid items-start gap-6 lg:grid-cols-[12rem_minmax(0,1fr)]">
        <div className="grid min-w-0 content-start gap-6">
        <nav aria-label={m.market_editor_steps()} className="flex gap-1 overflow-x-auto lg:grid">
          {STEPS.map((value, position) => <button key={value} type="button" onClick={() => go(value)} aria-current={step === value ? 'step' : undefined}
            className={cn('flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2 text-left text-sm transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
              step === value ? 'bg-accent font-medium text-foreground' : 'text-foreground-secondary')}>
            <span className={cn('grid size-5 shrink-0 place-items-center rounded-full text-micro font-medium tabular-nums',
              step === value ? 'bg-foreground text-background' : stepDone(value) ? 'bg-muted text-foreground' : 'border border-border text-muted-foreground')}>
              {stepDone(value) ? <Check aria-hidden="true" className="size-3" /> : position + 1}
            </span>{stepLabel(value)}
          </button>)}
        </nav>
        {listing.versions.length ? <section aria-labelledby="listing-versions" className="grid gap-2 border-t border-border pt-4 max-lg:hidden">
          <h2 id="listing-versions" className="m-0 px-2 text-xs font-medium text-muted-foreground">{m.market_editor_versions()}</h2>
          <ol className="m-0 grid list-none gap-0.5 p-0">
            {listing.versions.map(version => <li key={version.id} className="grid gap-0.5 rounded-md px-2 py-1.5">
              <span className="flex items-center justify-between gap-2">
                <StatusDot tone={versionTone(version.status)} label={m.market_version_no({ no: version.versionNo })} />
                <span className="text-xs text-muted-foreground tabular-nums">{formatDate(version.submittedAt, locale)}</span>
              </span>
              <span className="pl-3 text-xs text-muted-foreground">{versionStatusLabel(version.status, m)}</span>
              {version.rejectReason ? <span className="pl-3 text-xs leading-5 text-destructive">{version.rejectReason}</span> : null}
            </li>)}
          </ol>
        </section> : null}
        </div>

        <section className="grid min-w-0 gap-5 rounded-md border border-border bg-background p-5 max-md:p-4" aria-labelledby="listing-step-title">
          <header className="grid gap-1 border-b border-border pb-4">
            <h2 id="listing-step-title" className="m-0 text-sm font-semibold text-foreground">{stepLabel(step)}</h2>
            <p className="m-0 text-xs leading-5 text-muted-foreground">{stepDescription(step)}</p>
          </header>
          {step === 'source' ? <SourceStep kind={listing.kind} sources={sources.data} loading={sources.isPending} value={draft.sourcePackageId}
            onChange={(next: MarketSourcePackage) => update({ sourcePackageId: next.id, ...(draft.title ? {} : { title: next.name }) })} /> : null}
          {step === 'info' ? <InfoStep draft={draft} tags={tags.data ?? []} onChange={update} /> : null}
          {step === 'cover' ? <CoverEditor kind={listing.kind} cover={draft.cover} defaultTheme={draft.title ?? ''} pasteAreaRef={pasteAreaRef} onChange={async cover => { await save.mutateAsync(update({ cover })) }} /> : null}
          {step === 'trial' ? <TrialStep kind={listing.kind} source={source} scope={draft.trialScope} examples={draft.examples ?? []} onChange={update} /> : null}
          {step === 'price' ? <PriceStep draft={draft} onChange={update} live={live} busy={action.isPending}
            onApplyPrice={() => action.mutate('price')} onApplyVisibility={() => action.mutate('visibility')} /> : null}
          {step === 'review' ? <ReviewStep listing={listing} draft={draft} source={source} declared={declared} onDeclare={setDeclared} declarationRef={declarationRef} declarationHighlighted={declarationHighlighted} /> : null}

          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
            {index > 0 ? <Button variant="ghost" onClick={() => go(STEPS[index - 1]!)}>{m.market_editor_back()}</Button> : null}
            {listing.hasDraft || listing.status === 'draft' ? <Button variant="ghost" className="text-muted-foreground" disabled={action.isPending} onClick={() => action.mutate('discard')}>{m.market_editor_discard()}</Button> : null}
            <div className="ml-auto flex gap-2">
              {step !== 'review' ? <Button disabled={step === 'source' && !stepValid.source} onClick={() => go(STEPS[index + 1]!)}>{m.market_editor_next()}</Button>
                : <Button disabled={submit.isPending || action.isPending || Boolean(listing.pendingVersion)} onClick={() => { if (!declared) { setDeclarationHighlighted(false); setDeclarationPromptOpen(true) } else submit.mutate() }}>
                    {submit.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.market_editor_submit()}
                  </Button>}
            </div>
          </div>
        </section>
      </div>

    </div>
    <AlertDialog open={declarationPromptOpen} onOpenChange={setDeclarationPromptOpen}>
      <AlertDialogContent onCloseAutoFocus={event => {
        event.preventDefault()
        declarationRef.current?.scrollIntoView({ block: 'center', behavior: 'auto' })
        declarationRef.current?.focus({ preventScroll: true })
        setDeclarationHighlighted(true)
      }}>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.market_editor_declaration_required_title()}</AlertDialogTitle>
          <AlertDialogDescription>{m.market_editor_declaration_required_description()}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogAction>{m.market_editor_declaration_required_action()}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

/** One line above the steps for what the listing is doing right now, with its actions at the end. */
function ListingNotice({ children, status, text }: { children?: React.ReactNode; status: React.ReactNode; text: string }) {
  return <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-muted px-4 py-2.5">
    <span className="shrink-0">{status}</span>
    <span className="min-w-0 flex-1 text-caption leading-5 text-foreground-secondary">{text}</span>
    {children ? <span className="flex shrink-0 items-center gap-1.5">{children}</span> : null}
  </div>
}

const versionTone = (status: MarketVersionStatus): StatusTone =>
  status === 'approved' ? 'success' : status === 'pending' ? 'warning' : status === 'rejected' ? 'destructive' : 'neutral'

function SourceStep({ kind, sources, loading, value, onChange }: { kind: MarketKind; sources: MarketSourcePackage[] | undefined; loading: boolean; value: string | undefined; onChange(source: MarketSourcePackage): void }) {
  const { messages: m, locale } = useI18n()
  if (loading) return <div className="grid gap-2 md:grid-cols-2"><Skeleton className="h-20" /><Skeleton className="h-20" /></div>
  if (!sources?.length) return <MarketEmptyState compact mark="add"
    title={kind === 'script' ? m.market_editor_no_sources_script() : m.market_editor_no_sources_studio()}
    description={kind === 'script' ? m.market_editor_no_sources_script_hint() : m.market_editor_no_sources_studio_hint()}
    actions={kind === 'script'
      ? <Button asChild><Link to="/script/methods"><Plus aria-hidden="true" />{m.market_editor_create_script()}</Link></Button>
      : <Button asChild><Link to="/account/agent" search={{ tab: 'packages', create: true }}><Plus aria-hidden="true" />{m.market_editor_create_studio()}</Link></Button>} />
  return <div role="radiogroup" aria-label={m.market_editor_step_source()} className="grid gap-2 md:grid-cols-2">
    {sources.map(source => {
      const on = value === source.id
      return <button key={source.id} type="button" role="radio" aria-checked={on} onClick={() => onChange(source)}
        className={cn('relative grid gap-1 rounded-md border p-3 pr-10 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none', on ? 'border-input' : 'border-border')}>
        <span className="truncate text-sm font-medium text-foreground">{source.name}</span>
        <span className="text-xs text-muted-foreground">{localeLabel(source.locale, m)} · {m.market_editor_modules({ count: source.moduleCount })} · {formatDate(source.updatedAt, locale)}</span>
        {source.description ? <span className="line-clamp-2 text-xs leading-5 text-foreground-secondary">{source.description}</span> : null}
        <span aria-hidden="true" className={cn('absolute top-3 right-3 grid size-4 place-items-center rounded-full border', on ? 'border-primary bg-primary text-primary-foreground' : 'border-input')}>
          {on ? <Check className="size-3" /> : null}
        </span>
      </button>
    })}
  </div>
}

function InfoStep({ draft, tags, onChange }: { draft: MarketDraft; tags: Array<{ id: string; label: string }>; onChange(patch: Partial<MarketDraft>): void }) {
  const { messages: m } = useI18n()
  const tagIds = draft.tagIds ?? []
  return <div className="grid gap-4">
    <Field label={m.market_editor_title_label()} count={draft.title?.length ?? 0} max={MARKET_LIMITS.title}>
      <Input value={draft.title ?? ''} maxLength={MARKET_LIMITS.title} onChange={event => onChange({ title: event.target.value })} />
    </Field>
    <Field label={m.market_editor_summary_label()} count={draft.summary?.length ?? 0} max={MARKET_LIMITS.summary}>
      <Textarea value={draft.summary ?? ''} maxLength={MARKET_LIMITS.summary} onChange={event => onChange({ summary: event.target.value })} className="min-h-16" />
    </Field>
    <div className="grid gap-1.5">
      <span className="text-xs text-muted-foreground">{m.market_editor_description_label()}</span>
      <Tabs defaultValue="edit" className="gap-2">
        <TabsList className="w-fit"><TabsTrigger value="edit">{m.market_editor_edit()}</TabsTrigger><TabsTrigger value="preview">{m.market_editor_preview()}</TabsTrigger></TabsList>
        <TabsContent value="edit"><Textarea value={draft.description ?? ''} maxLength={MARKET_LIMITS.description} placeholder={m.market_editor_description_placeholder()}
          onChange={event => onChange({ description: event.target.value })} className="h-56 field-sizing-fixed resize-y" /></TabsContent>
        <TabsContent value="preview" className="min-h-24 rounded-md border border-border p-3 text-sm leading-7">
          {draft.description ? <MarketMarkdown>{draft.description}</MarketMarkdown> : <span className="text-muted-foreground">{m.market_no_description()}</span>}
        </TabsContent>
      </Tabs>
    </div>
    <div className="grid gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-xs text-muted-foreground">{m.market_editor_tags_title()}</span>
        <span className="text-xs text-muted-foreground tabular-nums">{m.market_editor_tags_count({ count: tagIds.length, max: MARKET_LIMITS.tags })}</span>
      </div>
      {tags.length ? <div role="group" aria-label={m.market_editor_tags_title()} className="flex flex-wrap gap-1.5">
        {tags.map(tag => {
          const on = tagIds.includes(tag.id)
          return <MarketTagOption key={tag.id} selected={on} disabled={!on && tagIds.length >= MARKET_LIMITS.tags}
            onClick={() => onChange({ tagIds: on ? tagIds.filter(id => id !== tag.id) : [...tagIds, tag.id] })}>{tag.label}</MarketTagOption>
        })}
      </div> : <p className="m-0 rounded-md bg-muted px-3 py-2.5 text-xs text-muted-foreground">{m.market_editor_no_tags()}</p>}
      <span className="text-xs leading-5 text-muted-foreground">{m.market_editor_tags_hint()}</span>
    </div>
  </div>
}

function Field({ label, count, max, children }: { label: string; count: number; max: number; children: React.ReactNode }) {
  return <label className="grid gap-1.5">
    <span className="flex justify-between text-xs text-muted-foreground"><span>{label}</span><span className="tabular-nums">{count}/{max}</span></span>
    {children}
  </label>
}

function TrialStep({ kind, source, scope, examples, onChange }: { kind: MarketKind; source: MarketSourcePackage | undefined; scope: MarketTrialScope | undefined; examples: MarketExample[]; onChange(patch: Partial<MarketDraft>): void }) {
  const { messages: m } = useI18n()
  const options = kind === 'script'
    ? (source?.coverage.stages ?? []).map(stage => ({ value: String(stage.stage), label: stage.title || m.market_stage_number({ stage: stage.stage }), description: m.market_stage_number({ stage: stage.stage }) }))
    : TRIAL_CHAINS.filter(chain => !source?.coverage.chains || source.coverage.chains.includes(chain)).map(chain => ({ value: chain, label: chainLabel(chain, m), description: chainDescription(chain, m) }))
  const chosen = kind === 'script' ? (scope?.stages ?? []).map(String) : (scope?.chains ?? []) as string[]
  const custom = chosen.length > 0
  // Untouched, the trial is the first two options — the same default the server applies.
  const selected = custom ? chosen : options.slice(0, 2).map(option => option.value)
  const write = (values: string[]) => onChange({ trialScope: kind === 'script' ? { stages: values.map(Number) } : { chains: values as MarketTrialScope['chains'] } })
  const toggle = (value: string, on: boolean) => {
    const next = on ? [...selected, value] : selected.filter(item => item !== value)
    if (next.length) write(options.map(option => option.value).filter(item => next.includes(item)))
  }
  return <div className="grid gap-6">
    <section className="grid gap-3" aria-labelledby="trial-scope-title">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="grid gap-0.5">
          <h3 id="trial-scope-title" className="m-0 text-sm font-medium text-foreground">{m.market_editor_trial_label()}</h3>
          <p className="m-0 text-xs leading-5 text-muted-foreground">{custom ? m.market_editor_trial_custom_hint() : m.market_editor_trial_recommended_hint()}</p>
        </div>
        {custom ? <Button size="sm" variant="ghost" onClick={() => onChange({ trialScope: {} })}>{m.market_editor_trial_reset()}</Button> : null}
      </div>
      {options.length ? <div role="group" aria-labelledby="trial-scope-title" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {options.map(option => {
          const on = selected.includes(option.value)
          return <label key={option.value} className={cn('flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors hover:bg-accent', on ? 'border-input' : 'border-border')}>
            <Checkbox checked={on} disabled={on && selected.length === 1} onCheckedChange={checked => toggle(option.value, checked === true)} className="mt-0.5" />
            <span className="grid min-w-0 gap-0.5">
              <span className="text-sm font-medium text-foreground">{option.label}</span>
              <span className="text-xs leading-5 text-muted-foreground">{option.description}</span>
            </span>
          </label>
        })}
      </div> : <p className="m-0 text-sm text-muted-foreground">{m.market_editor_trial_pick_source()}</p>}
      <p className="m-0 text-xs leading-5 text-muted-foreground">{kind === 'script' ? m.market_editor_trial_script_hint() : m.market_editor_trial_studio_hint()}</p>
    </section>

    <section className="grid gap-3 border-t border-border pt-5" aria-labelledby="trial-examples-title">
      <div className="grid gap-0.5">
        <h3 id="trial-examples-title" className="m-0 text-sm font-medium text-foreground">{m.market_editor_examples_title()}</h3>
        <p className="m-0 text-xs leading-5 text-muted-foreground">{m.market_editor_examples_hint({ max: MARKET_LIMITS.examples })}</p>
      </div>
      {examples.map((example, position) => <div key={position} className="grid gap-3 rounded-md border border-border p-3">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-muted-foreground">{m.market_editor_example_number({ no: position + 1 })}</span>
          <Button size="icon-sm" variant="ghost" aria-label={m.market_editor_example_remove()} onClick={() => onChange({ examples: examples.filter((_, at) => at !== position) })}><Trash2 aria-hidden="true" /></Button>
        </div>
        <label className="grid gap-1.5">
          <span className="text-xs text-muted-foreground">{m.market_editor_example_input()}</span>
          <Textarea value={example.input} maxLength={MARKET_LIMITS.exampleInput} placeholder={m.market_editor_example_input_placeholder()}
            onChange={event => onChange({ examples: examples.map((item, at) => at === position ? { ...item, input: event.target.value } : item) })} className="min-h-16" />
        </label>
        <label className="grid gap-1.5">
          <span className="text-xs text-muted-foreground">{m.market_editor_example_output()}</span>
          <Textarea value={example.output} maxLength={MARKET_LIMITS.exampleOutput} placeholder={m.market_editor_example_output_placeholder()}
            onChange={event => onChange({ examples: examples.map((item, at) => at === position ? { ...item, output: event.target.value } : item) })} className="min-h-24" />
        </label>
      </div>)}
      {examples.length < MARKET_LIMITS.examples ? <button type="button" onClick={() => onChange({ examples: [...examples, { input: '', output: '' }] })}
        className="flex min-h-14 items-center justify-center gap-2 rounded-md border border-dashed border-border px-4 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
        <Plus aria-hidden="true" className="size-4" />{examples.length ? m.market_editor_example_add_another() : m.market_editor_example_add()}
      </button> : null}
    </section>
  </div>
}

function PriceStep({ draft, onChange, live, busy, onApplyPrice, onApplyVisibility }: { draft: MarketDraft; onChange(patch: Partial<MarketDraft>): void; live: boolean; busy: boolean; onApplyPrice(): void; onApplyVisibility(): void }) {
  const { messages: m, locale } = useI18n()
  const access = useMarketAccess().data
  if (!access) return <Skeleton className="h-24" />
  const price = draft.price ?? access.priceMin
  const split = priceSplit(price, access.commissionBps)
  return <div className="grid gap-5">
    <div className="grid gap-2">
      <span className="text-xs text-muted-foreground">{m.market_editor_price_label({ min: access.priceMin, max: access.priceMax })}</span>
      <PresetNumberField ariaLabel={m.market_editor_price_label({ min: access.priceMin, max: access.priceMax })} value={price} min={access.priceMin} max={access.priceMax}
        suffix={m.market_credits_unit()} presets={access.priceSteps.map(value => ({ value, label: value === 0 ? m.market_price_free() : String(value) }))}
        onChange={value => onChange({ price: value ?? access.priceMin })} />
      <p className="m-0 text-xs text-foreground-secondary tabular-nums">{price === 0 ? m.market_editor_free_echo() : m.market_editor_price_echo({ price: priceLabel(price, locale, m), income: split.seller, percent: access.commissionBps / 100 })}</p>
      {live ? <Button size="sm" variant="outline" className="w-fit" disabled={busy} onClick={onApplyPrice}>{m.market_editor_apply_now()}</Button> : null}
    </div>
    <div className="grid gap-2">
      <span className="text-xs text-muted-foreground">{m.market_editor_visibility_label()}</span>
      <ToggleGroup type="single" size="sm" value={draft.visibility ?? 'hidden'} onValueChange={value => { if (value) onChange({ visibility: value as MarketVisibility }) }} className="w-full max-w-sm gap-0.5 rounded-md bg-muted p-0.5">
        <ToggleGroupItem value="hidden" className={segmentClassName}>{m.market_visibility_hidden()}</ToggleGroupItem>
        <ToggleGroupItem value="public" className={segmentClassName}>{m.market_visibility_public()}</ToggleGroupItem>
      </ToggleGroup>
      <p className="m-0 text-xs leading-5 text-muted-foreground">{draft.visibility === 'public' ? m.market_editor_public_hint() : m.market_editor_hidden_hint()}</p>
      {live ? <Button size="sm" variant="outline" className="w-fit" disabled={busy} onClick={onApplyVisibility}>{m.market_editor_apply_now()}</Button> : null}
    </div>
    <label className="grid gap-1.5">
      <span className="text-xs text-muted-foreground">{m.market_editor_changelog()}</span>
      <Textarea value={draft.changelog ?? ''} maxLength={MARKET_LIMITS.changelog} onChange={event => onChange({ changelog: event.target.value })} className="min-h-16" />
    </label>
  </div>
}

function ReviewStep({ listing, draft, source, declared, onDeclare, declarationRef, declarationHighlighted }: { listing: MarketSellerListingDetail; draft: MarketDraft; source: MarketSourcePackage | undefined; declared: boolean; onDeclare(value: boolean): void; declarationRef: React.Ref<HTMLButtonElement>; declarationHighlighted: boolean }) {
  const { messages: m, locale } = useI18n()
  const missing = useMemo(() => [
    !draft.sourcePackageId && m.market_editor_step_source(),
    !(draft.title?.trim() && draft.summary?.trim()) && m.market_editor_step_info(),
    !draft.cover && m.market_editor_step_cover(),
  ].filter(Boolean) as string[], [draft, m])
  return <div className="grid gap-4 md:grid-cols-[18rem_minmax(0,1fr)]">
    <div className="grid overflow-hidden rounded-md border border-border">
      <div className="aspect-[3/2] bg-muted">{draft.cover ? <MediaImage source={{ type: 'media', media: { mediaObjectId: draft.cover.cardMediaId, url: '' } }} alt="" className="size-full object-cover" /> : null}</div>
      <div className="grid gap-1 px-3 py-2.5">
        <span className="truncate text-sm font-medium">{draft.title || m.market_untitled()}</span>
        <span className="line-clamp-2 text-xs text-muted-foreground">{draft.summary}</span>
        <span className="text-xs font-medium tabular-nums">{priceLabel(draft.price ?? 0, locale, m)}</span>
      </div>
    </div>
    <div className="grid content-start gap-3 text-sm">
      <dl className="m-0 grid gap-1.5 text-xs">
        <Fact label={m.market_editor_step_source()} value={source ? `${source.name} · ${localeLabel(source.locale, m)}` : '—'} />
        <Fact label={m.market_editor_visibility_label()} value={draft.visibility === 'public' ? m.market_visibility_public() : m.market_visibility_hidden()} />
        <Fact label={m.market_editor_examples_count()} value={String(draft.examples?.length ?? 0)} />
      </dl>
      {missing.length ? <p className="m-0 text-xs text-warning">{m.market_editor_missing({ steps: missing.join(m.market_list_separator()) })}</p> : null}
      <Label className={cn('flex items-start gap-2 rounded-sm text-xs leading-5 font-normal transition-colors', declarationHighlighted && !declared && 'bg-accent ring-2 ring-(--ring-soft)')}>
        <Checkbox ref={declarationRef} checked={declared} onCheckedChange={value => onDeclare(value === true)} className={cn('mt-0.5', declarationHighlighted && !declared && 'border-ring ring-2 ring-(--ring-soft)')} />{m.market_editor_declare()}
      </Label>
      <p className="m-0 text-xs leading-5 text-muted-foreground">{listing.versionNo ? m.market_editor_update_note() : m.market_editor_first_note()}</p>
    </div>
  </div>
}

function Fact({ label, value }: { label: string; value: string }) {
  return <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{label}</dt><dd className="m-0 text-right">{value}</dd></div>
}
