import { MAX_SCRIPT_BATCH_EPISODES } from '@mina/contracts/modules/series/script-source'
import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { AlertCircle, BookOpenText, ClipboardPaste, FileText, FileUp, Loader2, Trash2, Undo2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@mina/ui/components/select'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { DurationField, formatDurationText } from '../../../../components/form/DurationField'
import { NumberStepper } from '../../../../components/form/NumberStepper'
import { useLargeTextField } from '../../../../components/form/use-large-text-field'
import { DocumentReadError, documentFileAccept, readDocumentFile } from '../../../../lib/document-text'
import { screenwritingKeys } from '../../../screenwriting/api/keys'
import { screenwritingClient } from '../../../screenwriting/api/screenwriting.client'
import { describeScriptSource, dropRestart, replaceWithRestart, type ScriptSourceNotice } from '../../domain/episode-restarts'
import { mergeBatchForward, sameSegments, splitScriptForBatches } from '../../domain/script-split'
import type { ScriptEpisodePlan } from '../../domain/stage-prompts'

export const MAX_SCRIPT_CHARS = 500_000
export const DEFAULT_EPISODE_SECONDS = 180
/** The lengths a short-drama batch is actually cut to. */
const EPISODE_PRESETS = [60, 90, 120, 180, 300]
const MIN_EPISODE_SECONDS = 15
const MAX_EPISODE_SECONDS = 120 * 60

export type ScriptImportMode = 'append' | 'replace'

export interface ManualScriptImportRequest {
  kind: 'manual'
  mode: ScriptImportMode
  plan: ScriptEpisodePlan
  /**
   * The paste, already cut into the batches it will be imported as.
   * One entry is the ordinary case; several mean the source was long
   * enough that normalizing it in one pass would degrade.
   */
  segments: readonly string[]
}

export interface WorkbenchScriptImportRequest {
  kind: 'script'
  episodeSeconds: number
  from: number
  note?: string
  scriptId: string
  to: number
}

export type ScriptImportRequest = ManualScriptImportRequest | WorkbenchScriptImportRequest

interface ScriptImportDialogProps {
  currentVersion?: number | undefined
  /** The episode length this project's last import used; the field opens on it. */
  defaultEpisodeSeconds?: number | undefined
  /** Opens on the script workbench source with this script chosen; the range is all that is left to decide. */
  initialScriptId?: string | undefined
  isSubmitting?: boolean
  submitError?: string | undefined
  /** Batches already normalized and still waiting to be broken down. */
  pendingBreakdownCount?: number | undefined
  onOpenChange(open: boolean): void
  onSubmit(request: ScriptImportRequest): void
  open: boolean
}

const sectionClassName = 'grid gap-3 rounded-md border border-border-subtle bg-muted/40 p-3'
const sectionTitleClassName = 'text-caption font-semibold text-foreground'
const hintClassName = 'text-xs leading-5 text-muted-foreground'
const tabBaseClassName = 'flex min-w-0 flex-1 items-center gap-2 rounded-md px-3 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none'
const activeTabClassName = 'bg-background text-foreground shadow-sm'
const inactiveTabClassName = 'text-muted-foreground hover:text-foreground'

/** Import establishes the planning constraints used by normalization. */
export function ScriptImportDialog({
  currentVersion,
  defaultEpisodeSeconds,
  initialScriptId,
  isSubmitting,
  submitError,
  pendingBreakdownCount = 0,
  onOpenChange,
  onSubmit,
  open,
}: ScriptImportDialogProps) {
  const m = useMessages()
  const [source, setSource] = useState<'manual' | 'script'>('manual')
  // The paste box is uncontrolled; only its length crosses back into React.
  const paste = useLargeTextField()
  const [fileName, setFileName] = useState<string>()
  const [episodeSeconds, setEpisodeSeconds] = useState(defaultEpisodeSeconds ?? DEFAULT_EPISODE_SECONDS)
  const [episodeCount, setEpisodeCount] = useState<number>()
  const [readError, setReadError] = useState<string>()
  const [dragging, setDragging] = useState(false)
  const [scriptId, setScriptId] = useState('')
  const [rangeFrom, setRangeFrom] = useState<number>(1)
  const [rangeTo, setRangeTo] = useState<number>()
  const [note, setNote] = useState('')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  // Recomputed when the character count settles, not on every keystroke:
  // the field keeps its value in the DOM precisely to avoid that cost.
  const [segments, setSegments] = useState<readonly string[]>([])
  // What the analysis found, and the texts to go back to after a resolution.
  const [notice, setNotice] = useState<ScriptSourceNotice>()
  const [history, setHistory] = useState<readonly string[]>([])
  const scriptsQuery = useQuery({
    enabled: open && source === 'script',
    queryFn: screenwritingClient.scripts.list,
    queryKey: screenwritingKeys.scripts(),
    select: (response) => response.items.filter((item) => item.status === 'completed'),
  })
  const scripts = scriptsQuery.data ?? []
  const selectedScript = scripts.find((item) => item.id === scriptId)
  const totalEpisodes = selectedScript?.totalEpisodes ?? 0

  useEffect(() => {
    if (!open) {
      return
    }
    paste.clear()
    setFileName(undefined)
    setEpisodeSeconds(defaultEpisodeSeconds ?? DEFAULT_EPISODE_SECONDS)
    setEpisodeCount(undefined)
    setReadError(undefined)
    setDragging(false)
    setSource(initialScriptId ? 'script' : 'manual')
    setScriptId(initialScriptId ?? '')
    setRangeFrom(1)
    setRangeTo(undefined)
    setNote('')
    setSegments([])
    setNotice(undefined)
    setHistory([])
  }, [open])
  // A script chosen before the list arrived (a delivery) takes its whole range once it is known.
  const selectedTotalEpisodes = selectedScript?.totalEpisodes
  useEffect(() => {
    if (selectedTotalEpisodes) setRangeTo((current) => current ?? selectedTotalEpisodes)
  }, [selectedScript?.id, selectedTotalEpisodes])

  const count = paste.count
  const overLimit = count > MAX_SCRIPT_CHARS
  // `paste` is a fresh object every render, so it must not be a
  // dependency; `read` is the stable callback out of it. Depending on
  // the whole field object ran this effect on every render, and each
  // run set a brand new array, which is an update loop.
  const readPaste = paste.read
  // A resolution can rewrite the text without changing its length, so the
  // revision counter has to be watched alongside the character count.
  const revision = paste.revision
  useEffect(() => {
    const text = count > 0 && count <= MAX_SCRIPT_CHARS ? readPaste() : ''
    const next = text === '' ? [] : splitScriptForBatches(text)
    setSegments((current) => (sameSegments(current, next) ? current : next))
    setNotice(text === '' ? undefined : describeScriptSource(text))
  }, [count, readPaste, revision])
  const hasContent = paste.filled
  const validRange = Boolean(selectedScript && rangeTo && rangeFrom <= rangeTo && rangeTo <= totalEpisodes)

  const loadFile = async (file: File) => {
    setReadError(undefined)
    try {
      const document = await readDocumentFile(file)
      setHistory([])
      paste.write(document.text)
      setFileName(file.name)
    } catch (error) {
      setFileName(undefined)
      setReadError(error instanceof DocumentReadError && error.reason === 'unsupported'
        ? m.series_studio_script_import_unsupported()
        : m.series_studio_script_import_read_failed())
    }
  }

  const selectScript = (id: string) => {
    setScriptId(id)
    setRangeFrom(1)
    setRangeTo(scripts.find((item) => item.id === id)?.totalEpisodes ?? undefined)
  }

  const applyResolution = (next: string) => {
    const current = readPaste()
    if (next === current) {
      return
    }
    setHistory((entries) => [...entries, current])
    paste.write(next)
  }

  const undoResolution = () => {
    const previous = history.at(-1)
    if (previous === undefined) {
      return
    }
    setHistory((entries) => entries.slice(0, -1))
    paste.write(previous)
  }

  const blockedMessage = notice?.blocked === 'reference_only' ? m.api_error_script_source_body_missing()
    : notice?.blocked === 'multiple_bodies' ? m.api_error_script_source_boundaries_ambiguous() : undefined

  const blockedReason = source === 'manual'
    ? (!hasContent ? m.series_studio_script_import_needs_content()
      : overLimit ? m.series_studio_script_import_over_limit_hint() : blockedMessage)
    : (!selectedScript ? m.series_studio_import_workbench_needs_script()
      : !validRange ? m.series_studio_import_workbench_range_invalid() : undefined)

  const submit = () => {
    if (source === 'script') {
      if (!selectedScript || !rangeTo || !validRange) {
        return
      }
      onSubmit({
        episodeSeconds,
        from: rangeFrom,
        kind: 'script',
        ...(note.trim() ? { note: note.trim() } : {}),
        scriptId: selectedScript.id,
        to: rangeTo,
      })
      return
    }
    if (!hasContent || overLimit) {
      return
    }
    onSubmit({
      kind: 'manual',
      segments: segments.length > 0 ? segments : [paste.read()],
      mode: currentVersion ? 'append' : 'replace',
      plan: {
        ...(episodeCount === undefined ? {} : { episodeCount }),
        episodeSeconds,
      },
    })
  }

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent className="grid max-h-[86dvh] grid-rows-[auto_auto_minmax(0,1fr)_auto] gap-4 sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {currentVersion ? m.series_studio_script_import_more_title() : m.series_studio_script_import_title()}
          </DialogTitle>
          <DialogDescription>
            {currentVersion ? m.series_studio_script_import_more_body() : m.series_studio_script_import_body()}
          </DialogDescription>
          {pendingBreakdownCount > 0 ? (
            // Stated rather than blocked. Importing while earlier
            // batches wait is a real workflow — normalize a long script
            // whole, review it, break it down after — and the thing the
            // user actually needs is to know those batches are there.
            <p className="m-0 rounded-md border border-border-subtle bg-muted/40 px-3 py-2 text-xs leading-5 text-muted-foreground">
              {m.series_studio_import_pending_note({ count: pendingBreakdownCount })}
            </p>
          ) : null}
        </DialogHeader>

        <div className="flex gap-1 rounded-md bg-muted p-1" role="tablist">
          <button
            aria-selected={source === 'manual'}
            className={cn(tabBaseClassName, source === 'manual' ? activeTabClassName : inactiveTabClassName)}
            onClick={() => setSource('manual')}
            role="tab"
            type="button"
          >
            <ClipboardPaste aria-hidden="true" className="size-4 flex-none" strokeWidth={1.75} />
            <span className="grid min-w-0 gap-0.5">
              <span className="truncate text-caption font-medium">{m.series_studio_import_source_manual()}</span>
              <span className="truncate text-micro font-normal text-muted-foreground">
                {m.series_studio_import_source_manual_hint()}
              </span>
            </span>
          </button>
          <button
            aria-selected={source === 'script'}
            className={cn(tabBaseClassName, source === 'script' ? activeTabClassName : inactiveTabClassName)}
            onClick={() => setSource('script')}
            role="tab"
            type="button"
          >
            <BookOpenText aria-hidden="true" className="size-4 flex-none" strokeWidth={1.75} />
            <span className="grid min-w-0 gap-0.5">
              <span className="truncate text-caption font-medium">{m.series_studio_import_source_workbench()}</span>
              <span className="truncate text-micro font-normal text-muted-foreground">
                {m.series_studio_import_source_workbench_hint()}
              </span>
            </span>
          </button>
        </div>

        <div
          className={cn(
            'grid min-h-0 gap-4 overflow-y-auto [scrollbar-gutter:stable]',
            // The paste box takes whatever height is left, so the format hint and
            // the character count stay on screen instead of below a fold.
            source === 'manual' ? 'grid-rows-[auto_minmax(0,1fr)]' : 'content-start',
          )}
        >
          {source === 'manual' ? (
            <>
              <section className={sectionClassName}>
                <div className="grid gap-0.5">
                  <h3 className={sectionTitleClassName}>{m.series_studio_script_import_episode_plan()}</h3>
                  <p className={hintClassName}>{m.series_studio_script_import_episode_plan_hint()}</p>
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="grid content-start gap-2">
                    <Label htmlFor="episode-plan-duration">
                      {m.series_studio_import_episode_duration()}
                    </Label>
                    <DurationField
                      ariaLabel={m.series_studio_import_episode_duration()}
                      id="episode-plan-duration"
                      maxSeconds={MAX_EPISODE_SECONDS}
                      minSeconds={MIN_EPISODE_SECONDS}
                      onChange={setEpisodeSeconds}
                      presets={EPISODE_PRESETS}
                      value={episodeSeconds}
                    />
                  </div>
                  <div className="grid content-start gap-2">
                    <Label htmlFor="episode-plan-count">{m.series_studio_import_episode_count()}</Label>
                    <NumberStepper
                      allowEmpty
                      id="episode-plan-count"
                      max={MAX_SCRIPT_BATCH_EPISODES}
                      min={1}
                      onChange={setEpisodeCount}
                      placeholder={m.series_studio_import_episode_count_placeholder()}
                      value={episodeCount}
                    />
                    <p className={hintClassName}>{m.series_studio_import_episode_count_hint()}</p>
                  </div>
                </div>
                <p className="m-0 rounded-md bg-background px-3 py-2 text-xs leading-5 text-foreground-secondary">
                  {m.series_studio_import_episode_duration_summary({
                    duration: formatDurationText(episodeSeconds, m),
                  })}
                </p>
              </section>

              {/*
                The paste box floors the track, not itself: a tall import
                preview otherwise shrank the row under a `min-h` child, which
                then overflowed across the buttons below it.
              */}
              <section className="grid min-h-0 grid-rows-[auto_auto_minmax(8rem,1fr)_auto] gap-2">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="grid gap-0.5">
                    <h3 className={sectionTitleClassName}>{m.series_studio_script_import_content_label()}</h3>
                    <p className={hintClassName}>
                      {fileName
                        ? m.series_studio_script_import_file_ready({ name: fileName })
                        : m.series_studio_script_import_formats()}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      accept={documentFileAccept}
                      className="hidden"
                      onChange={(event) => {
                        const file = event.target.files?.[0]
                        if (file) {
                          void loadFile(file)
                        }
                        event.target.value = ''
                      }}
                      ref={fileInputRef}
                      type="file"
                    />
                    <Button onClick={() => fileInputRef.current?.click()} size="sm" variant="outline">
                      <FileUp aria-hidden="true" />
                      {m.series_studio_script_import_choose_file()}
                    </Button>
                    {hasContent ? (
                      <Button
                        onClick={() => {
                          paste.clear()
                          setFileName(undefined)
                          setReadError(undefined)
                          setHistory([])
                        }}
                        size="sm"
                        variant="ghost"
                      >
                        <Trash2 aria-hidden="true" />
                        {m.series_studio_script_import_clear()}
                      </Button>
                    ) : null}
                  </div>
                </div>

                {notice ? (
                  // Everything the analysis already knows, before the import is
                  // submitted rather than after it comes back refused: how many
                  // episodes were found, what was left out, and every place the
                  // numbering starts over — the one decision only the author can
                  // make, and the one thing here that must not sit below a fold.
                  <div className="grid gap-2 rounded-md border border-border-subtle bg-background p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="m-0 text-caption font-semibold text-foreground">
                        {m.series_studio_import_preview_title()}
                      </p>
                      {history.length > 0 ? (
                        <Button className="h-6 px-2 text-xs" onClick={undoResolution} size="sm" variant="ghost">
                          <Undo2 aria-hidden="true" />
                          {m.series_studio_import_restart_undo()}
                        </Button>
                      ) : null}
                    </div>
                    <p className={hintClassName}>
                      {[
                        notice.episodes > 0
                          ? m.series_studio_import_preview_episodes({ count: notice.episodes })
                          : m.series_studio_import_preview_unmarked(),
                        segments.length > 1 ? m.series_studio_import_split_title({ count: segments.length }) : undefined,
                        notice.skippedLines > 0
                          ? m.series_studio_import_preview_skipped({ count: notice.skippedLines })
                          : undefined,
                      ].filter(Boolean).join(' · ')}
                    </p>
                    {blockedMessage ? (
                      <p className="m-0 flex gap-2 text-xs leading-5 text-destructive" role="alert">
                        <AlertCircle aria-hidden="true" className="mt-0.5 size-4 flex-none" />
                        {blockedMessage}
                      </p>
                    ) : null}
                    {notice.restarts.map((restart) => (
                      <div className="grid gap-2 rounded-sm border border-border bg-muted p-2" key={restart.index}>
                        <p className="m-0 flex gap-2 text-caption leading-6 text-foreground">
                          <AlertCircle aria-hidden="true" className="mt-1 size-4 flex-none text-warning" />
                          <span>
                            {restart.from === restart.to
                              ? m.series_studio_import_restart_title_one({ episode: restart.from })
                              : m.series_studio_import_restart_title_many({ from: restart.from, to: restart.to })}
                          </span>
                        </p>
                        <p className={hintClassName}>
                          {m.series_studio_import_restart_where({
                            chars: restart.chars.toLocaleString(),
                            end: restart.endLine,
                            start: restart.startLine,
                          })}
                          {restart.label ? ` · ${restart.label}` : ''}
                        </p>
                        <p className={hintClassName}>
                          {currentVersion
                            ? m.series_studio_import_restart_default_append()
                            : restart.importedFrom === restart.importedTo
                              ? m.series_studio_import_restart_default_one({ episode: restart.importedFrom })
                              : m.series_studio_import_restart_default_many({
                                from: restart.importedFrom,
                                to: restart.importedTo,
                              })}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            className="h-7"
                            onClick={() => applyResolution(dropRestart(readPaste(), restart.index))}
                            size="sm"
                            variant="outline"
                          >
                            {m.series_studio_import_restart_drop()}
                          </Button>
                          {restart.replaceable ? (
                            <Button
                              className="h-7"
                              onClick={() => applyResolution(replaceWithRestart(readPaste(), restart.index))}
                              size="sm"
                              variant="outline"
                            >
                              {m.series_studio_import_restart_replace()}
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                <div
                  className={cn(
                    'relative h-full rounded-md border transition-colors',
                    dragging ? 'border-input bg-accent' : 'border-transparent',
                  )}
                  onDragLeave={(event) => {
                    event.preventDefault()
                    setDragging(false)
                  }}
                  onDragOver={(event) => {
                    event.preventDefault()
                    setDragging(true)
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    setDragging(false)
                    const file = event.dataTransfer.files[0]
                    if (file) {
                      void loadFile(file)
                    }
                  }}
                >
                  {/*
                    `field-sizing-fixed` matters here: the shared textarea grows
                    with its content, so a pasted feature-length script stretched
                    the dialog past the viewport instead of scrolling inside it.
                  */}
                  <Textarea
                    className="h-full max-h-full min-h-0 resize-none overflow-y-auto field-sizing-fixed font-sans text-caption leading-6"
                    onChange={() => {
                      paste.onChange()
                      if (fileName) {
                        setFileName(undefined)
                      }
                    }}
                    placeholder={m.series_studio_script_import_placeholder()}
                    ref={paste.ref}
                    spellCheck={false}
                  />
                  {dragging ? (
                    <div className="pointer-events-none absolute inset-0 grid place-items-center rounded-md bg-background/80 text-caption font-medium text-foreground">
                      {m.series_studio_script_import_drop_hint()}
                    </div>
                  ) : null}
                </div>

                {segments.length > 1 ? (
                  // A paste that silently becomes seven batches is a loss of
                  // control. Show the cuts and let them be undone before
                  // anything is created.
                  <div className="grid gap-2 rounded-md border border-border-subtle bg-background p-3">
                    <p className={hintClassName}>{m.series_studio_import_split_hint()}</p>
                    <ul className="m-0 grid max-h-48 list-none gap-px overflow-y-auto p-0">
                      {segments.map((segment, index) => (
                        <li className="flex items-center gap-3 rounded-sm px-1 py-1 text-xs" key={index}>
                          <span className="w-14 flex-none text-muted-foreground">
                            {m.series_studio_import_split_batch({ index: index + 1 })}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-foreground">
                            {segment.split('\n').find((line) => line.trim() !== '') ?? ''}
                          </span>
                          <span className="flex-none tabular-nums text-muted-foreground">
                            {m.series_studio_import_split_chars({ count: segment.length.toLocaleString() })}
                          </span>
                          {index < segments.length - 1 ? (
                            <Button
                              className="h-6 flex-none px-2 text-xs"
                              onClick={() => setSegments(mergeBatchForward(segments, index))}
                              size="sm"
                              variant="ghost"
                            >
                              {m.series_studio_import_split_merge()}
                            </Button>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  {readError ? <p className="m-0 text-xs text-destructive" role="alert">{readError}</p> : null}
                  <span className={cn('ms-auto text-xs', overLimit ? 'text-destructive' : 'text-muted-foreground')}>
                    {m.series_studio_script_import_count({
                      count: count.toLocaleString(),
                      limit: MAX_SCRIPT_CHARS.toLocaleString(),
                    })}
                  </span>
                </div>
              </section>
            </>
          ) : (
            <section className={sectionClassName}>
              <div className="grid gap-2">
                <Label htmlFor="workbench-script-source">{m.series_studio_import_workbench_script()}</Label>
                {scripts.length === 0 && !scriptsQuery.isLoading ? (
                  <div className="grid justify-items-center gap-2 rounded-md border border-dashed border-border bg-background px-4 py-6 text-center">
                    <FileText aria-hidden="true" className="size-5 text-foreground-quaternary" strokeWidth={1.5} />
                    <p className={hintClassName}>{m.series_studio_import_workbench_empty()}</p>
                    <Button asChild size="sm" variant="outline">
                      <Link to="/script">{m.series_studio_import_workbench_open()}</Link>
                    </Button>
                  </div>
                ) : (
                  <Select onValueChange={selectScript} value={scriptId}>
                    <SelectTrigger className="w-full" id="workbench-script-source">
                      <SelectValue placeholder={m.series_studio_import_workbench_choose()} />
                    </SelectTrigger>
                    <SelectContent>
                      {scripts.map((item) => (
                        <SelectItem key={item.id} value={item.id}>
                          <span className="truncate">{item.title}</span>
                          <span className="text-xs text-muted-foreground">
                            {m.series_studio_import_workbench_episode_count({ count: item.totalEpisodes ?? 0 })}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>

              {selectedScript ? (
                <>
                  <div className="grid gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="workbench-range-from">{m.series_studio_import_workbench_range()}</Label>
                      <Button
                        className="h-6 px-2 text-xs"
                        onClick={() => {
                          setRangeFrom(1)
                          setRangeTo(totalEpisodes)
                        }}
                        size="sm"
                        variant="ghost"
                      >
                        {m.series_studio_import_workbench_range_all({ count: totalEpisodes })}
                      </Button>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div className="grid gap-1">
                        <span className="text-micro text-muted-foreground">{m.series_studio_import_range_from()}</span>
                        <NumberStepper
                          ariaLabel={m.series_studio_import_range_from()}
                          id="workbench-range-from"
                          max={totalEpisodes}
                          min={1}
                          onChange={(next) => setRangeFrom(next ?? 1)}
                          value={rangeFrom}
                        />
                      </div>
                      <div className="grid gap-1">
                        <span className="text-micro text-muted-foreground">{m.series_studio_import_range_to()}</span>
                        <NumberStepper
                          ariaLabel={m.series_studio_import_range_to()}
                          max={totalEpisodes}
                          min={1}
                          onChange={setRangeTo}
                          value={rangeTo}
                        />
                      </div>
                    </div>
                    <p className={validRange ? hintClassName : 'text-xs leading-5 text-destructive'}>
                      {validRange && rangeTo
                        ? m.series_studio_import_workbench_range_summary({
                          count: rangeTo - rangeFrom + 1,
                          from: rangeFrom,
                          to: rangeTo,
                        })
                        : m.series_studio_import_workbench_range_invalid()}
                    </p>
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="workbench-episode-duration">{m.series_studio_import_episode_duration()}</Label>
                    <DurationField
                      ariaLabel={m.series_studio_import_episode_duration()}
                      id="workbench-episode-duration"
                      maxSeconds={MAX_EPISODE_SECONDS}
                      minSeconds={MIN_EPISODE_SECONDS}
                      onChange={setEpisodeSeconds}
                      presets={EPISODE_PRESETS}
                      value={episodeSeconds}
                    />
                  </div>

                  <div className="grid gap-2">
                    <Label htmlFor="workbench-import-note">{m.series_studio_import_note()}</Label>
                    <Input
                      id="workbench-import-note"
                      maxLength={2_000}
                      onChange={(event) => setNote(event.target.value)}
                      placeholder={m.series_studio_import_note_placeholder()}
                      value={note}
                    />
                  </div>
                </>
              ) : null}

              <p className="m-0 rounded-md bg-background px-3 py-2 text-xs leading-5 text-muted-foreground">
                {m.series_studio_import_copy_notice()}
              </p>
            </section>
          )}
        </div>

        {submitError ? <p role="alert" className="text-xs text-destructive">{submitError}</p> : null}
        <DialogFooter className="items-center sm:justify-between">
          <p className="m-0 text-xs text-muted-foreground max-sm:hidden">{blockedReason ?? ''}</p>
          <div className="flex items-center gap-2">
            <Button onClick={() => onOpenChange(false)} variant="ghost">
              {m.series_studio_cancel()}
            </Button>
            <Button disabled={isSubmitting || Boolean(blockedReason)} onClick={submit}>
              {isSubmitting ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
              {currentVersion ? m.series_studio_script_import_submit_append() : m.series_studio_script_import_submit()}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
