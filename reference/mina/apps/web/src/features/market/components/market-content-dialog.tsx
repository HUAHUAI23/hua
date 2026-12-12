import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { MarketContent } from '@mina/contracts/modules/market'
import { useNavigate } from '@tanstack/react-router'
import { Copy, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { forkMarketPurchase, getMarketContent } from '../api/market.client'
import { marketKeys } from '../api/market-keys'
import { chainLabel } from '../domain/market-format'
import { screenwritingKeys } from '../../screenwriting/api/keys'
import { promptPackageKeys } from '../../agent-settings/hooks/use-prompt-packages'

/**
 * A public package's prompts, read-only. A buyer can copy it into a personal package to change it;
 * the copy records where it came from.
 */
export function MarketContentDialog({ listing, open, onClose }: { listing: { id: string; title: string; purchaseId?: string | undefined }; open: boolean; onClose(): void }) {
  const { messages: m } = useI18n()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const content = useQuery({ queryKey: marketKeys.content(listing.id), queryFn: () => getMarketContent(listing.id), enabled: open })
  const [name, setName] = useState('')
  const fork = useMutation({
    mutationFn: () => forkMarketPurchase(listing.purchaseId!, (name.trim() || m.market_fork_default_name({ title: listing.title })).slice(0, 120)),
    onSuccess: async result => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: marketKeys.purchases() }),
        queryClient.invalidateQueries({
          queryKey: result.kind === 'script' ? screenwritingKeys.playbooks() : promptPackageKeys.list(),
        }),
      ])
      toast.success(m.market_fork_done())
      onClose()
      void navigate({ to: result.kind === 'script' ? '/script/methods' : '/account/agent' })
    },
    onError: error => toast.error(getErrorMessage(error)),
  })
  return <Dialog open={open} onOpenChange={value => { if (!value) onClose() }}>
    <DialogContent closeLabel={m.market_close()} className="flex max-h-[calc(100dvh-2rem)] w-[min(760px,calc(100vw-2rem))] max-w-none flex-col sm:max-w-none">
      <DialogHeader>
        <DialogTitle>{m.market_content_title()}</DialogTitle>
        <DialogDescription>{listing.title}</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border">
        {content.isPending ? <div role="status" className="grid h-40 place-items-center"><Loader2 aria-hidden="true" className="size-4 animate-spin text-muted-foreground" /></div> : null}
        {content.isError ? <p role="alert" className="m-0 p-4 text-sm text-destructive">{getErrorMessage(content.error)}</p> : null}
        {content.data ? <ContentBody content={content.data} /> : null}
      </div>
      {listing.purchaseId ? <DialogFooter className="flex-row items-center gap-2">
        <Input aria-label={m.market_fork_name()} placeholder={m.market_fork_default_name({ title: listing.title })} value={name} onChange={event => setName(event.target.value)} className="h-8 flex-1" />
        <Button disabled={fork.isPending} onClick={() => fork.mutate()}>
          {fork.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Copy aria-hidden="true" />}{m.market_fork()}
        </Button>
      </DialogFooter> : null}
    </DialogContent>
  </Dialog>
}

function ContentBody({ content }: { content: MarketContent }) {
  const { messages: m } = useI18n()
  if (content.kind === 'studio') {
    return <div className="divide-y divide-border">
      {Object.entries(content.studio.chains).map(([chainKey, modules]) => <section key={chainKey} className="grid gap-3 p-4">
        <h3 className="m-0 text-sm font-semibold">{chainLabel(chainKey, m)}</h3>
        {modules.map((module, index) => <article key={index} className="grid gap-1">
          <span className="text-xs font-medium text-foreground-secondary">{module.name}{module.isEnabled ? '' : ` · ${m.market_content_disabled()}`}</span>
          <pre className="m-0 rounded-md bg-muted p-3 font-sans text-caption leading-6 whitespace-pre-wrap">{module.content}</pre>
        </article>)}
      </section>)}
    </div>
  }
  return <div className="divide-y divide-border">
    {content.script.stages.map(stage => <section key={stage.stage} className="grid gap-2 p-4">
      <h3 className="m-0 text-sm font-semibold">{m.market_content_stage({ stage: stage.stage, title: stage.title ?? '' })}</h3>
      {stage.instruction ? <pre className="m-0 rounded-md bg-muted p-3 font-sans text-caption leading-6 whitespace-pre-wrap">{stage.instruction}</pre> : null}
      {stage.steps.filter(step => step.instruction).map(step => <pre key={step.no} className="m-0 rounded-md border border-border p-3 font-sans text-caption leading-6 whitespace-pre-wrap">{step.instruction}</pre>)}
    </section>)}
    {content.script.modules.length ? <section className="grid gap-3 p-4">
      <h3 className="m-0 text-sm font-semibold">{m.market_content_modules()}</h3>
      {content.script.modules.map(module => <article key={module.key} className="grid gap-1">
        <span className="text-xs font-medium text-foreground-secondary">{module.name}</span>
        <pre className="m-0 rounded-md bg-muted p-3 font-sans text-caption leading-6 whitespace-pre-wrap">{module.body}</pre>
      </article>)}
    </section> : null}
  </div>
}
