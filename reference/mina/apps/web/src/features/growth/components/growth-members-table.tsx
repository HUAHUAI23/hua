import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { AdminUserSummary } from '@mina/contracts/modules/admin'
import type { GrowthMember } from '@mina/contracts/modules/growth'
import { formatDate } from '@mina/i18n'
import { BadgeCheck, ArrowRight, ReceiptText } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@mina/ui/components/sheet'
import { Skeleton } from '@mina/ui/components/skeleton'
import { useI18n } from '../../../app/i18n-provider'
import { AdminFilterBar } from '../../admin/components/AdminFilterBar'
import { AdminFilterSelect, AdminSearchInput } from '../../admin/components/AdminFilterSelect'
import { allFilterValue } from '../../admin/domain/admin-user-domain'
import { AdminUserDetailSheet } from '../../admin/components/AdminUserDetailSheet'
import { useAdminUserDetail } from '../../admin/hooks/use-admin-users'
import { formatMoney } from '../../payments/domain/money'
import type { GrowthWorkspaceSearch, GrowthWorkspaceChange } from '../domain/growth-workspace'
import { useGrowthMembers, useSettledFilter } from '../hooks/use-growth-analytics'
import { listMembershipTiers } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { AdminUserMembershipDialog } from './AdminUserMembershipDialog'
import { GrowthReadError } from './growth-analytics-shared'

