/** TanStack Query keys, hooks, and error classification helpers for `@hua/ui-documents`. */
import { QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CanvasId } from '@hua/ids'
import type {
  BasisStaleness,
  CreateDocumentInput,
  DocumentContent,
  DocumentErrorCode,
  DocumentId,
  DocumentKind,
  DocumentScope,
  DocumentVersion,
  DocumentVersionMeta,
  DocumentView,
  ReadDocumentOptions,
  SaveDocumentOptions,
} from '@hua/documents/types'
import type { DocumentsLocaleKey } from './locales.ts'

/** Minimal canvas summary needed for document scope selection. */
export interface DocumentCanvasSummary {
  readonly id: CanvasId
  readonly title: string
}

/** Remote document and canvas-scope operations consumed by the Documents workspace. */
export interface DocumentsActions {
  listCanvases(): Promise<readonly DocumentCanvasSummary[]>
  listDocuments(scope: DocumentScope, filter?: { readonly kind?: DocumentKind }): Promise<readonly DocumentView[]>
  readDocument(id: DocumentId, options?: ReadDocumentOptions): Promise<DocumentContent>
  createDocument(scope: DocumentScope, input: CreateDocumentInput): Promise<DocumentView>
  saveDocument(id: DocumentId, content: string, options: SaveDocumentOptions): Promise<DocumentVersion>
  history?(id: DocumentId): Promise<readonly DocumentVersionMeta[]>
  staleness?(id: DocumentId): Promise<BasisStaleness>
}

/** Variables for creating a new document. */
export interface CreateDocumentVariables {
  readonly scope: DocumentScope
  readonly input: CreateDocumentInput
}

/** Variables for saving an edited document with optimistic concurrency version check. */
export interface SaveDocumentVariables {
  readonly id: DocumentId
  readonly content: string
  readonly options: SaveDocumentOptions
}

const KNOWN_DOC_ERROR_CODES: readonly DocumentErrorCode[] = [
  'HUA_DOC_NOT_FOUND',
  'HUA_DOC_VERSION_NOT_FOUND',
  'HUA_DOC_VERSION_CONFLICT',
  'HUA_DOC_INVALID_RANGE',
  'HUA_DOC_INVALID_BASIS',
  'HUA_DOC_STORAGE_FAILED',
]

const ERROR_CODE_MAP: Readonly<Record<DocumentErrorCode, DocumentsLocaleKey>> = {
  HUA_DOC_NOT_FOUND: 'errorNotFound',
  HUA_DOC_VERSION_NOT_FOUND: 'errorVersionNotFound',
  HUA_DOC_VERSION_CONFLICT: 'errorConflict',
  HUA_DOC_INVALID_RANGE: 'errorInvalidRange',
  HUA_DOC_INVALID_BASIS: 'errorInvalidBasis',
  HUA_DOC_STORAGE_FAILED: 'errorStorage',
}

/**
 * Extract a known `HUA_DOC_*` error code from a thrown remote or local error.
 * @param error - Unknown error value thrown by a query or mutation.
 * @returns Matching `DocumentErrorCode`, or `undefined` when unrecognized.
 */
export function extractDocumentErrorCode(error: unknown): DocumentErrorCode | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    const code = error.code
    if ((KNOWN_DOC_ERROR_CODES as readonly string[]).includes(code)) {
      return code as DocumentErrorCode
    }
  }
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  for (const code of KNOWN_DOC_ERROR_CODES) {
    if (message.includes(code)) return code
  }
  return undefined
}

/**
 * Check whether an error represents an optimistic concurrency `HUA_DOC_VERSION_CONFLICT`.
 * @param error - Error thrown by `documents.save`.
 * @returns True when the error code or message carries `HUA_DOC_VERSION_CONFLICT`.
 */
export function isDocumentVersionConflict(error: unknown): boolean {
  return extractDocumentErrorCode(error) === 'HUA_DOC_VERSION_CONFLICT'
}

/**
 * Map a document error to its localized message key.
 * @param error - Unknown error thrown by a document action.
 * @returns Locale key in `DocumentsLocaleKey`.
 */
export function mapDocumentErrorKey(error: unknown): DocumentsLocaleKey {
  const code = extractDocumentErrorCode(error)
  return code ? ERROR_CODE_MAP[code] : 'errorGeneric'
}

/**
 * Build a canvas-level `DocumentScope` for a canvas summary.
 * @param canvas - Canvas summary returned by `canvas.list`.
 * @returns Canvas document scope.
 */
export function resolveCanvasDocumentScope(canvas: Pick<DocumentCanvasSummary, 'id'>): DocumentScope {
  return { kind: 'canvas', id: canvas.id }
}

