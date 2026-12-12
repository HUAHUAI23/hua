import { useState, type FormEvent } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { formatDate, formatDateTime, formatNumber } from '@mina/i18n'
import { BadgeCheck, Check, Clock3, Coins, Gift, Loader2, TicketCheck } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Skeleton } from '@mina/ui/components/skeleton'
import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { AccountPageShell } from '../../account/components/account-page-shell'
import { redeemVoucher, listAccountVoucherRedemptions } from '../api/voucher.client'
import { growthKeys } from '../api/growth-keys'

const queryKey = ['account', 'voucher-redemptions'] as const

export function VoucherRedemptionPanel() {
  const { messages: m, locale } = useI18n()
  const client = useQueryClient()
  const [code, setCode] = useState('')
  const history = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam, signal }) => listAccountVoucherRedemptions(pageParam, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    refetchOnWindowFocus: false,
  })
  const redemption = useMutation({
    mutationFn: redeemVoucher,
    onSuccess: async () => {
      setCode('')
      await Promise.all([
        client.invalidateQueries({ queryKey }),
        client.invalidateQueries({ queryKey: growthKeys.membership() }),
        client.invalidateQueries({ queryKey: growthKeys.catalog() }),
      ])
    },
  })
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!code.trim() || redemption.isPending) return
    redemption.mutate(code.trim())
  }
  const result = redemption.data?.item

  return <AccountPageShell title={m.voucher_title()} contentClassName="max-w-3xl gap-7">
    <header className="grid gap-1">
      <h1 className="m-0 text-base font-semibold">{m.voucher_redeem_title()}</h1>
      <p className="m-0 text-sm text-muted-foreground">{m.voucher_redeem_description()}</p>
    </header>

    <section className="grid gap-4 rounded-md border border-border-subtle bg-card p-4 sm:p-5">
      <form className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end" onSubmit={submit}>
        <div className="grid gap-2">
          <Label htmlFor="voucher-code">{m.voucher_code_label()}</Label>
          <Input id="voucher-code" autoCapitalize="characters" autoComplete="off" spellCheck={false} maxLength={80}
            className="font-mono tracking-wide uppercase" value={code} disabled={redemption.isPending}
            placeholder={m.voucher_code_placeholder()} onChange={event => { setCode(event.target.value); redemption.reset() }} />
        </div>
        <Button type="submit" disabled={!code.trim() || redemption.isPending}>
          {redemption.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <TicketCheck aria-hidden="true" />}
          {redemption.isPending ? m.voucher_redeeming() : m.voucher_redeem_button()}
        </Button>
      </form>
      {redemption.error ? <p className="m-0 text-sm text-destructive" role="alert">{getErrorMessage(redemption.error)}</p> : null}
      {result ? <div className="flex items-start gap-3 rounded-md bg-muted px-3 py-3" role="status">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-success/10 text-success">
          <Check aria-hidden="true" className="size-4" />
        </span>
        <div className="grid gap-1">
          <p className="m-0 text-sm font-medium">
            {result.rewardType === 'membership'
              ? m.voucher_membership_reward({ tier: result.tierName ?? '', days: formatNumber(result.membershipDays ?? 0, locale) })
              : m.voucher_credit_reward({ amount: formatNumber(result.creditAmount ?? 0, locale) })}
          </p>
          {result.membershipExpiresAt ? <span className="text-xs text-muted-foreground">{m.voucher_membership_until({ date: formatDate(result.membershipExpiresAt, locale) })}</span> : null}
          {result.creditBalance !== null ? <span className="text-xs text-muted-foreground">{m.voucher_credit_balance({ amount: formatNumber(result.creditBalance, locale) })}</span> : null}
        </div>
      </div> : null}
    </section>

    <section className="grid gap-3" aria-labelledby="voucher-history-title">
      <h2 id="voucher-history-title" className="m-0 text-sm font-semibold">{m.voucher_history_title()}</h2>
      {history.isPending ? <Skeleton className="h-16" /> : null}
      {history.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(history.error)} <Button variant="link" onClick={() => void history.refetch()}>{m.settings_retry()}</Button></p> : null}
      {history.data?.pages[0]?.items.length === 0 ? <div className="flex items-center gap-2 rounded-md bg-muted px-3 py-4 text-sm text-muted-foreground"><Clock3 aria-hidden="true" className="size-4" />{m.voucher_history_empty()}</div> : null}
      <ul className="m-0 grid list-none gap-1 p-0">
        {history.data?.pages.flatMap(page => page.items).map(item => <li key={item.id} className="flex min-w-0 items-center gap-3 rounded-md px-3 py-3 hover:bg-accent">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            {item.rewardType === 'membership' ? <BadgeCheck aria-hidden="true" className="size-4" /> : <Coins aria-hidden="true" className="size-4" />}
          </span>
          <span className="grid min-w-0 flex-1 gap-1">
            <span className="truncate text-sm font-medium">
              {item.rewardType === 'membership'
                ? m.voucher_membership_reward({ tier: item.tierName ?? '', days: formatNumber(item.membershipDays ?? 0, locale) })
                : m.voucher_credit_reward({ amount: formatNumber(item.creditAmount ?? 0, locale) })}
            </span>
            <span className="truncate font-mono text-xs text-muted-foreground">{item.maskedCode}</span>
          </span>
          <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">{formatDateTime(item.redeemedAt, locale)}</span>
        </li>)}
      </ul>
      {history.hasNextPage ? <Button variant="ghost" className="justify-self-start" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
        {history.isFetchingNextPage ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Gift aria-hidden="true" />}{m.voucher_load_more()}
      </Button> : null}
    </section>
  </AccountPageShell>
}
