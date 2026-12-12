import { useRef, useState, type FormEvent } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CREDIT_AMOUNT_MAX } from '@mina/contracts/modules/billing'
import { type VoucherBatchSummary, type VoucherRedemption } from '@mina/contracts/modules/growth'
import { formatDateTime, formatNumber } from '@mina/i18n'
import { BadgeCheck, Check, ChevronRight, CircleCheck, Clock3, Coins, Copy, Download, Gift, Loader2, QrCode, Search, ShieldOff, TicketCheck } from 'lucide-react'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { SelectField } from '@mina/ui/components/select-field'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { Textarea } from '@mina/ui/components/textarea'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { AdminPageShell } from '../../admin/components/AdminPageShell'
import { adminAccessOf } from '../../admin/domain/admin-access'
import { useAuth } from '../../auth/components/auth-provider'
import { listMembershipTiers } from '../api/growth.client'
import { createVoucherBatch, getVoucherBatch, listVoucherBatches, listVoucherRedemptions, revokeVoucherBatch } from '../api/voucher.client'
import type { CreateVoucherBatch } from '@mina/contracts/modules/growth'

const historyKey = ['admin', 'growth', 'voucher-batches'] as const
const redemptionsKey = ['admin', 'growth', 'voucher-redemptions'] as const
const batchKey = (id: string) => ['admin', 'growth', 'voucher-batch', id] as const

type Reward = 'membership' | 'credits'
type ExpiryPreset = '30' | '90' | '180' | 'none' | 'custom'
const expiryValue = (preset: ExpiryPreset, custom: number) => preset === 'none' ? null : preset === 'custom' ? custom : Number(preset)

export function AdminVoucherPanel({ batchId, selectBatch }: { batchId?: string | undefined; selectBatch(id?: string | undefined): void }) {
  const { messages: m } = useI18n()
  const { user } = useAuth()
  const allowed = adminAccessOf(user?.role).administer
  return <AdminPageShell title={m.admin_voucher_title()} description={m.admin_voucher_description()} hideTitle>
    {allowed ? <VoucherWorkspace batchId={batchId} selectBatch={selectBatch} /> : null}
  </AdminPageShell>
}

