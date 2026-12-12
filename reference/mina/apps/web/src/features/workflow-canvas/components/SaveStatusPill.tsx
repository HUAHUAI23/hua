import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'

interface SaveStatusPillProps {
  yjsConnectionStatus: 'connected' | 'connecting' | 'disconnected' | 'synced'
}

const statusDotClassNames: Record<SaveStatusPillProps['yjsConnectionStatus'], string> = {
  connected: 'bg-success',
  connecting: 'bg-warning',
  disconnected: 'bg-destructive',
  synced: 'bg-success',
}

export function SaveStatusPill({ yjsConnectionStatus }: SaveStatusPillProps) {
  const m = useMessages()
  const label = yjsConnectionStatus === 'synced'
    ? m.workflow_canvas_synced()
    : yjsConnectionStatus === 'disconnected'
      ? m.workflow_canvas_offline()
      : m.workflow_canvas_syncing()

  return (
    <div className="flex h-8 flex-none items-center gap-2 rounded-lg bg-muted/45 px-2.5 pr-3 text-xs font-medium text-foreground-secondary">
      <span aria-hidden="true" className={cn('size-1.5 rounded-full', statusDotClassNames[yjsConnectionStatus])} />
      {label}
    </div>
  )
}
