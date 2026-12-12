import { cn } from '@mina/ui/lib/utils'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { ArrowUp, ChevronDown, Loader2 } from 'lucide-react'

import { useMessages } from '../../../../app/i18n-provider'
import { useCanvasCanEdit } from '../../store/canvas-permissions-store'

export interface RunAlternative {
  label: string
  onRun(): void
}

interface RunControlsProps {
  /** Other runs offered beside the main one, in a menu next to the button. */
  alternatives?: readonly RunAlternative[] | undefined
  disabled?: boolean
  error?: string | undefined
  label?: string | undefined
  onRun(): void
  running?: boolean | undefined
  compact?: boolean | undefined
  tooltip?: string | undefined
  tooltipLabel?: string | undefined
}

const runControlsClassName = 'mina-wc-run-controls flex min-w-0 items-center justify-between gap-2.5'
const runErrorClassName = 'm-0 min-w-0 text-xs font-semibold text-destructive'
const runButtonClassName = 'rounded-md bg-foreground px-4 text-xs font-medium text-background hover:bg-foreground/90 disabled:bg-surface-container-highest disabled:text-foreground-quaternary disabled:shadow-none'
const fullRunButtonClassName = 'h-9'
const iconRunButtonClassName = 'flex size-8 items-center justify-center rounded-md bg-foreground text-background transition-colors hover:bg-foreground/90 disabled:cursor-not-allowed disabled:bg-surface-container-highest disabled:text-foreground-quaternary disabled:shadow-none'
const runTooltipClassName = 'min-w-10 justify-center px-2.5 py-1 text-sm font-medium'

const alternativesTriggerClassName = 'flex h-8 w-5 items-center justify-center rounded-md text-foreground-tertiary transition-colors hover:bg-surface-container-high hover:text-foreground disabled:cursor-not-allowed disabled:text-foreground-quaternary'

export function RunControls({ alternatives, compact, disabled, error, label, onRun, running, tooltip, tooltipLabel }: RunControlsProps) {
  const m = useMessages()
  const canEdit = useCanvasCanEdit()
  const resolvedLabel = label ?? m.workflow_canvas_run()
  // Viewers can inspect nodes but never trigger runs (which would spend the owner's credits).
  const disabledState = disabled || running || !canEdit
  const resolvedTitle = tooltipLabel ?? (running ? m.workflow_canvas_running() : resolvedLabel)
  const tooltipContent = tooltip ?? tooltipLabel ?? resolvedTitle

  if (compact) {
    const buttonContent = running ? (
      <Loader2 aria-hidden="true" className="size-[1.1rem] animate-spin" />
    ) : (
      <ArrowUp aria-hidden="true" className="size-[1.1rem]" />
    )
    const buttonProps = {
      'aria-label': resolvedLabel,
      className: iconRunButtonClassName,
      disabled: disabledState,
      onClick: onRun,
      type: 'button',
    } as const

    const button = (
      <button {...buttonProps}>
        {buttonContent}
      </button>
    )

    return (
      <div className={cn(runControlsClassName, 'flex-none', alternatives?.length && 'gap-0.5')}>
        {error ? <p className="sr-only">{error}</p> : null}
        <HoverTooltip
          contentClassName={cn(runTooltipClassName, !tooltip && 'text-xs')}
          label={tooltipContent}
          side="top"
          sideOffset={10}
        >
          {button}
        </HoverTooltip>
        {alternatives?.length ? (
          <DropdownMenu>
            <DropdownMenuTrigger aria-label={resolvedLabel} className={alternativesTriggerClassName} disabled={disabledState} type="button">
              <ChevronDown aria-hidden="true" className="size-3.5" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" side="top">
              {alternatives.map(alternative => (
                <DropdownMenuItem key={alternative.label} onSelect={alternative.onRun}>{alternative.label}</DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    )
  }

  return (
    <div className={runControlsClassName}>
      {error ? <p className={runErrorClassName}>{error}</p> : null}
      <Button
        className={cn(runButtonClassName, fullRunButtonClassName)}
        disabled={disabledState}
        onClick={onRun}
        size="sm"
        type="button"
        variant="default"
      >
        {running ? m.workflow_canvas_running() : resolvedLabel}
      </Button>
    </div>
  )
}
