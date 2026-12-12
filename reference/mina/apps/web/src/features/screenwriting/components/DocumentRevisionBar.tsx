import { useState } from 'react'
import type { ScriptEpisode, ScriptRevisionDocumentState, ScriptStaleReference, ScriptDocumentSummary } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Item, ItemGroup } from '@mina/ui/components/item'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { scriptDocumentLabel } from '../domain/document-presentation'
import { useDocumentActions } from '../hooks/use-screenwriting'
import { NoticeLine, PrimaryAction, QuietAction } from './revision-ui'

interface DocumentRevisionBarProps {
  document: Pick<ScriptDocumentSummary, 'id' | 'scriptId' | 'docType' | 'episodeId' | 'title' | 'finalizedVersion' | 'autoAdoptedVersion'>
  /** The panel's latest saved version, which can be ahead of `document` right after an autosave. */
  currentVersion: number
  state: ScriptRevisionDocumentState | undefined
  dependents: readonly ScriptDocumentSummary[]
  episodes: readonly ScriptEpisode[]
  busy: boolean
  onViewChanges(): void
  onViewDraft(proposalId: string): void
  onViewUpstream(reference: ScriptStaleReference): void
  /** The adopted text states a different episode total than the script has (plan §2.4, both directions). */
  episodeCount?: { stated: number; total: number; onRevise(): void; onAppend(): Promise<unknown>; onOpenStructure(): void; onDismiss(): void } | undefined
}

/**
 * What separates the manuscript on screen from the one later stages read. Each
 * line states the situation and its consequence, then offers one ink decision;
 * everything else is quiet text.
 */
