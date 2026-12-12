import type { QueryClient, QueryKey } from '@tanstack/react-query'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import type { StoryDocumentType } from '@mina/contracts/modules/series/story-document'

export const studioKeys = {
  all: ['series-studio'] as const,
  overview: (projectId: string) => [...studioKeys.all, 'project', projectId, 'overview'] as const,
  numbering: (projectId: string) => [...studioKeys.all, 'project', projectId, 'numbering'] as const,
  episodes: (projectId: string) => [...studioKeys.all, 'project', projectId, 'episodes'] as const,
  scriptBatches: (projectId: string) => [...studioKeys.all, 'project', projectId, 'script-batches'] as const,
  episode: (episodeId: string) => [...studioKeys.all, 'episode', episodeId] as const,
  episodeAssets: (episodeId: string) => [...studioKeys.episode(episodeId), 'assets'] as const,
  /**
   * Prefix over every episode's own rows. A story asset is shared by the whole project, so a
   * change to one can affect any episode's reading of it without naming an episode.
   */
  episodesRoot: () => [...studioKeys.all, 'episode'] as const,
  documents: (scope: AssetScope, docType: StoryDocumentType, episodeId?: string) =>
    [...studioKeys.all, 'documents', scope.type, scope.id, docType, episodeId ?? 'scope'] as const,
  document: (documentId: string) => [...studioKeys.all, 'document', documentId] as const,
  /** A body is immutable per version: cached by (id, version) and never refetched. */
  body: (documentId: string, version: number) => [...studioKeys.all, 'document', documentId, 'body', version] as const,
  revisions: (documentId: string) => [...studioKeys.all, 'document', documentId, 'revisions'] as const,
  history: (documentId: string) => [...studioKeys.all, 'document', documentId, 'history'] as const,
  version: (documentId: string, version: number) =>
    [...studioKeys.all, 'document', documentId, 'version', version] as const,
  diff: (documentId: string, fromVersion: number, toVersion: number) =>
    [...studioKeys.all, 'document', documentId, 'diff', fromVersion, toVersion] as const,
  proposal: (documentId: string, proposalId: string) =>
    [...studioKeys.all, 'document', documentId, 'proposal', proposalId] as const,
}

/**
 * One project's structural state after a batch, split or numbering change:
 * run state, batch rows, the episode rail and the master script slot.
 * Cached document bodies are per version and never part of it.
 */
export const studioInvalidationKeys = (projectId: string): QueryKey[] => [
  studioKeys.overview(projectId),
  studioKeys.scriptBatches(projectId),
  studioKeys.episodes(projectId),
  studioKeys.numbering(projectId),
  studioKeys.documents({ id: projectId, type: 'project' }, 'master_script'),
  studioKeys.episodesRoot(),
]

/**
 * Everything the studio caches except document bodies, which are immutable per
 * version: the refresh a settled turn or a rare structural action always did.
 */
export const refreshStudioExceptBodies = (client: QueryClient): Promise<unknown> => client.invalidateQueries({
  queryKey: studioKeys.all,
  predicate: query => !(query.queryKey[1] === 'document' && query.queryKey[3] === 'body'),
})

export const refreshStudioProject = (client: QueryClient, projectId: string): Promise<unknown> =>
  Promise.all(studioInvalidationKeys(projectId).map(queryKey => client.invalidateQueries({ queryKey })))

/** Every cached slot list that holds this document, wherever it is shown; never other documents. */
export const refreshStudioDocumentSlots = (client: QueryClient, documentId: string): Promise<unknown> => Promise.all([
  client.invalidateQueries({ queryKey: [...studioKeys.all, 'documents'],
    predicate: query => (query.state.data as { items?: Array<{ id: string }> } | undefined)?.items?.some(item => item.id === documentId) ?? false }),
  client.invalidateQueries({ queryKey: studioKeys.document(documentId), predicate: query => query.queryKey[3] !== 'body' }),
])