function VoucherWorkspace({ batchId, selectBatch }: { batchId?: string | undefined; selectBatch(id?: string | undefined): void }) {
  const { messages: m, locale } = useI18n()
  const client = useQueryClient()
  const idempotencyKey = useRef(crypto.randomUUID())
  const requestSignature = useRef('')
  const [reward, setReward] = useState<Reward>('membership')
  const [tierId, setTierId] = useState('')
  const [membershipDays, setMembershipDays] = useState(30)
  const [daysCustom, setDaysCustom] = useState(false)
  const [creditAmount, setCreditAmount] = useState(10)
  const [quantity, setQuantity] = useState(10)
  const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>('90')
  const [customExpiry, setCustomExpiry] = useState(90)
  const [note, setNote] = useState('')
  const [created, setCreated] = useState<Awaited<ReturnType<typeof createVoucherBatch>> | undefined>()
  const [copyLabel, setCopyLabel] = useState(false)
  const [copyError, setCopyError] = useState(false)
  const [search, setSearch] = useState('')
  const [revokeId, setRevokeId] = useState('')
  const [tab, setTab] = useState('batches')

  const tiers = useQuery({ queryKey: ['growth', 'membership-tiers'], queryFn: listMembershipTiers, refetchOnWindowFocus: false })
  const batches = useInfiniteQuery({
    queryKey: [...historyKey, search],
    queryFn: ({ pageParam, signal }) => listVoucherBatches({ ...(pageParam ? { cursor: pageParam } : {}), ...(search.trim() ? { q: search.trim() } : {}) }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    refetchOnWindowFocus: false,
  })
  const batch = useQuery({ queryKey: batchKey(batchId ?? ''), queryFn: ({ signal }) => getVoucherBatch(batchId!, signal), enabled: Boolean(batchId), refetchOnWindowFocus: false })
  const redemptions = useInfiniteQuery({
    queryKey: [...redemptionsKey, search],
    queryFn: ({ pageParam, signal }) => listVoucherRedemptions({ ...(pageParam ? { cursor: pageParam } : {}), ...(search.trim() ? { q: search.trim() } : {}) }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    enabled: tab === 'redemptions',
    refetchOnWindowFocus: false,
  })

  const create = useMutation({
    mutationFn: (input: CreateVoucherBatch) => createVoucherBatch(input),
    onSuccess: async item => {
      setCreated(item)
      idempotencyKey.current = crypto.randomUUID()
      requestSignature.current = ''
      selectBatch(item.id)
      await Promise.all([client.invalidateQueries({ queryKey: historyKey }), client.invalidateQueries({ queryKey: batchKey(item.id) })])
    },
  })
  const revoke = useMutation({
    mutationFn: revokeVoucherBatch,
    onSuccess: async (_, id) => {
      setRevokeId('')
      await Promise.all([client.invalidateQueries({ queryKey: historyKey }), client.invalidateQueries({ queryKey: batchKey(id) })])
    },
  })

  const generate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const payload = {
      rewardType: reward,
      quantity,
      expiresInDays: expiryValue(expiryPreset, customExpiry),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(reward === 'membership' ? { tierId, membershipDays } : { creditAmount }),
    }
    const signature = JSON.stringify(payload)
    if (signature !== requestSignature.current) {
      create.reset()
      requestSignature.current = signature
      idempotencyKey.current = crypto.randomUUID()
    }
    create.mutate({ ...payload, idempotencyKey: idempotencyKey.current })
  }
  const copyAll = async () => {
    if (!created) return
    try {
      await navigator.clipboard.writeText(created.codes.join('\n'))
      setCopyLabel(true)
      setCopyError(false)
      window.setTimeout(() => setCopyLabel(false), 1800)
    } catch {
      setCopyLabel(false)
      setCopyError(true)
    }
  }
  const download = () => {
    if (!created) return
    const url = URL.createObjectURL(new Blob([created.codes.join('\n')], { type: 'text/plain;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `mina-vouchers-${created.id}.txt`
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }
  const tier = tiers.data?.items.find(item => item.id === tierId)
  const historyItems = batches.data?.pages.flatMap(page => page.items) ?? []
  const redemptionItems = redemptions.data?.pages.flatMap(page => page.items) ?? []

  return <div className="grid min-w-0 max-w-6xl gap-6">
    <header className="flex min-h-8 flex-wrap items-center justify-between gap-3">
      <h1 className="m-0 flex items-center gap-2 text-base font-semibold"><QrCode aria-hidden="true" className="size-4 text-muted-foreground" />{m.admin_voucher_title()}</h1>
    </header>

    <section className="grid min-w-0 gap-4 rounded-md border border-border-subtle bg-card p-4 sm:p-5" aria-labelledby="voucher-create-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="voucher-create-title" className="m-0 text-sm font-semibold">{m.admin_voucher_create()}</h2>
        <div className="flex h-8 w-full items-center rounded-md bg-muted p-0.5 sm:w-auto" role="group" aria-label={m.voucher_reward_type()}>
          <Button type="button" variant="ghost" onClick={() => setReward('membership')} aria-pressed={reward === 'membership'} className={`flex-1 sm:flex-none ${reward === 'membership' ? 'bg-raised text-foreground' : 'text-muted-foreground'}`}>
            <BadgeCheck aria-hidden="true" />{m.voucher_reward_membership()}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setReward('credits')} aria-pressed={reward === 'credits'} className={`flex-1 sm:flex-none ${reward === 'credits' ? 'bg-raised text-foreground' : 'text-muted-foreground'}`}>
            <Coins aria-hidden="true" />{m.voucher_reward_credits()}
          </Button>
        </div>
      </div>

      <form className="grid min-w-0 gap-4" onSubmit={generate}>
        {reward === 'membership' ? <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="grid min-w-0 gap-2"><Label htmlFor="voucher-tier">{m.voucher_tier()}</Label>
            <SelectField id="voucher-tier" value={tierId} disabled={tiers.isPending || create.isPending} placeholder={m.voucher_select_tier()}
              className="border-transparent bg-muted hover:bg-accent focus-visible:bg-background" options={tiers.data?.items.map(item => ({ value: item.id, label: item.name })) ?? []} onValueChange={setTierId} />
          </div>
          <div className="grid min-w-0 gap-2"><Label>{m.voucher_days()}</Label>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={m.voucher_days()}>
              {[7, 30, 90].map(days => <Button key={days} type="button" size="sm" variant={!daysCustom && membershipDays === days ? 'secondary' : 'outline'} aria-pressed={!daysCustom && membershipDays === days} onClick={() => { setMembershipDays(days); setDaysCustom(false) }}>{m[`voucher_days_${days}` as 'voucher_days_7']()}</Button>)}
              <Button type="button" size="sm" variant={daysCustom ? 'secondary' : 'outline'} aria-pressed={daysCustom} onClick={() => setDaysCustom(true)}>{m.voucher_custom()}</Button>
            </div>
            {daysCustom ? <NumberStepper id="voucher-days" ariaLabel={m.voucher_days()} min={1} max={3650} suffix={m.voucher_days_7().replace('7', '').trim()} value={membershipDays} disabled={create.isPending} onChange={value => { if (value !== undefined) setMembershipDays(value) }} /> : null}
          </div>
        </div> : <div className="grid max-w-sm gap-2"><Label htmlFor="voucher-credit-amount">{m.voucher_credit_amount()}</Label>
          <NumberStepper id="voucher-credit-amount" ariaLabel={m.voucher_credit_amount()} min={0.01} max={CREDIT_AMOUNT_MAX} precision={2} step={1} value={creditAmount} disabled={create.isPending} onChange={value => { if (value !== undefined) setCreditAmount(value) }} />
        </div>}

        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="grid gap-2"><Label>{m.voucher_quantity()}</Label><NumberStepper ariaLabel={m.voucher_quantity()} min={1} max={500} value={quantity} disabled={create.isPending} onChange={value => { if (value !== undefined) setQuantity(value) }} /></div>
          <div className="grid gap-2"><Label>{m.voucher_expiry()}</Label>
            <div className="flex flex-wrap gap-1.5">
              {(['30', '90', '180', 'none', 'custom'] as const).map(value => <Button key={value} type="button" size="sm" variant={expiryPreset === value ? 'secondary' : 'outline'} aria-pressed={expiryPreset === value} onClick={() => setExpiryPreset(value)}>
                {value === 'none' ? m.voucher_no_expiry() : value === 'custom' ? m.voucher_custom() : m[`voucher_expiry_${value}` as 'voucher_expiry_30']()}
              </Button>)}
            </div>
            {expiryPreset === 'custom' ? <NumberStepper ariaLabel={m.voucher_expiry()} min={1} max={3650} suffix={m.voucher_expiry_30().replace('30', '').trim()} value={customExpiry} disabled={create.isPending} onChange={value => { if (value !== undefined) setCustomExpiry(value) }} /> : null}
          </div>
        </div>
        <div className="grid max-w-lg gap-2"><Label htmlFor="voucher-note">{m.voucher_note()}</Label><Input id="voucher-note" maxLength={200} value={note} disabled={create.isPending} placeholder={m.voucher_note_placeholder()} onChange={event => setNote(event.target.value)} /></div>
        {tiers.isError ? <p className="m-0 text-sm text-destructive" role="alert">{getErrorMessage(tiers.error)} <Button type="button" variant="link" onClick={() => void tiers.refetch()}>{m.settings_retry()}</Button></p> : null}
        {create.error ? <p className="m-0 text-sm text-destructive" role="alert">{getErrorMessage(create.error)}</p> : null}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <span className="text-xs tabular-nums text-muted-foreground">{reward === 'membership' && tier ? m.voucher_membership_reward({ tier: tier.name, days: formatNumber(membershipDays, locale) }) : reward === 'credits' ? m.voucher_credit_reward({ amount: formatNumber(creditAmount, locale) }) : ''}</span>
          <Button type="submit" disabled={create.isPending || (reward === 'membership' && !tierId)}>{create.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Gift aria-hidden="true" />}{create.isPending ? m.voucher_generating() : m.voucher_generate()}</Button>
        </div>
      </form>
    </section>

    {created ? <section className="grid min-w-0 gap-3 rounded-md border border-primary/25 bg-muted/40 p-4" aria-labelledby="voucher-codes-ready-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1"><h2 id="voucher-codes-ready-title" className="m-0 flex items-center gap-2 text-sm font-semibold"><CircleCheck aria-hidden="true" className="size-4 text-success" />{m.voucher_codes_ready()}</h2><p className="m-0 text-xs text-muted-foreground">{m.voucher_codes_count({ count: formatNumber(created.codes.length, locale) })} · {created.note ?? created.id}</p></div>
        <div className="flex gap-1.5"><Button variant="outline" onClick={() => void copyAll()}><Copy aria-hidden="true" />{copyLabel ? <><Check aria-hidden="true" />{m.voucher_codes_copied()}</> : m.voucher_codes_copy()}</Button><Button variant="secondary" onClick={download}><Download aria-hidden="true" />{m.voucher_codes_download()}</Button></div>
      </div>
      {copyError ? <p role="alert" className="m-0 text-xs text-destructive">{m.voucher_copy_failed()}</p> : null}
      <Textarea readOnly value={created.codes.join('\n')} rows={Math.min(8, Math.max(4, created.codes.length))} spellCheck={false} className="max-h-56 resize-y font-mono text-xs leading-6 tracking-wide" aria-label={m.voucher_codes_ready()} />
      <p className="m-0 text-xs leading-5 text-muted-foreground">{m.voucher_codes_recovery_hint()}</p>
    </section> : null}

    {batchId ? <section className="grid min-w-0 gap-3" aria-labelledby="voucher-selected-title">
      {batch.isPending ? <Skeleton className="h-28" /> : null}
      {batch.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(batch.error)} <Button variant="link" onClick={() => void batch.refetch()}>{m.settings_retry()}</Button></p> : null}
      {batch.data ? <BatchDetails item={batch.data} busy={revoke.isPending} onRevoke={() => setRevokeId(batch.data.id)} /> : null}
    </section> : null}

    <Tabs value={tab} onValueChange={value => { setTab(value); setSearch('') }} className="min-w-0 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-2">
        <TabsList aria-label={m.voucher_batches_title()}>
          <TabsTrigger value="batches">{m.voucher_batches_title()}</TabsTrigger>
          <TabsTrigger value="redemptions">{m.voucher_redemptions_tab()}</TabsTrigger>
        </TabsList>
        <div className="relative w-full sm:w-64"><Search aria-hidden="true" className="absolute left-2.5 top-2 size-4 text-muted-foreground" /><Input value={search} onChange={event => setSearch(event.target.value)} placeholder={m.voucher_search()} aria-label={m.voucher_search()} className="pl-8" /></div>
      </div>
      <TabsContent value="batches" className="mt-0 grid min-w-0 gap-3">
        {batches.isPending ? <><Skeleton className="h-14" /><Skeleton className="h-14" /></> : null}
        {batches.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(batches.error)} <Button variant="link" onClick={() => void batches.refetch()}>{m.settings_retry()}</Button></p> : null}
        {!batches.isPending && historyItems.length === 0 ? <EmptyState icon={<QrCode aria-hidden="true" />} label={m.voucher_batches_empty()} /> : null}
        <ul className="m-0 grid list-none gap-1 p-0">
          {historyItems.map(item => <li key={item.id}><BatchRow item={item} selected={item.id === batchId} onSelect={() => { create.reset(); setCreated(undefined); selectBatch(item.id) }} /></li>)}
        </ul>
        {batches.hasNextPage ? <Button variant="ghost" className="justify-self-start" disabled={batches.isFetchingNextPage} onClick={() => void batches.fetchNextPage()}>{batches.isFetchingNextPage ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.voucher_load_more()}</Button> : null}
      </TabsContent>
      <TabsContent value="redemptions" className="mt-0 grid min-w-0 gap-2">
        {redemptions.isPending ? <><Skeleton className="h-14" /><Skeleton className="h-14" /></> : null}
        {redemptions.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(redemptions.error)} <Button variant="link" onClick={() => void redemptions.refetch()}>{m.settings_retry()}</Button></p> : null}
        {!redemptions.isPending && redemptionItems.length === 0 ? <EmptyState icon={<TicketCheck aria-hidden="true" />} label={m.voucher_redemptions_empty()} /> : null}
        <ul className="m-0 grid list-none gap-1 p-0">
          {redemptionItems.map(item => <li key={item.id}><RedemptionRow item={item} onBatch={() => { setTab('batches'); selectBatch(item.batchId) }} /></li>)}
        </ul>
        {redemptions.hasNextPage ? <Button variant="ghost" className="justify-self-start" disabled={redemptions.isFetchingNextPage} onClick={() => void redemptions.fetchNextPage()}>{redemptions.isFetchingNextPage ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.voucher_load_more()}</Button> : null}
      </TabsContent>
    </Tabs>

    <AlertDialog open={Boolean(revokeId)} onOpenChange={open => { if (!open) setRevokeId('') }}>
      <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>{m.voucher_revoke_confirm()}</AlertDialogTitle><AlertDialogDescription>{m.voucher_revoke_confirm_description()}</AlertDialogDescription></AlertDialogHeader>
        {revoke.error ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(revoke.error)}</p> : null}
        <AlertDialogFooter><AlertDialogCancel>{m.growth_cancel()}</AlertDialogCancel><AlertDialogAction disabled={revoke.isPending} onClick={event => { event.preventDefault(); if (revokeId) revoke.mutate(revokeId) }}>{revoke.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <ShieldOff aria-hidden="true" />}{m.voucher_revoke()}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

