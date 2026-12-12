import { FileText } from 'lucide-react'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'

interface ScriptOutputsCardProps {
  activeId?: string | undefined
  onOpen(documentId: string): void
  outputs: readonly { id: string; meta: string; title: string }[]
}

const cardClassName = 'pointer-events-auto absolute right-3 top-3 z-20 w-56 rounded-md border border-border-subtle bg-card p-2 shadow-floating'
const rowClassName = 'flex w-full min-w-0 items-center gap-2 rounded-sm px-1.5 py-1.5 text-left text-caption transition-colors hover:bg-accent'

/**
 * The active step's results, including each episode in the current batch.
 * Keeps the current document accessible after its panel is closed.
 */
export function ScriptOutputsCard({ activeId, onOpen, outputs }: ScriptOutputsCardProps) {
  const m = useMessages()
  if (outputs.length === 0) return null
  return (
    <aside className={cardClassName}>
      <p className="px-1.5 pb-1 text-xs font-medium text-muted-foreground">{m.script_workbench_outputs()}</p>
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
            <span className="flex-none text-xs tabular-nums text-muted-foreground">{output.meta}</span>
          </button>
        ))}
      </div>
    </aside>
  )
}
