import type { StudioOverview, StudioBatchOverview } from '@mina/contracts/modules/series/studio'
export type WorkbenchStage = 'script' | 'models' | 'style' | 'episodes'
export type StudioNextAction =
  | { kind: 'import' | 'busy' | 'go_models' | 'go_script' | 'go_style' | 'go_episodes' | 'repair' }
  | { kind: 'normalize' | 'breakdown' | 'review' | 'next_batch'; batchId: string }
export const studioRunBusy = (batch: StudioBatchOverview | undefined) => Boolean(batch?.run && ['queued', 'running', 'retry_wait'].includes(batch.run.status))
export const studioBatchPending = (batch: StudioBatchOverview) => batch.status !== 'locked' || batch.createdEpisodeCount < batch.episodeCount
export function studioNextAction(stage: WorkbenchStage, overview: StudioOverview, selectedBatchId?: string): StudioNextAction {
  const selected = overview.batches.find(batch => batch.id === selectedBatchId)
  if (stage === 'episodes' || stage === 'style') return { kind: 'go_episodes' }
  // Models lead into style; once the style is bound there is nothing left to set up. Before any
  // episode exists the style cannot be bound, so the way forward is back through the script.
  if (stage === 'models') return { kind: !overview.canBindStyle ? 'go_script' : overview.styleBound && overview.canProduce ? 'go_episodes' : 'go_style' }
  if (!overview.batches.length) return { kind: overview.operations.some(op => op.state === 'queued' || op.state === 'running') ? 'busy' : 'import' }
  if (selected && overview.operations.some(op => ['queued', 'running', 'paused'].includes(op.state) && op.items.some(item => item.batchId === selected.id && ['queued', 'running'].includes(item.state)))) return { kind: 'busy' }
  if (selected?.status === 'ready' && selected.analysisCurrent && !studioRunBusy(selected)) return { kind: 'review', batchId: selected.id }
  if (selected?.conflictingBatchIds.length) return { kind: 'repair' }
  if (studioRunBusy(selected)) return { kind: 'busy' }
  if (selected?.status === 'locked' && studioBatchPending(selected)) return selected.analysisCurrent
    ? { kind: 'breakdown', batchId: selected.id } : { kind: 'repair' }
  if (selected && selected.status !== 'locked' && !selected.analysisCurrent) return { kind: 'normalize', batchId: selected.id }
  const pending = overview.batches.filter(studioBatchPending)
  if (!pending.length) return { kind: overview.canProduce ? 'go_episodes' : 'go_models' }
  if (selected?.status === 'locked') return { kind: 'next_batch', batchId: pending[0]!.id }
  return selected ? { kind: 'breakdown', batchId: selected.id } : { kind: 'next_batch', batchId: pending[0]!.id }
}
