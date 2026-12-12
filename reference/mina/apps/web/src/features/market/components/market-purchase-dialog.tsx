import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { MarketListingDetail } from '@mina/contracts/modules/market'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { creditTopUpKeys, getCreditTopUpCatalog } from '../../account/api/credit-top-up.client'
import { CreditTopUpDialog } from '../../account/components/billing/credit-top-up-dialog'
import { purchaseMarketListing } from '../api/market.client'
import { marketKeys } from '../api/market-keys'
import { formatCredits, kindLabel, localeLabel, priceLabel } from '../domain/market-format'
import { screenwritingKeys } from '../../screenwriting/api/keys'
import { promptPackageKeys } from '../../agent-settings/hooks/use-prompt-packages'

/**
 * Confirms a purchase with the numbers that matter: price, balance now, balance after. With too
 * few credits the main action becomes a top-up, which returns here once paid.
 */
export function MarketPurchaseDialog({ listing, open, onClose }: { listing: MarketListingDetail; open: boolean; onClose(): void }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const [topUp, setTopUp] = useState(false)
  const catalog = useQuery({ queryKey: creditTopUpKeys.catalog(), queryFn: getCreditTopUpCatalog, enabled: open && listing.price > 0 })
  const balance = catalog.data?.balance ?? 0
  const short = listing.price > 0 && Boolean(catalog.data) && balance < listing.price
  const buy = useMutation({
    mutationFn: () => purchaseMarketListing(listing.id, listing.price),
    onSuccess: async () => {
      toast.success(listing.price ? m.market_purchase_done() : m.market_claim_done())
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: marketKeys.listings() }),
        queryClient.invalidateQueries({ queryKey: marketKeys.purchases() }),
        queryClient.invalidateQueries({ queryKey: creditTopUpKeys.catalog() }),
        queryClient.invalidateQueries({
          queryKey: listing.kind === 'script' ? screenwritingKeys.playbooks() : promptPackageKeys.list(),
        }),
      ])
      onClose()
    },
    onError: async error => {
      // The price changed meanwhile: reload so the reader sees and confirms the new one.
      await queryClient.invalidateQueries({ queryKey: marketKeys.detail(listing.id) })
      toast.error(getErrorMessage(error))
    },
  })
  return <>
    <Dialog open={open && !topUp} onOpenChange={value => { if (!value && !buy.isPending) onClose() }}>
      <DialogContent closeLabel={m.market_close()} className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{listing.price ? m.market_purchase_title() : m.market_claim_title()}</DialogTitle>
          <DialogDescription>{listing.title}</DialogDescription>
        </DialogHeader>
        <dl className="m-0 grid gap-2 text-sm">
          <Row label={m.market_purchase_kind()} value={`${kindLabel(listing.kind, m)} · ${localeLabel(listing.locale, m)}`} />
          <Row label={m.market_purchase_price()} value={priceLabel(listing.price, locale, m)} strong />
          {listing.price > 0 ? <>
            <Row label={m.market_purchase_balance()} value={catalog.data ? formatCredits(balance, locale) : '…'} />
            <Row label={m.market_purchase_after()} value={catalog.data ? formatCredits(Math.max(0, balance - listing.price), locale) : '…'} />
          </> : null}
        </dl>
        <p className="m-0 rounded-md bg-muted px-3 py-2 text-xs leading-5 text-foreground-secondary">
          {listing.visibility === 'hidden' ? m.market_purchase_hidden_note() : m.market_purchase_public_note()}
          {' '}{m.market_purchase_language_note({ language: localeLabel(listing.locale, m) })}
        </p>
        {listing.membershipRequired ? <p className="m-0 text-xs leading-5 text-warning">{m.market_membership_required_note()}</p> : null}
        <DialogFooter>
          {short
            ? <Button onClick={() => setTopUp(true)}>{m.market_purchase_top_up()}</Button>
            : <Button disabled={buy.isPending || (listing.price > 0 && !catalog.data)} onClick={() => buy.mutate()}>
                {buy.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
                {listing.price ? m.market_purchase_confirm({ price: priceLabel(listing.price, locale, m) }) : m.market_claim_confirm()}
              </Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <CreditTopUpDialog open={open && topUp} onClose={() => setTopUp(false)} onPaid={() => setTopUp(false)} />
  </>
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return <div className="flex items-baseline justify-between gap-3">
    <dt className="text-muted-foreground">{label}</dt>
    <dd className={strong ? 'm-0 font-semibold tabular-nums' : 'm-0 tabular-nums'}>{value}</dd>
  </div>
}
