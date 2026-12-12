import { useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { ChatThread } from '@mina/contracts/modules/chat'
import type { MarketListingDetail, MarketTrial } from '@mina/contracts/modules/market'
import { useNavigate } from '@tanstack/react-router'
import { FlaskConical, Loader2 } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import type { AgentChatThreadController } from '../../workflow-canvas/agent-chat/api/use-agent-chat-thread'
import { AgentMessageCard } from '../../workflow-canvas/agent-chat/components/AgentMessageCard'
import type { AgentChatSurface } from '../../workflow-canvas/agent-chat/domain/chat-surface'
import { startMarketTrial } from '../api/market.client'
import { marketKeys } from '../api/market-keys'
import { chainLabel } from '../domain/market-format'

const segmentClassName = 'h-6 px-2 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'

/**
 * Trying a package. A studio package runs in a conversation right here, on the chains the seller
 * opened; a script package opens a trial script in the script workbench, limited to the opened
 * stages. Either way the trier's own allowance pays, and each turn counts against the trial.
 */
export function MarketTrialPanel({ listing }: { listing: MarketListingDetail }) {
  const { messages: m } = useI18n()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [trial, setTrial] = useState<MarketTrial>()
  const [used, setUsed] = useState(listing.trial.turnsUsed)
  const unlimited = listing.isSeller || listing.purchase?.status === 'active'
  const left = Math.max(0, listing.trial.turnLimit - used)
  const start = useMutation({
    mutationFn: () => startMarketTrial(listing.id),
    onSuccess: result => {
      if (result.kind === 'script' && result.scriptId) { void navigate({ to: '/script/$scriptId', params: { scriptId: result.scriptId } }); return }
      setTrial(result)
    },
  })
  const scope = listing.trialScope
  const scopeLabels = listing.kind === 'script'
    ? (scope.stages ?? []).map(stage => listing.coverage.stages?.find(item => item.stage === stage)?.title || m.market_stage_number({ stage }))
    : (scope.chains ?? []).map(chain => chainLabel(chain, m))

  if (!listing.trial.available) {
    return <aside className="grid content-start gap-2 rounded-md border border-border p-5">
      <h2 className="m-0 flex items-center gap-2 text-sm font-semibold"><FlaskConical aria-hidden="true" className="size-4 text-muted-foreground" />{m.market_trial_title()}</h2>
      <p className="m-0 text-xs leading-5 text-muted-foreground">{m.market_trial_unavailable()}</p>
    </aside>
  }

  if (trial?.threadId) return <StudioTrialChat listing={listing} trial={trial} left={unlimited ? undefined : left}
    onTurn={() => { setUsed(value => value + 1); void queryClient.invalidateQueries({ queryKey: marketKeys.detail(listing.id) }) }} />

  return <aside className="grid content-start overflow-hidden rounded-md border border-border bg-background">
    <div className="grid gap-4 p-5">
      <div className="flex items-center justify-between gap-3">
        <h2 className="m-0 flex items-center gap-2 text-sm font-semibold"><FlaskConical aria-hidden="true" className="size-4 text-muted-foreground" />{m.market_trial_title()}</h2>
        <span className="text-xs text-muted-foreground tabular-nums">{unlimited ? m.market_trial_unlimited() : m.market_trial_turns_left({ left, total: listing.trial.turnLimit })}</span>
      </div>
      <div className="grid gap-1.5">
        <span className="text-xs text-muted-foreground">{m.market_trial_scope()}</span>
        <div className="flex flex-wrap gap-1.5">
          {scopeLabels.map(label => <span key={label} className="inline-flex h-6 items-center rounded-md bg-muted px-2 text-xs text-foreground">{label}</span>)}
        </div>
      </div>
      {start.isError ? <p role="alert" className="m-0 text-xs text-destructive">{getErrorMessage(start.error)}</p> : null}
      <Button variant="outline" className="w-full" disabled={(!unlimited && left === 0) || start.isPending} onClick={() => start.mutate()}>
        {start.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
        {!unlimited && left === 0 ? m.market_trial_exhausted() : m.market_trial_start()}
      </Button>
    </div>
    <p className="m-0 border-t border-border bg-surface-container-low px-5 py-3 text-xs leading-5 text-muted-foreground">
      {listing.kind === 'script' ? m.market_trial_script_note() : m.market_trial_studio_note()}
      {listing.membershipRequired ? <span className="mt-1 block text-warning">{m.market_membership_required_note()}</span> : null}
    </p>
  </aside>
}

function StudioTrialChat({ listing, trial, left, onTurn }: { listing: MarketListingDetail; trial: MarketTrial; left: number | undefined; onTurn(): void }) {
  const { messages: m } = useI18n()
  const chains = (trial.scope.chains ?? []) as ChainKey[]
  const [chain, setChain] = useState<ChainKey | undefined>(chains[0])
  const controller = useMemo<AgentChatThreadController>(() => {
    const now = new Date().toISOString()
    const thread: ChatThread = { id: trial.threadId!, accountId: '', status: 'active', marketTrialListingId: listing.id, title: listing.title, createdAt: now, updatedAt: now }
    return {
      activeThread: thread, threads: [thread], error: null, hasMoreThreads: false, isCreating: false, isLoading: false, isLoadingMoreThreads: false,
      createThread: () => {}, createThreadAsync: async () => thread, loadMoreThreads: () => {}, renameThread: () => {}, retry: () => {}, selectThread: () => {},
    }
  }, [trial.threadId, listing.id, listing.title])
  const surface: AgentChatSurface = { kind: 'stage', attachments: 'none', showChainPicker: false, showThreadHistory: false }
  return <aside className="flex h-[36rem] min-h-0 flex-col overflow-hidden rounded-md border border-border bg-background shadow-floating max-lg:h-[32rem]">
    <AgentMessageCard
      controller={controller}
      surface={surface}
      closable={false}
      onClose={() => {}}
      title={m.market_trial_title()}
      fixedChainKey={chain}
      headerMeta={<span className="text-xs text-muted-foreground tabular-nums">{left === undefined ? m.market_trial_unlimited() : m.market_trial_turns_short({ left })}</span>}
      composerBefore={chains.length > 1 ? <ToggleGroup type="single" size="sm" aria-label={m.market_trial_chain()} value={chain ?? ''}
        onValueChange={value => { if (value) setChain(value as ChainKey) }} className="mx-3 mb-2 w-fit gap-0.5 rounded-md bg-muted p-0.5">
        {chains.map(value => <ToggleGroupItem key={value} value={value} className={segmentClassName}>{chainLabel(value, m)}</ToggleGroupItem>)}
      </ToggleGroup> : undefined}
      {...(left === 0 ? { composerDisabledText: m.market_trial_exhausted() } : {})}
      emptyState={<p className="m-0 px-4 text-center text-xs leading-5 text-muted-foreground">{m.market_trial_empty()}</p>}
      onSubmitted={onTurn}
    />
  </aside>
}
