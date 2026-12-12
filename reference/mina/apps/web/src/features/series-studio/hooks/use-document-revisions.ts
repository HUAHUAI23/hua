import { useQuery } from '@tanstack/react-query'

import { listStoryDocumentRevisions } from '../api/story-documents.client'
import { studioKeys } from '../api/studio-keys'

/**
 * Older saved versions of one document. Every chain run and every hand
 * save writes a revision, so this is the record of how a script got to
 * where it is — the current version is the document itself.
 */
export const useDocumentRevisions = (documentId: string | undefined, version: number | undefined) =>
  useQuery({
    enabled: Boolean(documentId),
    queryFn: ({ signal }) => listStoryDocumentRevisions(documentId ?? '', {}, signal),
    // The current version is part of the key: a new save must not be
    // served the list that predates it.
    queryKey: [...studioKeys.revisions(documentId ?? 'none'), version ?? 0],
    select: (response) => response.items,
  })
