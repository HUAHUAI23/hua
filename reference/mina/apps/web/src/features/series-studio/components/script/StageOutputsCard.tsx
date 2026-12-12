import { FileText } from 'lucide-react'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'

interface StageOutputsCardProps {
  activeId: string
  outputs: readonly {
    id: string
    meta: string
    title: string
  }[]
  onOpen(id: string): void
}

const cardClassName = 'pointer-events-auto absolute right-4 top-4 z-20 w-64 rounded-md border border-border-subtle bg-card p-2 shadow-floating'
const rowClassName = 'flex w-full min-w-0 items-center gap-2 rounded-sm px-1.5 py-1.5 text-left text-caption transition-colors hover:bg-accent'

/**
 * What this stage has produced, as a short index over the
 * conversation. The transcript scrolls away; the outputs it created
 * should stay one click from the top of the stage.
 */
export function StageOutputsCard({ activeId, onOpen, outputs }: StageOutputsCardProps) {
  const m = useMessages()
  if (outputs.length === 0) {
    return null
  }
  return (
    <aside className={cardClassName}>
      <p className="px-1.5 pb-1 text-xs font-medium text-muted-foreground">
        {m.series_studio_outputs_title()}
      </p>
      <div className="grid max-h-72 gap-0.5 overflow-y-auto">
      {outputs.map((output) => (
        <button
          aria-current={activeId === output.id ? 'true' : undefined}
          className={cn(rowClassName, activeId === output.id && 'bg-accent')}
          key={output.id}
          onClick={() => onOpen(output.id)}
          type="button"
        >
          <FileText aria-hidden="true" className="size-3.5 flex-none text-foreground-quaternary" />
          <span className="min-w-0 flex-1 truncate text-foreground">{output.title}</span>
          <span className="flex-none text-xs text-muted-foreground">
            {output.meta}
          </span>
        </button>
      ))}
      </div>
    </aside>
  )
}