export function GrowthMembersTable({ search, onChange }: { search: GrowthWorkspaceSearch; onChange: GrowthWorkspaceChange }) {
  const { messages: m, locale } = useI18n()
  const navigate = useNavigate()
  const [selected, setSelected] = useState<GrowthMember>()
  const [userOpen, setUserOpen] = useState(false)
  const [editUser, setEditUser] = useState<AdminUserSummary>()
  const detail = useAdminUserDetail(selected?.userId)
  const q = useSettledFilter(search.q?.trim() ?? '')
  const members = useGrowthMembers({ limit: 25, status: search.memberStatus, ...(q ? { q } : {}), ...(search.tierId ? { tierId: search.tierId } : {}), ...(search.source ? { source: search.source } : {}) })
  const tiers = useQuery({ queryKey: growthKeys.tiers(), queryFn: listMembershipTiers })
  const sources = { trial: m.growth_source_trial(), purchase: m.growth_source_purchase(), admin: m.growth_source_admin(), voucher: m.growth_source_voucher() }
  const states = { all: m.growth_state_all(), active: m.growth_state_active(), expiring: m.growth_state_expiring(), expired: m.growth_state_expired(), permanent: m.growth_state_permanent() }
  const rows = members.data?.pages.flatMap(p => p.items) ?? []
  const open = (member: GrowthMember) => { setUserOpen(false); setSelected(member) }
  const close = () => { setUserOpen(false); setSelected(undefined) }
  return <div className="grid min-w-0 gap-3">
    <p className="m-0 text-xs leading-5 text-muted-foreground">{m.growth_members_current()}</p>
    <section className="min-w-0 overflow-hidden rounded-md border border-border">
      <AdminFilterBar active={Boolean(search.q || search.tierId || search.source || search.memberStatus !== 'active')} resetLabel={m.membership_orders_reset()} onReset={() => onChange({ q: undefined, tierId: undefined, source: undefined, memberStatus: 'active' })}
        search={<AdminSearchInput placeholder={m.growth_member_search()} clearLabel={m.membership_orders_search_clear()} value={search.q ?? ''} onChange={q => onChange({ q: q.slice(0, 100) || undefined })} />}>
        <AdminFilterSelect label={m.growth_member_state()} value={search.memberStatus} options={Object.entries(states).map(([value, label]) => ({ value, label }))} onChange={value => onChange({ memberStatus: value as GrowthWorkspaceSearch['memberStatus'] })} />
        <AdminFilterSelect label={m.growth_member_tier()} allLabel={m.growth_state_all()} value={search.tierId ?? ''} options={tiers.data?.items.map(t => ({ value: t.id, label: t.name })) ?? []} onChange={value => onChange({ tierId: value === allFilterValue ? undefined : value || undefined })} />
        <AdminFilterSelect label={m.growth_member_source()} allLabel={m.growth_state_all()} value={search.source ?? ''} options={Object.entries(sources).map(([value, label]) => ({ value, label }))} onChange={value => onChange({ source: value in sources ? value as GrowthWorkspaceSearch['source'] : undefined })} />
      </AdminFilterBar>
      {tiers.isError ? <GrowthReadError error={tiers.error} retry={() => void tiers.refetch()} /> : null}
      {members.isError ? <GrowthReadError error={members.error} retry={() => void members.refetch()} /> : null}
      {members.isPending ? <div className="grid gap-3 p-4"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div> : <div className="overflow-x-auto" aria-busy={members.isFetching}>
        <Table className="min-w-[50rem]"><TableHeader><TableRow className="hover:bg-transparent">{[m.growth_member_name(), m.growth_member_tier(), m.growth_member_source(), m.growth_member_started(), m.growth_member_expires(), m.growth_member_last_paid()].map(label => <TableHead key={label} className="h-9 px-4 text-xs font-normal text-muted-foreground">{label}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{!rows.length && !members.isError ? <TableRow><TableCell colSpan={6} className="py-12 text-center text-sm text-muted-foreground">{m.growth_no_members()}</TableCell></TableRow> : null}
            {rows.map(member => <TableRow key={member.id} className="cursor-pointer hover:bg-accent" onClick={() => open(member)}>
              <TableCell className="max-w-52 px-4 py-2.5"><Button variant="ghost" className="grid h-auto max-w-full justify-items-start gap-0.5 px-0 text-left font-normal" onClick={e => { e.stopPropagation(); open(member) }}><span className="max-w-full truncate text-caption">{member.name}</span><span className="max-w-full truncate text-micro text-muted-foreground">{member.email ?? member.phone ?? member.userId}</span></Button></TableCell>
              <TableCell className="px-4 text-caption">{member.tierName}</TableCell><TableCell className="px-4 text-xs text-muted-foreground">{member.source ? sources[member.source] : '—'}</TableCell>
              <TableCell className="px-4 text-xs text-muted-foreground tabular-nums">{member.startsAt ? formatDate(member.startsAt, locale) : '—'}</TableCell>
              <TableCell className="px-4"><div className="grid gap-1 text-xs"><span className="tabular-nums">{member.expiresAt ? formatDate(member.expiresAt, locale) : m.growth_state_permanent()}</span><span className={member.status === 'expiring' ? 'text-warning' : 'text-muted-foreground'}>{states[member.status]}</span></div></TableCell>
              <TableCell className="px-4 tabular-nums"><div className="grid gap-1"><span className="text-caption">{member.lastPaidAmountMinor === undefined ? '—' : formatMoney(member.lastPaidAmountMinor, 'CNY', locale)}</span>{member.lastPaidAt ? <span className="text-micro text-muted-foreground">{formatDate(member.lastPaidAt, locale)}</span> : null}</div></TableCell>
            </TableRow>)}
          </TableBody></Table></div>}
      {members.hasNextPage ? <div className="flex justify-center border-t border-border p-2"><Button variant="ghost" size="sm" disabled={members.isFetching || members.isPlaceholderData} onClick={() => void members.fetchNextPage()}>{m.membership_orders_more()}</Button></div> : null}
    </section>
    <Sheet open={Boolean(selected) && !userOpen} onOpenChange={v => { if (!v) close() }}><SheetContent className="w-full overflow-y-auto sm:max-w-lg">
      <SheetHeader><SheetTitle>{selected?.name}</SheetTitle><SheetDescription>{selected?.email ?? selected?.phone ?? selected?.userId}</SheetDescription></SheetHeader>
      {selected ? <div className="grid gap-5 px-4"><div className="flex items-center gap-2 text-sm font-medium"><BadgeCheck aria-hidden="true" className="size-4 text-muted-foreground" />{selected.tierName}</div>
        <dl className="m-0 grid grid-cols-2 gap-4">{[
          [m.growth_member_source(), selected.source ? sources[selected.source] : '—'], [m.growth_member_state(), states[selected.status]],
          [m.growth_member_started(), selected.startsAt ? formatDate(selected.startsAt, locale) : '—'], [m.growth_member_expires(), selected.expiresAt ? formatDate(selected.expiresAt, locale) : m.growth_state_permanent()],
          [m.growth_member_last_paid(), selected.lastPaidAmountMinor === undefined ? '—' : formatMoney(selected.lastPaidAmountMinor, 'CNY', locale)],
        ].map(([label, value]) => <div key={label} className="grid gap-1"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="m-0 text-sm tabular-nums">{value}</dd></div>)}</dl>
        <div className="grid gap-2 border-t border-border pt-4">
          <Button variant="outline" className="justify-between" onClick={() => { onChange({ view: 'orders', userId: selected.userId, q: undefined, orderStatus: 'all' }); close() }}><ReceiptText aria-hidden="true" />{m.growth_member_orders()}<ArrowRight aria-hidden="true" /></Button>
          <Button variant="ghost" disabled={!detail.data} onClick={() => setUserOpen(true)}>{m.growth_member_open()}</Button>
          <Button variant="ghost" disabled={!detail.data} onClick={() => { setEditUser(detail.data!.user); close() }}>{m.growth_member_edit()}</Button>
          {detail.isPending ? <Skeleton className="h-6" /> : detail.isError ? <GrowthReadError error={detail.error} retry={() => void detail.refetch()} /> : null}
        </div>
      </div> : null}
    </SheetContent></Sheet>
    {userOpen && detail.data ? <AdminUserDetailSheet detail={detail.data} user={detail.data.user} isLoading={false} locale={locale} m={m} onOpenChange={v => { if (!v) close() }}
      onOpenBilling={userId => { close(); void navigate({ to: '/admin/billing', search: { userId } }) }} onOpenStorage={userId => { close(); void navigate({ to: '/admin/storage', search: { userId } }) }} /> : null}
    <AdminUserMembershipDialog user={editUser} onClose={() => setEditUser(undefined)} />
  </div>
}
