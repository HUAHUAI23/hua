/**
 * Script document lists and overviews carry summaries (no body); the
 * workbench reads one body at a time from `GET /api/script-documents/:id`.
 * Mocks keep full documents as their state and serve both shapes from it.
 */
export const scriptDocumentSummary = <T extends { content: string }>({ content, ...rest }: T) =>
  ({ ...rest, hasContent: /\S/.test(content), excerpt: content.slice(0, 160) })

export const scriptDocumentSummaries = <T extends { content: string }>(documents: readonly T[]) => documents.map(scriptDocumentSummary)

/** The document id when `path` is a body read of one script document. */
export const scriptDocumentBodyId = (method: string, path: string): string | undefined =>
  method === 'GET' ? /^\/api\/script-documents\/([^/]+)$/.exec(path)?.[1] : undefined