function BatchRow({ item, selected, onSelect }: { item: VoucherBatchSummary; selected: boolean; onSelect(): void }) {
  const { messages: m, locale } = useI18n()
  return <Button type="button" variant="ghost" aria-current={selected ? 'true' : undefined} onClick={onSelect} className={`h-auto min-h-14 w-full justify-start gap-3 px-3 py-2.5 text-left ${selected ? 'bg-accent' : ''}`}>
    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">{item.rewardType === 'membership' ? <BadgeCheck aria-hidden="true" className="size-4" /> : <Coins aria-hidden="true" className="size-4" />}</span>
    <span className="grid min-w-0 flex-1 gap-1"><span className="truncate text-sm font-medium">{item.rewardType === 'membership' ? m.voucher_membership_reward({ tier: item.tierName ?? '', days: formatNumber(item.membershipDays ?? 0, locale) }) : m.voucher_credit_reward({ amount: formatNumber(item.creditAmount ?? 0, locale) })}</span><span className="truncate text-xs text-muted-foreground">{item.note || item.id} · {m.voucher_created_at({ date: formatDateTime(item.createdAt, locale) })}</span></span>
    <span className="grid shrink-0 justify-items-end gap-1"><StatusBadge status={item.status} /><span className="text-xs tabular-nums text-muted-foreground">{m.voucher_available_count({ count: formatNumber(item.availableCount, locale) })}</span></span>
    <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
  </Button>
}

