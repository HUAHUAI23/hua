import { ArrowRight, Check, ChevronRight } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from '@mina/ui/components/alert-dialog'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'

export function EpisodeProductionSteps({
  stage, assetsConfirmed = false, storyboardConfirmed = false,
}: {
  stage: 'assets' | 'storyboard' | 'cut'
  assetsConfirmed?: boolean
  storyboardConfirmed?: boolean
}) {
  const m = useMessages()
  const steps = [
    { id: 'assets', label: m.series_studio_flow_assets(), done: assetsConfirmed },
    { id: 'storyboard', label: m.series_studio_flow_storyboard(), done: storyboardConfirmed },
    { id: 'cut', label: m.series_studio_flow_video(), done: false },
  ]
  return (
    <ol aria-label={m.series_studio_flow_label()} className="m-0 flex flex-wrap items-center gap-x-2 gap-y-2 p-0 text-xs">
      {steps.map((step, index) => (
        <li aria-current={stage === step.id ? 'step' : undefined} className="flex items-center gap-2" key={step.id}>
          {index > 0 ? <ChevronRight aria-hidden className="size-3 text-muted-foreground" /> : null}
          <span className={cn('flex items-center gap-1.5', stage === step.id ? 'font-medium text-foreground' : 'text-muted-foreground')}>
            <span className={cn('grid size-5 place-items-center rounded-full border text-[10px]',
              step.done ? 'border-success/30 bg-success/10 text-success' : stage === step.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border')}>
              {step.done ? <Check aria-label={m.series_studio_stage_state_done()} className="size-3" /> : index + 1}
            </span>
            {step.label}
          </span>
        </li>
      ))}
    </ol>
  )
}

/** A deliberate bypass for users iterating out of order. Never marks a review complete. */
export function StageSkipAction({ description, disabled, label, onContinue }: {
  description: string
  disabled?: boolean
  label: string
  onContinue(): void
}) {
  const m = useMessages()
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button className="h-auto whitespace-normal px-0 text-xs text-muted-foreground" disabled={disabled} size="sm" variant="link">
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.series_studio_flow_skip_title()}</AlertDialogTitle>
          <AlertDialogDescription className="leading-6">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.series_studio_flow_keep_reviewing()}</AlertDialogCancel>
          <AlertDialogAction disabled={disabled} onClick={onContinue} variant="outline">
            {m.series_studio_flow_continue_anyway()}<ArrowRight aria-hidden />
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
