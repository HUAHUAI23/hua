import * as uiMessages from '@mina/i18n/messages'
import type { StoryAssetType } from '@mina/contracts/modules/story-assets'
import type { StoryAssetMergeProposal } from '@mina/contracts/modules/story-assets'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { cn } from '@mina/ui/lib/utils'
import { useId, useState } from 'react'

import { useI18n, useMessages } from '../../app/i18n-provider'

export interface RunConfirmationCardProps {
  affected?: ReadonlyArray<{ handEdited?: boolean; identityKey: string; label?: string | undefined; summary?: string | undefined; reason: string }>
  assetMerges?: ReadonlyArray<StoryAssetMergeProposal>
  estimatedModelCalls: number
  imagelessAssets: ReadonlyArray<{ assetType: StoryAssetType; name: string; refKey: string }>
  onConfirm(targetIds?: string[]): void
  selectTargets?: boolean | undefined
  onGoToAssets?: (() => void) | undefined
  pending?: boolean
  submitted?: boolean
  staleAfterRun: number
  title: string
}

/** Shared cost/impact confirmation used by static preflight and revise diagnosis. */
export function RunConfirmationCard({
  affected = [],
  assetMerges = [],
  estimatedModelCalls,
  imagelessAssets,
  onConfirm,
  selectTargets = false,
  onGoToAssets,
  pending = false,
  submitted = false,
  staleAfterRun,
  title,
}: RunConfirmationCardProps) {
  const m = useMessages()
  const { locale } = useI18n()
  const zh = locale === 'zh-Hans'
  const checkboxId = useId()
  const [selected, setSelected] = useState<string[]>([])
  const selectedIds = affected.filter(item => selected.includes(item.identityKey)).map(item => item.identityKey)
  const allSelected = affected.length > 0 && selectedIds.length === affected.length
  const sharedReason = selectTargets && affected.length > 0 && affected.every(item => item.reason === affected[0]?.reason)
    ? affected[0]?.reason : undefined
  const Row = selectTargets ? 'label' : 'div'
  return (
    <section className={cn('grid w-full min-w-0 text-xs', selectTargets ? 'gap-2' : 'gap-2 rounded-md border border-border bg-surface-container-low p-3')}>
      <header className={cn('flex min-w-0 items-center justify-between gap-2', selectTargets && 'border-b border-border pb-2')}>
        <span className="font-medium text-foreground-secondary">{title}</span>
        {selectTargets ? <span className="shrink-0 text-micro tabular-nums text-foreground-quaternary">{uiMessages.ui_selected({ value1: selectedIds.length, value2: affected.length }, { locale: zh ? "zh-Hans" : "en" })}</span> : null}
      </header>
      {selectTargets ? <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 text-micro leading-5 text-foreground-quaternary">{sharedReason || (uiMessages.ui_select_the_shots_to_revise({}, { locale: zh ? "zh-Hans" : "en" }))}</span>
        <Button className="shrink-0 text-foreground-tertiary" variant="ghost" size="xs" disabled={pending || submitted || !affected.length}
          onClick={() => setSelected(allSelected ? [] : affected.map(item => item.identityKey))}>
          {allSelected ? (uiMessages.ui_clear_all({}, { locale: zh ? "zh-Hans" : "en" })) : (uiMessages.series_studio_shot_select_all({}, { locale: zh ? "zh-Hans" : "en" }))}
        </Button>
      </div> : null}
      {affected.length > 0 ? (
        <ul className={cn('grid max-h-72 min-w-0 overflow-y-auto overscroll-contain text-muted-foreground', selectTargets ? 'gap-0.5' : 'gap-1')}>
          {affected.map((item, index) => (
            <li className="min-w-0" key={item.identityKey}>
              <Row className={cn('flex min-w-0 items-start gap-2.5', selectTargets && 'cursor-pointer rounded-md px-2 py-2.5 transition-colors hover:bg-accent has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
                selectTargets && selectedIds.includes(item.identityKey) && 'bg-surface-container-low', (pending || submitted) && selectTargets && 'cursor-default opacity-60')}
                {...(selectTargets ? { htmlFor: `${checkboxId}-${index}` } : {})}>
              {selectTargets ? <Checkbox className="mt-0.5" id={`${checkboxId}-${index}`} aria-label={item.label ?? item.reason} checked={selectedIds.includes(item.identityKey)} disabled={pending || submitted}
                onCheckedChange={checked => setSelected(ids => checked === true ? [...new Set([...ids, item.identityKey])] : ids.filter(id => id !== item.identityKey))} /> : null}
              <span className="min-w-0 flex-1 break-words">
                {item.label ? <span className="block font-medium text-foreground-secondary">{item.label}</span> : null}
                {item.summary ? <span className={cn('mt-1 block leading-5 text-foreground-quaternary', selectTargets ? 'line-clamp-1' : 'line-clamp-2')}>{item.summary}</span> : null}
                {!sharedReason ? item.reason : null}
                {item.handEdited ? (
                  <span className="text-warning-foreground"> · {m.workflow_canvas_run_confirmation_hand_edited()}</span>
                ) : null}
              </span>
              </Row>
            </li>
          ))}
        </ul>
      ) : null}
      {assetMerges.length > 0 ? (
        <ul className="grid gap-2 rounded-sm border border-warning/30 bg-warning/10 p-2 text-muted-foreground">
          {assetMerges.map((merge) => (
            <li className="grid gap-1" key={`${merge.sourceRefKey}:${merge.targetRefKey}`}>
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="min-w-0 truncate font-medium text-foreground">{merge.sourceName}</span>
                <code className="shrink-0 font-mono text-micro">@{merge.sourceRefKey}</code>
                <span aria-hidden="true">→</span>
                <span className="min-w-0 truncate font-medium text-foreground">{merge.targetName}</span>
                <code className="shrink-0 font-mono text-micro">@{merge.targetRefKey}</code>
              </div>
              <span>{m.workflow_canvas_run_confirmation_merge_reason({ reason: merge.reason })}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {imagelessAssets.length > 0 ? (
        <ul className="grid gap-1 rounded-sm bg-muted p-2 text-muted-foreground">
          {imagelessAssets.map((asset) => (
            <li key={asset.refKey}>{asset.name} · {asset.refKey}</li>
          ))}
        </ul>
      ) : null}
      {!selectTargets || staleAfterRun > 0 ? <div className="flex flex-wrap gap-x-3 gap-y-1 text-micro text-foreground-quaternary">
        {!selectTargets ? <span>{m.workflow_canvas_run_confirmation_calls({ count: estimatedModelCalls })}</span> : null}
        {staleAfterRun > 0 ? (
          <span>{m.workflow_canvas_run_confirmation_stale({ count: staleAfterRun })}</span>
        ) : null}
      </div> : null}
      <div className={cn('flex flex-wrap items-center gap-2', selectTargets && 'justify-between border-t border-border pt-2')}>
        {selectTargets ? <span className="text-micro text-foreground-quaternary">{selectedIds.length > 0 ? m.workflow_canvas_run_confirmation_calls({ count: selectedIds.length + 1 }) : (uiMessages.ui_multiple_selection({}, { locale: zh ? "zh-Hans" : "en" }))}</span> : null}
        {onGoToAssets ? (
          <Button onClick={onGoToAssets} size="xs" type="button" variant="outline">
            {m.series_studio_preflight_go_assets()}
          </Button>
        ) : null}
        <Button disabled={pending || submitted || (selectTargets && selectedIds.length === 0)} onClick={() => onConfirm(selectTargets ? selectedIds : undefined)} size="xs" type="button">
          {submitted ? (uiMessages.ui_submitted({}, { locale })) : pending
            ? m.workflow_canvas_run_confirmation_running()
            : selectTargets ? (uiMessages.ui_revise_selected_shots({}, { locale: zh ? "zh-Hans" : "en" })) : assetMerges.length > 0
              ? m.workflow_canvas_run_confirmation_merge_continue()
              : m.workflow_canvas_run_confirmation_continue()}
        </Button>
      </div>
    </section>
  )
}