/**
 * Compare two document scopes for structural equality.
 * @param a - First scope.
 * @param b - Second scope.
 * @returns True when kind and id match.
 */
export function isSameDocumentScope(a: DocumentScope | undefined, b: DocumentScope | undefined): boolean {
  if (!a || !b) return false
  return a.kind === b.kind && a.id === b.id
}

/**
 * Create a TanStack Query client tuned for `@hua/ui-documents`.
 * @returns Fresh `QueryClient` with retries disabled for deterministic remote error handling.
 */
export function createDocumentsQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: false,
      },
    },
  })
}

/** Query keys for `@hua/ui-documents`. */
export const documentsKeys = {
  all: ['hua', 'documents'] as const,
  canvases: () => ['hua', 'documents', 'canvases'] as const,
  lists: () => ['hua', 'documents', 'list'] as const,
  list: (scope: DocumentScope, kind?: DocumentKind) =>
    ['hua', 'documents', 'list', scope.kind, scope.id, kind ?? 'all'] as const,
  contents: () => ['hua', 'documents', 'content'] as const,
  content: (id: DocumentId) => ['hua', 'documents', 'content', id] as const,
  staleness: (id: DocumentId) => ['hua', 'documents', 'staleness', id] as const,
}

/**
 * Query available canvas workspaces for scope selection.
 * @param actions - Remote document actions.
 * @returns TanStack Query result with canvas summaries.
 */
export function useCanvasScopesQuery(actions: DocumentsActions) {
  return useQuery({
    queryKey: documentsKeys.canvases(),
    queryFn: () => actions.listCanvases(),
  })
}

/**
 * Query documents within the selected scope and optional kind filter.
 * @param actions - Remote document actions.
 * @param scope - Active document scope.
 * @param kind - Optional kind filter (`script`, `storyboard`, `text`).
 * @returns TanStack Query result with document summaries.
 */
export function useDocumentsListQuery(
  actions: DocumentsActions,
  scope: DocumentScope | undefined,
  kind?: DocumentKind,
) {
  return useQuery({
    queryKey: scope ? documentsKeys.list(scope, kind) : ['hua', 'documents', 'list', 'none'],
    enabled: Boolean(scope),
    queryFn: () => {
      if (!scope) return Promise.resolve([])
      return actions.listDocuments(scope, kind ? { kind } : undefined)
    },
  })
}

/**
 * Query full content and metadata of the selected document.
 * @param actions - Remote document actions.
 * @param id - Selected document id.
 * @returns TanStack Query result with `DocumentContent`.
 */
export function useDocumentContentQuery(actions: DocumentsActions, id: DocumentId | undefined) {
  return useQuery({
    queryKey: id ? documentsKeys.content(id) : ['hua', 'documents', 'content', 'none'],
    enabled: Boolean(id),
    queryFn: () => {
      if (!id) return Promise.reject(new Error('HUA_DOC_NOT_FOUND'))
      return actions.readDocument(id)
    },
  })
}

/**
 * Query upstream staleness for the selected document when supported by actions.
 * @param actions - Remote document actions.
 * @param id - Selected document id.
 * @returns TanStack Query result with `BasisStaleness`.
 */
export function useDocumentStalenessQuery(actions: DocumentsActions, id: DocumentId | undefined) {
  const hasStaleness = typeof actions.staleness === 'function'
  return useQuery({
    queryKey: id ? documentsKeys.staleness(id) : ['hua', 'documents', 'staleness', 'none'],
    enabled: Boolean(id) && hasStaleness,
    queryFn: () => {
      if (!id || !actions.staleness) return Promise.resolve({ stale: false, changes: [] })
      return actions.staleness(id)
    },
  })
}

/**
 * Mutation creating a new document and refreshing list queries.
 * @param actions - Remote document actions.
 * @returns TanStack Mutation handle.
 */
export function useCreateDocumentMutation(actions: DocumentsActions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ scope, input }: CreateDocumentVariables) => actions.createDocument(scope, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: documentsKeys.lists() })
    },
  })
}

/**
 * Mutation saving a document with `expectedVersion` and refreshing list/content caches on success.
 * @param actions - Remote document actions.
 * @returns TanStack Mutation handle.
 */
export function useSaveDocumentMutation(actions: DocumentsActions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, content, options }: SaveDocumentVariables) => actions.saveDocument(id, content, options),
    onSuccess: (saved) => {
      void queryClient.invalidateQueries({ queryKey: documentsKeys.lists() })
      void queryClient.invalidateQueries({ queryKey: documentsKeys.content(saved.documentId) })
      void queryClient.invalidateQueries({ queryKey: documentsKeys.staleness(saved.documentId) })
    },
  })
}
