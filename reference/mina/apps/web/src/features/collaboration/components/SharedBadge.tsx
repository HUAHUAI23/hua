import { Users } from 'lucide-react'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'

/**
 * Chip marking a project/canvas's collaboration state:
 * - `shared`: the user owns it and has shared it with others ("共享").
 * - `collaborating`: the resource is shared *with* the user ("协作").
 */
export function SharedBadge({ mode, className }: { mode: 'shared' | 'collaborating'; className?: string }) {
  const { messages: m } = useI18n()
  return (
    <span
      className={cn(
        'pointer-events-none inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-semibold text-primary ring-1 ring-primary/15 ring-inset',
        className,
      )}
    >
      <Users aria-hidden className="size-3" />
      {mode === 'collaborating' ? m.collaboration_collaborating_badge() : m.collaboration_shared_badge()}
    </span>
  )
}

/** Resolves the badge mode for a resource, or undefined when no badge applies. */
export function sharedBadgeMode(resource: {
  shared?: boolean | undefined
  sharedByMe?: boolean | undefined
}): 'shared' | 'collaborating' | undefined {
  if (resource.shared) {
    return 'collaborating'
  }
  if (resource.sharedByMe) {
    return 'shared'
  }
  return undefined
}
