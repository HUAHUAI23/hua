import type { QueryClient, QueryKey } from '@tanstack/react-query'
import {
  scriptDocumentExcerpt,
  type ScriptDocument,
  type ScriptDocumentSummary,
  type ScriptOverview,
  type ScriptRunEvent,
} from '@mina/contracts/modules/screenwriting'

import { screenwritingKeys } from '../api/keys'

/**
 * What a script event can have changed. Each target names a small set of
 * queries; nothing here refreshes the whole script prefix, so a burst of
 * generation events never re-downloads every manuscript.
 */
export type ScriptRefreshTarget =
  | 'overview' | 'documents' | 'revisions' | 'steps' | 'checks' | 'messages'
  | 'outputs' | 'checkpoints' | 'structure' | 'proposals' | 'usage'
  /** Every query of the script, as before this map existed. Bodies are cached outside it, per version. */
  | 'script'

/**
 * State transitions (a step proposing, blocking or being interrupted, a stage
 * settling, a checkpoint, an adoption, a structure change) re-read the whole
 * script exactly as before. They happen a few times per step, and with
 * summaries the script's queries no longer carry manuscripts.
 */
const TRANSITION: ScriptRefreshTarget[] = ['script', 'proposals']

export const scriptRefreshTargets = (event: Pick<ScriptRunEvent, 'type' | 'payload'>): ScriptRefreshTarget[] => {
  switch (event.type) {
    // Live progress drives the status line from the event list itself.
    case 'stream.progress':
    // Reset owns its own full resynchronization in the socket hook.
    case 'stream.reset':
      return []
    case 'step.delta': {
      const phase = typeof event.payload.phase === 'string' ? event.payload.phase : ''
      // Model progress, cast, routing and reply-start ticks are shown from the events themselves.
      if (phase === 'model_progress' || phase.startsWith('cast_') || phase === 'reply_started' || phase === 'target_started' || phase === 'routing_started') return []
      // A finished or failed target may have written its draft output.
      if (phase === 'target_completed' || phase === 'target_failed') return ['steps', 'documents', 'outputs']
      // The author reply is a session message written when it completes.
      if (phase === 'reply_completed' || phase === 'reply_failed') return ['messages']
      return ['steps']
    }
    case 'stage.started':
    case 'step.started':
      return ['overview', 'steps']
    // Only the stage's "running on its own" marker changed.
    case 'stage.auto_continue':
      return ['overview']
    // Auto-write moved on or stopped; its summary may have landed in the session.
    case 'stage.auto_write':
      return ['overview', 'messages']
    case 'document.reviewed':
      return ['overview', 'documents']
    case 'step.validated':
      return ['steps', 'checks']
    case 'step.proposed':
    case 'step.blocked':
    case 'step.interrupted':
    case 'stage.gate_required':
    case 'stage.needs_rebase':
    case 'stage.done':
    case 'document.adopted':
    case 'checkpoint.baseline':
    case 'checkpoint.committed':
    case 'checkpoint.rolled_back':
    case 'stage.operation_completed':
      return TRANSITION
  }
}

/** A reconnect may have missed events that replay cannot cover: re-read the script once, as before. */
export const SCRIPT_RECONNECT_TARGETS: ScriptRefreshTarget[] = TRANSITION

const scoped = (scriptId: string, name: string): QueryKey => [...screenwritingKeys.script(scriptId), name]

const keysFor = (scriptId: string, target: ScriptRefreshTarget): QueryKey[] => {
  switch (target) {
    case 'script': return [screenwritingKeys.script(scriptId)]
    case 'overview': return [screenwritingKeys.overview(scriptId)]
    case 'documents': return [screenwritingKeys.documents(scriptId)]
    case 'revisions': return [screenwritingKeys.revisions(scriptId)]
    case 'steps': return [scoped(scriptId, 'steps')]
    case 'checks': return [scoped(scriptId, 'checks')]
    case 'messages': return [scoped(scriptId, 'messages'), scoped(scriptId, 'conversation')]
    case 'outputs': return [scoped(scriptId, 'outputs'), scoped(scriptId, 'artifacts')]
    case 'checkpoints': return [scoped(scriptId, 'checkpoints'), scoped(scriptId, 'checkpoint'), scoped(scriptId, 'confirmation-history')]
    case 'structure': return [screenwritingKeys.episodeChanges(scriptId), screenwritingKeys.removedEpisodes(scriptId)]
    case 'usage': return [screenwritingKeys.usage(scriptId)]
    // Proposals live under their document; handled by predicate below.
    case 'proposals': return []
  }
}

/** Invalidates exactly the named targets; inactive queries are only marked stale. */
export const refreshScriptTargets = (client: QueryClient, scriptId: string, targets: Iterable<ScriptRefreshTarget>): Promise<unknown> => {
  const unique = new Set(targets)
  const work: Array<Promise<unknown>> = []
  for (const target of unique) {
    for (const queryKey of keysFor(scriptId, target)) work.push(client.invalidateQueries({ queryKey }))
  }
  if (unique.has('proposals')) {
    const documentIds = scriptDocumentIds(client, scriptId)
    work.push(client.invalidateQueries({
      queryKey: [...screenwritingKeys.all, 'document'],
      predicate: query => documentIds.has(String(query.queryKey[2])) && ['proposal', 'draft-history'].includes(String(query.queryKey[3])),
    }))
  }
  return Promise.all(work)
}

/**
 * Everything the screenwriting feature caches except document bodies, which
 * are immutable per version. For rare user actions (library, playbooks,
 * reversals, stage transitions) that used to refresh the whole feature.
 */
export const refreshScreenwritingExceptBodies = (client: QueryClient): Promise<unknown> => client.invalidateQueries({
  queryKey: screenwritingKeys.all,
  predicate: query => !(query.queryKey[1] === 'document' && query.queryKey[3] === 'body'),
})

const scriptDocumentIds = (client: QueryClient, scriptId: string): Set<string> => new Set([
  ...(client.getQueryData<{ items: ScriptDocumentSummary[] }>(screenwritingKeys.documents(scriptId))?.items ?? []),
  ...(client.getQueryData<{ item: ScriptOverview }>(screenwritingKeys.overview(scriptId))?.item.documents ?? []),
].map(item => item.id))

/** The list shape of a document the server just returned in full. */
export const summarizeScriptDocument = (document: ScriptDocument): ScriptDocumentSummary => {
  const { content, ...metadata } = document
  return { ...metadata, hasContent: /\S/.test(content), excerpt: scriptDocumentExcerpt(content) }
}

/**
 * A write already returned the document: put the body under its new version
 * and patch the summaries in place, so neither the list nor the body is
 * fetched again. Lists that do not hold this document are left alone.
 */
export const writeBackScriptDocument = (client: QueryClient, document: ScriptDocument): void => {
  client.setQueryData(screenwritingKeys.documentBody(document.id, document.version), { item: document })
  const summary = summarizeScriptDocument(document)
  const replace = (items: ScriptDocumentSummary[]) => items.some(item => item.id === document.id)
    ? items.map(item => item.id === document.id && item.version <= summary.version ? summary : item)
    : items
  client.setQueryData<{ items: ScriptDocumentSummary[] }>(screenwritingKeys.documents(document.scriptId),
    current => current ? { ...current, items: replace(current.items) } : current)
  client.setQueryData<{ item: ScriptOverview }>(screenwritingKeys.overview(document.scriptId),
    current => current ? { ...current, item: { ...current.item, documents: replace(current.item.documents) } } : current)
}
