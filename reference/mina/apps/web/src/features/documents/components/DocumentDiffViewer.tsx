import * as uiMessages from '@mina/i18n/messages'
/**
 * Read-only, format-aware source review for document versions and AI proposals.
 * Shared by every workbench that reviews a versioned document; it reads the
 * neutral diff contract, so a caller that knows its format only adds
 * `hunk.semantic` labels on top. Every interaction keeps the server hunk id intact.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  ChevronUp,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  ListTree,
  Rows3,
  Undo2,
} from 'lucide-react'
import type {
  DocumentDiff,
  DocumentProposalDecision,
} from '@mina/contracts/modules/diff/document'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Button } from '@mina/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import {
  alignDiffPresentationLines,
  buildDiffContextSegments,
  contextWindowItems,
  diffPresentationLines,
  inlineDiffRanges,
  type DiffAlignedRow,
  type DiffContextSegment,
} from '../domain/document-diff-presentation'
import {
  SplitDiffSourceBlock,
  UnifiedDiffSourceBlock,
  type UnifiedDiffSourceRow,
} from './DocumentDiffSourceLines'

interface DiffHunkSelection {
  ids: readonly string[]
  disabled?: boolean
  onToggle(hunkId: string): void
  label(number: number): string
  selectedLabel: string
}

interface DocumentDiffViewerProps {
  selection?: DiffHunkSelection
  onRevert?(hunkId: string): void
  revertDisabled?: boolean
  afterContent?: string
  beforeContent?: string
  decisions?: Record<string, DocumentProposalDecision>
  diff: DocumentDiff
  focusHunkId?: string
  onDecision?(hunkId: string, decision: DocumentProposalDecision): void
  decisionLabels?: { accept: string; accepted: string; reject: string; rejected: string }
}

type DiffLayout = 'unified' | 'split'

const copyFor = (locale: string) => ({
    accept: uiMessages.node_form_ai_accept({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), accepted: uiMessages.ui_accepted({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), after: uiMessages.node_form_ai_after({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), before: uiMessages.node_form_ai_before({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), change: uiMessages.ui_change({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    changes: (count: number) => uiMessages.ui_changes({ value1: count }, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), collapseContext: uiMessages.ui_collapse_context({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    deleted: (count: number) => uiMessages.ui_deleted_lines({ value1: count }, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), empty: uiMessages.ui_there_are_no_text_changes_between_these_versions({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    expandAllContext: uiMessages.ui_expand_context({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), expandLines: (count: number) => uiMessages.ui_expand_context_lines({ value1: count }, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    inserted: (count: number) => uiMessages.ui_added_lines({ value1: count }, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), large: uiMessages.ui_this_diff_is_too_large_to_render_safely({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    kind: (kind: DocumentDiff['hunks'][number]['kind']) => kind === 'insert' ? uiMessages.ui_addition({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }) : kind === 'delete' ? uiMessages.ui_deletion({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }) : uiMessages.ui_replacement({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    layout: uiMessages.ui_diff_layout({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), mobileSplit: uiMessages.ui_split_view_is_available_in_a_wider_window({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), navigator: uiMessages.ui_change_navigation({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), next: uiMessages.ui_next_change({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    openNavigator: uiMessages.ui_browse_all_changes({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    pending: uiMessages.node_form_ai_state_pending({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), position: (index: number, total: number) => uiMessages.ui_of({ value1: index, value2: total }, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    previous: uiMessages.ui_previous_change({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), reject: uiMessages.ui_reject({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), rejected: uiMessages.script_workbench_rejected({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }), split: uiMessages.ui_split({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }),
    unified: uiMessages.ui_unified({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" })
})

type DiffCopy = { [K in keyof ReturnType<typeof copyFor>]: ReturnType<typeof copyFor>[K] extends string ? string : ReturnType<typeof copyFor>[K] }

const decisionLabel = (
  decision: DocumentProposalDecision,
  copy: DiffCopy,
): string => decision === 'accepted' ? copy.accepted : decision === 'rejected' ? copy.rejected : copy.pending

const hunkPreview = (hunk: DocumentDiff['hunks'][number]): string => {
  const value = (hunk.afterText || hunk.beforeText).replace(/\s+/g, ' ').trim()
  return value.length > 96 ? `${value.slice(0, 96)}…` : value
}

function DiffChangeNavigator({
  activeIndex,
  copy,
  decisions,
  diff,
  hasDecisionState,
  selection,
  onJump,
}: {
  activeIndex: number
  copy: DiffCopy
  decisions?: Record<string, DocumentProposalDecision>
  diff: DocumentDiff
  hasDecisionState: boolean
  selection?: DiffHunkSelection
  onJump(index: number): void
}) {
  const [open, setOpen] = useState(false)
  return (
    <div aria-label={copy.navigator} className="flex items-center rounded-md bg-muted p-0.5" role="group">
      <Button
        aria-label={copy.previous}
        disabled={activeIndex === 0}
        onClick={() => onJump(activeIndex - 1)}
        size="icon-sm"
        title={copy.previous}
        variant="ghost"
      >
        <ChevronUp aria-hidden="true" />
      </Button>
      <Popover modal onOpenChange={setOpen} open={open}>
        <PopoverTrigger
          aria-label={copy.openNavigator}
          className="inline-flex h-7 items-center justify-center gap-1.5 rounded-sm px-2 font-medium tabular-nums text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft) data-[state=open]:bg-background [&_svg]:size-4"
          type="button"
        >
          <ListTree aria-hidden="true" />
          {copy.position(activeIndex + 1, diff.hunks.length)}
          <ChevronDown aria-hidden="true" className="text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent
          align="end"
          className="max-h-[var(--radix-popover-content-available-height)] w-80 max-w-[calc(100vw_-_2rem)] gap-0 overflow-hidden p-1.5 text-foreground"
          collisionPadding={12}
          side="bottom"
          sideOffset={6}
        >
          <div className="flex h-8 items-center justify-between px-2 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{copy.navigator}</span>
            <span className="tabular-nums">{copy.changes(diff.hunks.length)}</span>
          </div>
          <nav aria-label={copy.openNavigator} className="min-h-0 max-h-[min(26rem,56dvh)] overflow-y-auto overscroll-contain pr-0.5">
            <div className="grid gap-0.5">
              {diff.hunks.map((hunk, index) => {
                const decision = decisions?.[hunk.id] ?? 'pending'
                const preview = hunkPreview(hunk)
                return (
                  <div key={`navigator-${hunk.id}`} className="flex min-w-0 items-start gap-1">
                  {selection ? <div className="py-3 pl-2"><Checkbox aria-label={selection.label(index + 1)} checked={selection.ids.includes(hunk.id)} disabled={selection.disabled} onCheckedChange={() => selection.onToggle(hunk.id)} /></div> : null}
                  <button
                    aria-current={activeIndex === index ? 'location' : undefined}
                    className={cn(
                      'grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2 rounded-sm px-2 py-2 text-left transition-colors hover:bg-accent focus-visible:bg-accent focus-visible:outline-none',
                      activeIndex === index && 'bg-accent',
                    )}
                    key={`navigator-${hunk.id}`}
                    onClick={() => {
                      onJump(index)
                      setOpen(false)
                    }}
                    type="button"
                  >
                    <span className={cn(
                      'mt-0.5 rounded-sm px-1.5 py-0.5 text-micro font-medium',
                      hunk.kind === 'insert' && 'bg-success/10 text-success',
                      hunk.kind === 'delete' && 'bg-destructive/10 text-destructive',
                      hunk.kind === 'replace' && 'bg-primary/10 text-primary',
                    )}>
                      {copy.kind(hunk.kind)}
                    </span>
                    <span className="grid min-w-0 gap-0.5">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-caption font-medium">
                          {hunk.semantic?.label ?? copy.position(index + 1, diff.hunks.length)}
                        </span>
                        {hasDecisionState ? (
                          <span className="flex-none text-micro text-muted-foreground">{decisionLabel(decision, copy)}</span>
                        ) : null}
                      </span>
                      {preview ? <span className="line-clamp-2 text-xs leading-4 text-muted-foreground">{preview}</span> : null}
                    </span>
                    <span className="mt-0.5 font-mono text-micro tabular-nums text-foreground-quaternary">
                      −{hunk.beforeStartLine} / +{hunk.afterStartLine}
                    </span>
                  </button>
                  </div>
                )
              })}
            </div>
          </nav>
        </PopoverContent>
      </Popover>
      <Button
        aria-label={copy.next}
        disabled={activeIndex >= diff.hunks.length - 1}
        onClick={() => onJump(activeIndex + 1)}
        size="icon-sm"
        title={copy.next}
        variant="ghost"
      >
        <ChevronDown aria-hidden="true" />
      </Button>
    </div>
  )
}

const alignedContextRows = (
  segment: DiffContextSegment,
  start: number,
  end: number,
): DiffAlignedRow[] => Array.from({ length: end - start }, (_, relativeIndex) => {
  const index = start + relativeIndex
  return {
    ...(segment.afterLines[index] ? { after: segment.afterLines[index] } : {}),
    ...(segment.beforeLines[index] ? { before: segment.beforeLines[index] } : {}),
  }
})

const unifiedContextRows = (rows: DiffAlignedRow[]): UnifiedDiffSourceRow[] => rows.map((row) => ({
  ...(row.after ? { afterNumber: row.after.number } : {}),
  ...(row.before ? { beforeNumber: row.before.number } : {}),
  text: row.after?.text ?? row.before?.text ?? '',
}))

function useWideDiffLayout(): boolean {
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const query = window.matchMedia('(min-width: 768px)')
    const update = () => setWide(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return wide
}

function DiffContextView({
  copy,
  expandedLines,
  layout,
  onExpand,
  segment,
}: {
  copy: DiffCopy
  expandedLines?: number
  layout: DiffLayout
  onExpand(): void
  segment: DiffContextSegment
}) {
  const totalLines = Math.max(segment.beforeLines.length, segment.afterLines.length)
  const items = contextWindowItems({
    ...(expandedLines !== undefined ? { expandedLines } : {}),
    position: segment.position,
    totalLines,
  })
  if (totalLines === 0) return null
  return (
    <div className="overflow-hidden border-x border-border bg-background first:rounded-t-md first:border-t last:rounded-b-md last:border-b">
      {items.map((item) => {
        if (item.type === 'gap') {
          const nextCount = Math.min(200, item.count)
          return (
            <button
              aria-label={copy.expandLines(nextCount)}
              className="flex min-h-8 w-full items-center justify-center gap-2 border-y border-border/60 bg-muted/70 px-3 font-sans text-xs font-medium text-primary hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
              key={`gap-${item.start}-${item.end}`}
              onClick={onExpand}
              type="button"
            >
              <ChevronsUpDown aria-hidden="true" className="size-3.5" />
              {copy.expandLines(nextCount)}
              <span className="text-muted-foreground">({item.count})</span>
            </button>
          )
        }
        const rows = alignedContextRows(segment, item.start, item.end)
        return layout === 'split' ? (
          <SplitDiffSourceBlock
            afterAriaLabel={copy.after}
            beforeAriaLabel={copy.before}
            context
            key={`lines-${item.start}-${item.end}`}
            rows={rows}
          />
        ) : (
          <UnifiedDiffSourceBlock
            ariaLabel={`${copy.before} / ${copy.after}`}
            key={`lines-${item.start}-${item.end}`}
            rows={unifiedContextRows(rows)}
            sign=""
            tone="context"
          />
        )
      })}
    </div>
  )
}

export function DocumentDiffViewer({
  afterContent,
  beforeContent,
  decisions,
  diff,
  focusHunkId,
  onDecision,
  decisionLabels,
  onRevert,
  revertDisabled,
  selection,
}: DocumentDiffViewerProps) {
  const { locale } = useI18n()
  const copy = { ...copyFor(locale), ...decisionLabels }
  const refs = useRef(new Map<string, HTMLElement>())
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const wide = useWideDiffLayout()
  const [preferredLayout, setPreferredLayout] = useState<DiffLayout>('split')
  const layout = wide ? preferredLayout : 'unified'
  const initialIndex = Math.max(0, diff.hunks.findIndex((hunk) => hunk.id === focusHunkId))
  const [activeIndex, setActiveIndex] = useState(initialIndex)
  const [expandedContexts, setExpandedContexts] = useState<Record<string, number>>({})
  const active = diff.hunks[activeIndex]
  const hasDecisionState = decisions !== undefined || onDecision !== undefined
  const contexts = useMemo(
    () => beforeContent !== undefined && afterContent !== undefined
      ? buildDiffContextSegments(diff, beforeContent, afterContent)
      : [],
    [afterContent, beforeContent, diff],
  )
  const hasHiddenContext = contexts.some((segment) => {
    const total = Math.max(segment.beforeLines.length, segment.afterLines.length)
    return contextWindowItems({ position: segment.position, totalLines: total }).some((item) => item.type === 'gap')
  })

  const jump = useCallback((index: number) => {
    const bounded = Math.max(0, Math.min(diff.hunks.length - 1, index))
    setActiveIndex(bounded)
    const hunk = diff.hunks[bounded]
    const target = hunk ? refs.current.get(hunk.id) : undefined
    const container = scrollRef.current
    if (!target || !container) return
    const targetRect = target.getBoundingClientRect()
    const containerRect = container.getBoundingClientRect()
    const top = container.scrollTop + targetRect.top - containerRect.top - 12
    container.scrollTo({ behavior: 'smooth', top: Math.max(0, top) })
  }, [diff.hunks])

  useEffect(() => {
    if (!focusHunkId) return
    const index = diff.hunks.findIndex((hunk) => hunk.id === focusHunkId)
    if (index >= 0) window.requestAnimationFrame(() => jump(index))
  }, [focusHunkId, diff.hunks, jump])

  useEffect(() => {
    setActiveIndex((current) => Math.min(current, Math.max(0, diff.hunks.length - 1)))
    setExpandedContexts({})
  }, [diff.fromVersion, diff.toVersion, diff.hunks.length])

  const expandContext = (segment: DiffContextSegment) => {
    const total = Math.max(segment.beforeLines.length, segment.afterLines.length)
    setExpandedContexts((current) => ({
      ...current,
      [segment.id]: Math.min(total, (current[segment.id] ?? 0) + 200),
    }))
  }
  const expandAllContext = () => {
    setExpandedContexts(Object.fromEntries(contexts.map((segment) => [
      segment.id,
      Math.min(200, Math.max(segment.beforeLines.length, segment.afterLines.length)),
    ])))
  }

  if (diff.limited) {
    return <div className="grid flex-1 place-items-center p-8 text-sm text-muted-foreground">{copy.large}</div>
  }
  if (diff.hunks.length === 0) {
    return <div className="grid flex-1 place-items-center p-8 text-sm text-muted-foreground">{copy.empty}</div>
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-none flex-wrap items-center gap-2 border-b border-border px-3 py-2 text-xs text-muted-foreground">
        <span className="rounded-sm bg-success/10 px-1.5 py-0.5 font-semibold text-success">+{diff.stats.addedLines}</span>
        <span className="rounded-sm bg-destructive/10 px-1.5 py-0.5 font-semibold text-destructive">−{diff.stats.deletedLines}</span>
        <span>{copy.changes(diff.stats.hunkCount)}</span>
        <div aria-label={copy.layout} className="ml-auto flex items-center rounded-md bg-muted p-0.5" role="group">
          <Button aria-pressed={layout === 'unified'} className="aria-pressed:bg-background" onClick={() => setPreferredLayout('unified')} size="xs" title={copy.unified} variant="ghost">
            <Rows3 aria-hidden="true" /> {copy.unified}
          </Button>
          <Button aria-pressed={layout === 'split'} className="aria-pressed:bg-background" disabled={!wide} onClick={() => setPreferredLayout('split')} size="xs" title={wide ? copy.split : copy.mobileSplit} variant="ghost">
            <Columns2 aria-hidden="true" /> {copy.split}
          </Button>
        </div>
        {hasHiddenContext ? (
          Object.keys(expandedContexts).length > 0 ? (
            <Button onClick={() => setExpandedContexts({})} size="xs" variant="ghost">
              <ChevronsDownUp aria-hidden="true" /> {copy.collapseContext}
            </Button>
          ) : (
            <Button onClick={expandAllContext} size="xs" variant="ghost">
              <ChevronsUpDown aria-hidden="true" /> {copy.expandAllContext}
            </Button>
          )
        ) : null}
        <DiffChangeNavigator
          activeIndex={activeIndex}
          copy={copy}
          {...(decisions ? { decisions } : {})}
          diff={diff}
          hasDecisionState={hasDecisionState}
          {...(selection ? { selection } : {})}
          onJump={jump}
        />
      </div>
      {layout === 'split' ? (
        <div aria-hidden="true" className="grid flex-none grid-cols-2 border-b border-border bg-muted/55 font-sans text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <span className="border-r border-border px-4 py-1.5">{copy.before} · v{diff.fromVersion}</span>
          <span className="px-4 py-1.5">{copy.after} · v{diff.toVersion}</span>
        </div>
      ) : null}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-muted/30 p-3" ref={scrollRef}>
          <div className="mx-auto grid max-w-6xl gap-0 pb-8">
            {contexts[0] ? (
              <DiffContextView
                copy={copy}
                {...(expandedContexts[contexts[0].id] !== undefined ? { expandedLines: expandedContexts[contexts[0].id] } : {})}
                layout={layout}
                onExpand={() => expandContext(contexts[0]!)}
                segment={contexts[0]}
              />
            ) : null}
            {diff.hunks.map((hunk, index) => {
              const decision = decisions?.[hunk.id] ?? 'pending'
              const aligned = alignDiffPresentationLines(
                hunk.beforeText,
                hunk.beforeStartLine,
                hunk.afterText,
                hunk.afterStartLine,
              )
              const beforeLines = diffPresentationLines(hunk.beforeText, hunk.beforeStartLine)
              const afterLines = diffPresentationLines(hunk.afterText, hunk.afterStartLine)
              const followingContext = contexts[index + 1]
              return (
                <div className="grid gap-0" key={hunk.id}>
                  <section
                    aria-current={active?.id === hunk.id ? 'location' : undefined}
                    aria-label={`${copy.change} ${index + 1}: ${hunk.semantic?.label ?? copy.kind(hunk.kind)}`}
                    className={cn(
                      'my-2 overflow-hidden rounded-md border border-border bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)',
                      active?.id === hunk.id && 'border-primary/45 ring-2 ring-(--ring-soft)',
                      selection?.ids.includes(hunk.id) && 'border-primary/60',
                    )}
                    id={`document-change-${hunk.id}`}
                    onClick={() => setActiveIndex(index)}
                    onFocus={() => setActiveIndex(index)}
                    ref={(node) => {
                      if (node) refs.current.set(hunk.id, node)
                      else refs.current.delete(hunk.id)
                    }}
                    tabIndex={0}
                  >
                    <header className="flex min-h-9 flex-wrap items-center gap-2 border-b border-border bg-muted/65 px-3 py-1.5 font-sans text-xs text-muted-foreground">
                      {selection ? <label className="mr-auto flex cursor-pointer items-center gap-2 text-foreground">
                        <Checkbox aria-label={selection.label(index + 1)} checked={selection.ids.includes(hunk.id)} disabled={selection.disabled} onCheckedChange={() => selection.onToggle(hunk.id)} />
                        <span>{selection.label(index + 1)}</span>
                        {selection.ids.includes(hunk.id) ? <span className="rounded-sm bg-primary/10 px-1.5 py-0.5 text-micro text-primary">{selection.selectedLabel}</span> : null}
                      </label> : null}
                      <span className="font-mono tabular-nums">−{hunk.beforeStartLine} / +{hunk.afterStartLine}</span>
                      {hunk.semantic ? <span className="min-w-0 truncate font-medium text-foreground-secondary">{hunk.semantic.label ?? hunk.semantic.id}</span> : null}
                      {hasDecisionState ? (
                        <span className={cn(
                          'rounded-full px-2 py-0.5 text-[10px] font-semibold',
                          decision === 'accepted' && 'bg-success/12 text-success',
                          decision === 'rejected' && 'bg-destructive/12 text-destructive',
                          decision === 'pending' && 'bg-muted text-muted-foreground',
                        )}>{decisionLabel(decision, copy)}</span>
                      ) : null}
                      {onRevert ? <Button className="ml-auto" size="icon-sm" variant="ghost" disabled={revertDisabled}
                        aria-label={uiMessages.ui_undo_change({ value1: index + 1 }, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" })}
                        title={uiMessages.ui_undo_this_change({}, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" })}
                        onClick={event => { event.stopPropagation(); onRevert(hunk.id) }}><Undo2 aria-hidden="true" /></Button> : null}
                      {onDecision ? (
                        <div className="ml-auto flex gap-1">
                          <Button
                            aria-label={decisionLabels ? uiMessages.ui_change_2({ value1: copy.reject, value2: index + 1 }, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }) : undefined}
                            aria-pressed={decision === 'rejected'}
                            onClick={(event) => { event.stopPropagation(); onDecision(hunk.id, 'rejected') }}
                            size="xs"
                            variant={decision === 'rejected' ? 'secondary' : 'ghost'}
                          >{copy.reject}</Button>
                          <Button
                            aria-label={decisionLabels ? uiMessages.ui_change_2({ value1: copy.accept, value2: index + 1 }, { locale: locale.startsWith('zh') ? "zh-Hans" : "en" }) : undefined}
                            aria-pressed={decision === 'accepted'}
                            onClick={(event) => { event.stopPropagation(); onDecision(hunk.id, 'accepted') }}
                            size="xs"
                            variant={decision === 'accepted' ? 'default' : 'outline'}
                          >{copy.accept}</Button>
                        </div>
                      ) : null}
                    </header>
                    {layout === 'split' ? (
                      <SplitDiffSourceBlock
                        afterAriaLabel={copy.after}
                        afterRanges={inlineDiffRanges(hunk.tokens, 'after')}
                        beforeAriaLabel={copy.before}
                        beforeRanges={inlineDiffRanges(hunk.tokens, 'before')}
                        rows={aligned}
                      />
                    ) : (
                      <>
                        <UnifiedDiffSourceBlock
                          ariaLabel={copy.deleted(beforeLines.length)}
                          inlineRanges={inlineDiffRanges(hunk.tokens, 'before')}
                          rows={beforeLines.map((line) => ({ beforeNumber: line.number, text: line.text }))}
                          sign="−"
                          tone="delete"
                        />
                        <UnifiedDiffSourceBlock
                          ariaLabel={copy.inserted(afterLines.length)}
                          inlineRanges={inlineDiffRanges(hunk.tokens, 'after')}
                          rows={afterLines.map((line) => ({ afterNumber: line.number, text: line.text }))}
                          sign="+"
                          tone="insert"
                        />
                      </>
                    )}
                  </section>
                  {followingContext ? (
                    <DiffContextView
                      copy={copy}
                      {...(expandedContexts[followingContext.id] !== undefined ? { expandedLines: expandedContexts[followingContext.id] } : {})}
                      layout={layout}
                      onExpand={() => expandContext(followingContext)}
                      segment={followingContext}
                    />
                  ) : null}
                </div>
              )
            })}
          </div>
      </div>
    </div>
  )
}