function BatchDetails({ item, busy, onRevoke }: { item: Awaited<ReturnType<typeof getVoucherBatch>>; busy: boolean; onRevoke(): void }) {
  const { messages: m, locale } = useI18n()
  const remaining = item.availableCount > 0 && item.status === 'active'
  return <div className="grid gap-3 rounded-md border border-border bg-card p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid gap-1"><h2 id="voucher-selected-title" className="m-0 text-sm font-semibold">{item.rewardType === 'membership' ? m.voucher_membership_reward({ tier: item.tierName ?? '', days: formatNumber(item.membershipDays ?? 0, locale) }) : m.voucher_credit_reward({ amount: formatNumber(item.creditAmount ?? 0, locale) })}</h2><span className="font-mono text-xs text-muted-foreground">{item.id}</span></div>
      <div className="flex items-center gap-2"><StatusBadge status={item.status} />{remaining ? <Button variant="destructive" size="sm" disabled={busy} onClick={onRevoke}><ShieldOff aria-hidden="true" />{m.voucher_revoke()}</Button> : null}</div>
    </div>
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums text-muted-foreground"><span>{m.voucher_available_count({ count: formatNumber(item.availableCount, locale) })}</span><span>{m.voucher_redeemed_count({ count: formatNumber(item.redeemedCount, locale) })}</span><span>{m.voucher_revoked_count({ count: formatNumber(item.revokedCount, locale) })}</span>{item.expiresAt ? <span>{m.voucher_expires_at({ date: formatDateTime(item.expiresAt, locale) })}</span> : null}</div>
    <div className="flex flex-wrap gap-1.5" aria-label={m.voucher_codes_ready()}>{item.codes.map((code, index) => <Badge key={`${item.id}-${index}`} variant={code.status === 'redeemed' ? 'secondary' : code.status === 'revoked' ? 'destructive' : 'outline'} className="rounded-sm font-mono font-normal">{code.maskedCode}</Badge>)}</div>
  </div>
}