export function DocumentRevisionBar({ document, currentVersion, state, dependents, episodes, busy, onViewChanges, onViewDraft, onViewUpstream, episodeCount }: DocumentRevisionBarProps) {
  const m = useMessages()
  const actions = useDocumentActions(document.scriptId)
  const [error, setError] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [appending, setAppending] = useState(false)
  const pending = actions.adopt.isPending || actions.discard.isPending || actions.apply.isPending || actions.reject.isPending
    || actions.acknowledge.isPending || actions.revise.isPending || actions.markReviewed.isPending
  const disabled = busy || pending
  const fail = (failure: unknown) => setError(getErrorMessage(failure, m.script_workbench_action_failed()))
  const draft = state?.pendingRevision
  const stale = draft?.purpose === 'sync' ? [] : state?.stale ?? []
  // Auto-write adopted this version; it waits until the author has read it.
  const awaitingReview = Boolean(document.autoAdoptedVersion && document.autoAdoptedVersion === document.finalizedVersion)
  if (!draft && !state?.workingChanges && !stale.length && !episodeCount && !awaitingReview) return null

  const adopt = () => {
    setError(''); setConfirmOpen(false)
    actions.adopt.mutate({ documentId: document.id, expectedVersion: currentVersion }, { onError: fail })
  }
  const first = stale[0]
  const label = scriptDocumentLabel(m, document, episodes)

  return <div aria-live="polite">
    {draft ? <NoticeLine data-revision-row="draft" tone="draft"
      title={draft.purpose === 'sync' ? m.script_revision_sync_draft_title() : m.script_revision_amend_draft_title()}
      detail={draft.purpose === 'sync' ? m.script_revision_sync_draft_hint() : m.script_revision_amend_draft_hint()}>
      <QuietAction disabled={pending} onClick={() => onViewDraft(draft.proposalId)}>{m.script_revision_view_changes()}</QuietAction>
      <QuietAction disabled={disabled} onClick={() => { setError(''); actions.reject.mutate({ documentId: document.id, proposalId: draft.proposalId }, { onError: fail }) }}>{m.script_revision_reject()}</QuietAction>
      <PrimaryAction pending={actions.apply.isPending} disabled={disabled}
        onClick={() => { setError(''); actions.apply.mutate({ documentId: document.id, proposalId: draft.proposalId, expectedCurrentVersion: currentVersion }, { onError: fail }) }}>
        {draft.purpose === 'sync' ? m.script_revision_accept_adopt() : m.script_revision_accept()}
      </PrimaryAction>
    </NoticeLine> : state?.workingChanges ? <NoticeLine data-revision-row="working" tone="draft"
      title={m.script_revision_working_title()} detail={m.script_revision_working_hint({ version: state.adoptedVersion ?? currentVersion })}>
      <QuietAction disabled={pending} onClick={onViewChanges}>{m.script_revision_view_changes()}</QuietAction>
      <QuietAction disabled={disabled} onClick={() => { setError(''); actions.discard.mutate({ documentId: document.id, expectedVersion: currentVersion }, { onError: fail }) }}>{m.script_revision_discard()}</QuietAction>
      {dependents.length ? <Popover open={confirmOpen} onOpenChange={setConfirmOpen}>
        <PopoverTrigger asChild><PrimaryAction pending={actions.adopt.isPending} disabled={disabled}>{m.script_revision_adopt()}</PrimaryAction></PopoverTrigger>
        <PopoverContent align="end" className="w-80 gap-0 p-0">
          <div className="grid gap-1.5 px-4 pt-4 pb-3">
            <p className="m-0 text-sm font-medium">{m.script_revision_adopt_title()}</p>
            <p className="m-0 text-xs leading-5 text-muted-foreground">{m.script_revision_adopt_body({ title: label, version: currentVersion })}
              {' '}{m.script_revision_adopt_dependents({ count: dependents.length })}</p>
          </div>
          {/* One guide line beside the list, not a box per row. */}
          <ItemGroup className="mx-4 mb-3 w-auto gap-0 border-l border-border pl-3" aria-label={m.script_revision_adopt_dependents({ count: dependents.length })}>
            {dependents.slice(0, 5).map(item => <Item key={item.id} role="listitem" size="xs" className="min-h-6 rounded-none border-0 p-0 text-xs text-foreground-secondary">
              <span className="min-w-0 truncate">{scriptDocumentLabel(m, item, episodes)}</span>
            </Item>)}
            {dependents.length > 5 ? <Item role="listitem" size="xs" className="min-h-6 rounded-none border-0 p-0 text-xs text-muted-foreground">
              {m.script_revision_adopt_more({ count: dependents.length - 5 })}</Item> : null}
          </ItemGroup>
          <div className="flex justify-end gap-1 border-t border-border px-3 py-2">
            <Button size="sm" variant="ghost" className="font-normal text-muted-foreground" onClick={() => setConfirmOpen(false)}>{m.script_revision_cancel()}</Button>
            <PrimaryAction disabled={disabled} onClick={adopt}>{m.script_revision_adopt_confirm()}</PrimaryAction>
          </div>
        </PopoverContent>
      </Popover> : <PrimaryAction pending={actions.adopt.isPending} disabled={disabled} onClick={adopt}>{m.script_revision_adopt()}</PrimaryAction>}
    </NoticeLine> : null}
    {awaitingReview && !draft && !state?.workingChanges ? <NoticeLine data-revision-row="review" tone="adopted"
      title={m.script_episode_state_review()} detail={m.script_review_detail({ version: document.finalizedVersion ?? currentVersion })}>
      <PrimaryAction pending={actions.markReviewed.isPending} disabled={disabled}
        onClick={() => { setError(''); actions.markReviewed.mutate({ documentId: document.id }, { onError: fail }) }}>{m.script_review_mark()}</PrimaryAction>
    </NoticeLine> : null}
    {first ? <NoticeLine data-revision-row="stale" tone="attention"
      title={stale.length === 1 ? m.script_revision_stale_one({ title: first.title, from: first.fromVersion, to: first.toVersion })
        : m.script_revision_stale_many({ title: first.title, count: stale.length - 1 })}
      detail={m.script_revision_stale_hint()}>
      <QuietAction disabled={pending} onClick={() => onViewUpstream(first)}>{m.script_revision_view_upstream()}</QuietAction>
      <QuietAction disabled={disabled} onClick={() => { setError(''); actions.acknowledge.mutate({ documentId: document.id }, { onError: fail }) }}>{m.script_revision_keep()}</QuietAction>
      <PrimaryAction pending={actions.revise.isPending} disabled={disabled || Boolean(draft) || Boolean(state?.workingChanges)}
        onClick={() => { setError(''); actions.revise.mutate({ documentId: document.id, purpose: 'sync', instruction: '' }, { onError: fail }) }}>{m.script_revision_sync()}</PrimaryAction>
    </NoticeLine> : null}
    {episodeCount ? <NoticeLine data-revision-row="episodes" tone="attention"
      title={m.script_revision_episodes_mismatch({ title: label, stated: episodeCount.stated, total: episodeCount.total })} detail={m.script_revision_episodes_hint()}>
      <QuietAction onClick={episodeCount.onDismiss}>{m.script_revision_episodes_keep()}</QuietAction>
      {episodeCount.stated > episodeCount.total ? <>
        <QuietAction disabled={disabled} onClick={episodeCount.onRevise}>{m.script_revision_episodes_revise({ total: episodeCount.total })}</QuietAction>
        <PrimaryAction pending={appending} disabled={disabled || appending} onClick={() => {
          setError(''); setAppending(true)
          void episodeCount.onAppend().catch(fail).finally(() => setAppending(false))
        }}>{m.script_episodes_append_confirm({ count: episodeCount.stated - episodeCount.total })}</PrimaryAction>
      </> : <>
        <QuietAction disabled={busy} onClick={episodeCount.onOpenStructure}>{m.script_revision_episodes_structure()}</QuietAction>
        <PrimaryAction disabled={disabled} onClick={episodeCount.onRevise}>{m.script_revision_episodes_revise({ total: episodeCount.total })}</PrimaryAction>
      </>}
    </NoticeLine> : null}
    {error ? <p role="alert" className="m-0 border-b border-border px-4 py-1.5 text-xs text-destructive">{error}</p> : null}
  </div>
}
