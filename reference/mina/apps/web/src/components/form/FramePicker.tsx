import {
  frameSelectionPatch,
  frameSizeFor,
  readFrameSelection,
  type FrameSelector,
} from '@mina/contracts/modules/tasks/frame-options'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { cn } from '@mina/ui/lib/utils'
import { ChevronDown, Monitor, RectangleHorizontal, RectangleVertical, Square } from 'lucide-react'

import { useMessages } from '../../app/i18n-provider'
import type { WebMessages } from '../../lib/i18n-messages'

/**
 * One control for "how big, what shape", for every model that offers the pair.
 * It reads the model's own `FrameSelector` rather than the model id, so a new
 * model — or a whole new provider — reaches this UI by declaring its grid in
 * the contracts and nothing else.
 */
export type FramePickerVariant = 'field' | 'toolbar'

interface FramePickerProps {
  ariaLabel: string
  className?: string | undefined
  /** The parameters the patch is merged into; only the frame keys are read. */
  params: Readonly<Record<string, unknown>>
  /** Stated above the trigger in the `field` variant. */
  label?: string | undefined
  onChange(patch: Record<string, string>): void
  selector: FrameSelector
  variant?: FramePickerVariant
}

const triggerClassName: Record<FramePickerVariant, string> = {
  field: 'flex min-h-10 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus:outline-none',
  toolbar: 'group flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-accent focus:outline-none',
}

const contentClassName: Record<FramePickerVariant, string> = {
  field: 'w-[340px] rounded-md border border-border bg-popover p-4 text-popover-foreground shadow-floating',
  toolbar: 'w-85 rounded-md bg-surface-container-lowest p-4 text-foreground shadow-floating',
}

const resolutionButtonClassName: Record<FramePickerVariant, string> = {
  field: 'rounded-md border px-3 py-2 text-sm transition-colors',
  toolbar: 'rounded-md border py-1.5 text-caption transition-colors',
}

const ratioButtonClassName: Record<FramePickerVariant, string> = {
  field: 'flex flex-col items-center justify-center gap-1.5 rounded-md border border-border bg-transparent p-2 text-sm transition-colors hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-40 data-[active=true]:border-accent-foreground/20 data-[active=true]:bg-accent data-[active=true]:text-accent-foreground',
  toolbar: 'flex flex-col items-center justify-center gap-1.5 rounded-md border border-border bg-transparent p-2 text-micro transition-colors hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-40 data-[active=true]:border-accent-foreground/20 data-[active=true]:bg-accent data-[active=true]:text-foreground',
}

/**
 * Routes a patch to whichever field holds each parameter. Split selectors write
 * two keys and folded ones write a single size, so the call sites name the
 * fields they own and let the selector decide how many of them move.
 */
export const applyFramePatch = (
  patch: Readonly<Record<string, string>>,
  handlers: Readonly<Record<string, (value: string) => void>>,
): void => {
  for (const [key, value] of Object.entries(patch)) {
    handlers[key]?.(value)
  }
}

const selectedClassName = 'border-accent-foreground/20 bg-accent text-accent-foreground'
const unselectedClassName = 'border-border bg-transparent text-foreground-secondary hover:bg-accent hover:text-accent-foreground'
const sectionLabelClassName = 'mb-2 text-xs font-medium text-foreground-secondary'

/** Values every provider spells the same way but means "let the model decide". */
const automaticValues = new Set(['adaptive', 'auto'])

const optionLabel = (value: string, label: string, m: WebMessages): string =>
  automaticValues.has(value) ? m.workflow_canvas_option_auto() : label

function RatioIcon({ ratio }: { ratio: string }) {
  const [width = 1, height = 1] = ratio.split(':').map(Number)
  if (!Number.isFinite(width) || !Number.isFinite(height) || height === 0) {
    return <Monitor className="size-4" />
  }
  if (width === height) {
    return <Square className="size-4" />
  }
  return width > height ? <RectangleHorizontal className="size-4" /> : <RectangleVertical className="size-4" />
}