function StatusBadge({ status }: { status: VoucherBatchSummary['status'] }) {
  const { messages: m } = useI18n()
  const variant = status === 'active' ? 'outline' : status === 'revoked' ? 'destructive' : 'secondary'
  const label = status === 'active' ? m.voucher_batch_active() : status === 'expired' ? m.voucher_batch_expired() : status === 'revoked' ? m.voucher_batch_revoked() : m.voucher_batch_redeemed()
  return <Badge variant={variant} className="rounded-sm font-normal">{status === 'active' ? <Check aria-hidden="true" /> : status === 'expired' ? <Clock3 aria-hidden="true" /> : status === 'revoked' ? <ShieldOff aria-hidden="true" /> : <CircleCheck aria-hidden="true" />}{label}</Badge>
}

function RedemptionRow({ item, onBatch }: { item: VoucherRedemption; onBatch(): void }) {
  const { messages: m, locale } = useI18n()
  return <div className="flex min-w-0 items-center gap-3 rounded-md px-3 py-2.5 hover:bg-accent">
    <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">{item.rewardType === 'membership' ? <BadgeCheck aria-hidden="true" className="size-4" /> : <Coins aria-hidden="true" className="size-4" />}</span>
    <span className="grid min-w-0 flex-1 gap-1"><span className="truncate text-sm font-medium">{item.displayName || item.username || item.email || item.userId}</span><span className="truncate font-mono text-xs text-muted-foreground">{item.maskedCode} · {item.rewardType === 'membership' ? m.voucher_membership_reward({ tier: item.tierName ?? '', days: formatNumber(item.membershipDays ?? 0, locale) }) : m.voucher_credit_reward({ amount: formatNumber(item.creditAmount ?? 0, locale) })}</span></span>
    <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">{formatDateTime(item.redeemedAt, locale)}</span>
    <Button type="button" variant="ghost" size="icon-sm" aria-label={m.voucher_batches_title()} onClick={onBatch}><ChevronRight aria-hidden="true" /></Button>
  </div>
}

function EmptyState({ icon, label }: { icon: React.ReactNode; label: string }) {
  return <div className="flex items-center gap-2 rounded-md bg-muted px-3 py-4 text-sm text-muted-foreground">{icon}{label}</div>
}
