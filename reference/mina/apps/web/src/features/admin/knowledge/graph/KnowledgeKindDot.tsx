import { cn } from '@mina/ui/lib/utils'

// One chart-ramp hue per entry kind: enough to scan a dense graph, never a fill.
const kindColor: Record<string, string> = { concept: 'bg-chart-1', rule: 'bg-chart-5', method: 'bg-chart-2', template: 'bg-chart-3', example: 'bg-chart-4' }
export function KnowledgeKindDot({ kind, className }: { kind: string; className?: string }) {
  return <span aria-hidden="true" className={cn('inline-block size-1.5 shrink-0 rounded-full', kindColor[kind] ?? 'bg-foreground-quaternary', className)} />
}