/** "16:9 · 720p" — what a frame selection reads as on a trigger. */
export const frameSummary = (
  selector: FrameSelector,
  params: Readonly<Record<string, unknown>>,
  m: WebMessages,
): string => {
  const selection = readFrameSelection(selector, params)
  const resolutionLabel = selector.resolutions.find((option) => option.value === selection.resolution)
  const ratioLabel = selector.ratios.find((option) => option.value === selection.ratio)
  const resolutionText = resolutionLabel ? optionLabel(resolutionLabel.value, resolutionLabel.label, m) : selection.resolution
  return selection.custom
    ?? (ratioLabel ? `${optionLabel(ratioLabel.value, ratioLabel.label, m)} · ${resolutionText}` : resolutionText)
}

/**
 * The resolution and ratio grids on their own, for a surface that is already
 * a popover — mounting a second popover inside one never opens.
 */
export function FrameOptions({
  onChange,
  params,
  selector,
  variant = 'field',
}: Pick<FramePickerProps, 'onChange' | 'params' | 'selector' | 'variant'>) {
  const m = useMessages()
  const selection = readFrameSelection(selector, params)
  const folded = !selector.ratioKey
  // Four resolutions read better as one row of four than three plus an orphan.
  const resolutionColumns = selector.resolutions.length % 4 === 0 ? 'grid-cols-4' : 'grid-cols-3'
  return (
    <>
      <div className={sectionLabelClassName}>{m.workflow_canvas_resolution()}</div>
      <div className={cn('grid gap-2', resolutionColumns, selector.ratios.length > 0 && 'mb-4')}>
        {selector.resolutions.map((option) => (
          <button
            aria-pressed={selection.resolution === option.value && !selection.custom}
            className={cn(
              resolutionButtonClassName[variant],
              selection.resolution === option.value && !selection.custom ? selectedClassName : unselectedClassName,
            )}
            key={option.value}
            onClick={() => onChange(frameSelectionPatch(selector, { ...selection, resolution: option.value }))}
            type="button"
          >
            {optionLabel(option.value, option.label, m)}
          </button>
        ))}
      </div>
      {selector.ratios.length > 0 ? (
        <>
          <div className={sectionLabelClassName}>
            {selector.ratioKey === 'ratio' ? m.workflow_canvas_ratio() : m.workflow_canvas_aspect_ratio()}
          </div>
          <div className="grid grid-cols-4 gap-2">
            {selector.ratios.map((option) => (
              <button
                aria-pressed={selection.ratio === option.value}
                className={ratioButtonClassName[variant]}
                data-active={selection.ratio === option.value ? 'true' : undefined}
                // A folded model only offers the ratios its table has a size for.
                disabled={folded && !frameSizeFor(selector, selection.resolution, option.value)}
                key={option.value}
                onClick={() => onChange(frameSelectionPatch(selector, { ratio: option.value, resolution: selection.resolution }))}
                type="button"
              >
                <RatioIcon ratio={option.value} />
                <span>{optionLabel(option.value, option.label, m)}</span>
              </button>
            ))}
          </div>
        </>
      ) : null}
    </>
  )
}

export function FramePicker({
  ariaLabel,
  className,
  label,
  onChange,
  params,
  selector,
  variant = 'toolbar',
}: FramePickerProps) {
  const m = useMessages()
  const triggerText = frameSummary(selector, params, m)

  const picker = (
    <Popover>
      <PopoverTrigger aria-label={ariaLabel} className={cn(triggerClassName[variant], className)}>
        <span className="flex min-w-0 items-center gap-2">
          <Monitor aria-hidden className="size-4 shrink-0 text-foreground-secondary" />
          <span className="truncate">{triggerText}</span>
        </span>
        <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent align="start" className={contentClassName[variant]} sideOffset={variant === 'field' ? 8 : 12}>
        <FrameOptions onChange={onChange} params={params} selector={selector} variant={variant} />
      </PopoverContent>
    </Popover>
  )

  if (variant === 'field') {
    return (
      <label className="grid gap-1.5 text-xs font-medium text-foreground-secondary">
        {label ?? ariaLabel}
        {picker}
      </label>
    )
  }
  return picker
}
