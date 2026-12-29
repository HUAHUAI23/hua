/** TanStack Query keys, hooks, and Host action contract for `@hua/ui-playbooks`. */
import type { SoundtrackList, WritingFocus } from '../types.ts'
import type { CanvasListValue } from '@hua/canvas-yjs/types'
import type { AssetView } from '@hua/story-assets/types'
import type { ChainRunId, ChainSnapshot, RemoteChainOutcome } from '@hua/chains/types'
import { QueryClient, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { BasisStaleness, BasisRef, DocumentContent, DocumentId, DocumentVersionMeta, DocumentScope, DocumentView } from '@hua/documents/types'
import type {
  ComposeProject,
  ComposeProgress,
  ComposeTarget,
  ComposeSaveResult,
  ComposeInput,
  ComposeMaterialsRequest,
  ComposeMaterialsResult,
  ComposeReply,
  ComposeScope,
} from '@hua/compose/types'
import type { LocalUploadMedia } from '@hua/contracts'
import type { CanvasId, ProjectId } from '@hua/ids'
import type {
  AutoWriteQuote,
  AutoWriteRequest,
  AutoWriteView,
  WritingModel, WorkExport, WorkExportOptions,
  CreateScriptInput, CreateFromTextInput, ScriptChange,
  Edit,
  Quote,
  RequestId,
  RunId,
  RunView,
  MethodDefinition,
  MethodId,
  MethodSnapshot,
  MethodPage,
  PublishMethodInput,
  Page,
  PageOf,
  PlaybookWatchFrame,
  PlaybookWatchRequest,
  Position,
  ScriptId,
  ScriptSummary,
  ReopenPreview,
  ReopenTarget,
  ScriptView,
  Step,
  WritingFrame,
} from '@hua/playbooks/types'

/** Minimal canvas metadata needed for workspace scope selection and conversation retention. */
export interface PlaybookCanvasSummary {
  readonly id: CanvasId
  readonly projectId?: ProjectId
  readonly title: string
  readonly sessionId?: SessionId
}

/** Target payload for cross-panel navigation into the Playbooks workbench. */
export interface PlaybookNavigateTarget {
  readonly canvasId?: CanvasId
  readonly position?: Position
  readonly view?: 'scripts' | 'methods' | 'script'
  readonly scriptId?: ScriptId
  readonly methodId?: MethodId
  readonly scope?: DocumentScope
}

/** 成片工作台按当前项目执行的 Host 操作。 */
export interface ComposeActions {
  audio(canvasId: CanvasId): Promise<SoundtrackList>
  insertAudio(canvasId: CanvasId, media: LocalUploadMedia & { name: string }, x: number): Promise<void>
  watch(owner: ComposeProject, signal: AbortSignal): AsyncIterable<readonly ComposeProgress[]>
  onReset(listener: () => void): () => void
  cancel(target: ComposeTarget): Promise<string>
  save(target: ComposeTarget): Promise<ComposeSaveResult>
  exportMaterials(request: ComposeMaterialsRequest): Promise<ComposeMaterialsResult>
  plan(scope: ComposeScope): Promise<ComposeReply>
  validate(input: ComposeInput): Promise<ComposeReply>
  create(input: ComposeInput, key: string): Promise<ComposeReply>
}

/** Host remote and client navigation operations consumed by `PlaybooksWorkspace`. */
export interface PlaybooksActions {
  readonly compose?: ComposeActions
  listStoryAssets(scope: DocumentScope): Promise<readonly Pick<AssetView, 'type' | 'name' | 'description' | 'refKey'>[]>
  directory?(): Promise<CanvasListValue>
  listCanvases(): Promise<readonly PlaybookCanvasSummary[]>
  listScripts(scope: DocumentScope, page?: Page): Promise<PageOf<ScriptSummary>>
  readScript(id: ScriptId, focus?: Position): Promise<ScriptView>
  createScript(scope: DocumentScope, input: CreateScriptInput): Promise<ScriptView>
  listModels?(scope: DocumentScope): Promise<readonly WritingModel[]>
  listMethods(scope: DocumentScope, page?: Page): Promise<MethodPage>
  copyMethod(scope: DocumentScope, id: MethodId, name: string): Promise<MethodSnapshot>
  renameMethod(scope: DocumentScope, id: MethodId, name: string): Promise<MethodSnapshot>
  deleteMethod(scope: DocumentScope, id: MethodId): Promise<void>
  setDefaultMethod(scope: DocumentScope, id: MethodId | null): Promise<void>
  previewMethodImport(scope: DocumentScope, json: string): Promise<MethodDefinition>
  readMethod(id: MethodId): Promise<MethodSnapshot>
  publishMethod(scope: DocumentScope, definition: PublishMethodInput): Promise<MethodSnapshot>
  listSourceDocuments(scope: DocumentScope): Promise<readonly DocumentView[]>
  createFromText(scope: DocumentScope, input: CreateFromTextInput): Promise<ScriptView>
  /** 保存作者对稿件的修改，返回新版本。 */
  saveSource(id: DocumentId, content: string, expectedVersion: number): Promise<BasisRef>
  updateScript(edit: Edit, change: ScriptChange): Promise<ScriptView>
  removeScript(edit: Edit): Promise<void>
  /** 画布面板最近显示过的画布，本次运行还没打开过时为 `undefined`。 */
  currentCanvas?(): CanvasId | undefined
  readChainOutcome(session: SessionId, id: ChainRunId): Promise<RemoteChainOutcome | null>
  readDraft(id: DocumentId, version?: number): Promise<DocumentContent>
  draftStaleness(id: DocumentId): Promise<BasisStaleness>
  draftHistory(id: DocumentId): Promise<readonly DocumentVersionMeta[]>
  restoreDraft(id: DocumentId, version: number, expectedVersion: number): Promise<void>
  estimate(step: Step): Promise<Quote>
  estimateAutoWrite(request: AutoWriteRequest): Promise<AutoWriteQuote>
  startAutoWrite(request: AutoWriteRequest, quoteId: Quote['id'], requestId: RequestId): Promise<AutoWriteView>
  stopAutoWrite(scriptId: ScriptId, autoWriteId: AutoWriteView['id']): Promise<ScriptView>
  /** 打开缺价模型的价格设置。 */
  openModelPrice: (modelKey: string) => void
  run(step: Step, quoteId: Quote['id'], requestId: RequestId): Promise<RunView>
  cancel(runId: RunId): Promise<RunView>
  reconcile(runId: RunId): Promise<RunView>
  decide(edit: Edit, runId: RunId, action: 'adopt' | 'reject' | { readonly restore: RunId }): Promise<ScriptView>
  exportWork(id: ScriptId, options: WorkExportOptions): Promise<WorkExport>
  handoff(id: ScriptId, episode: number | null): Promise<BasisRef>
  watchChain(sessionId: SessionId, id: ChainRunId, signal: AbortSignal): AsyncIterable<ChainSnapshot>
  amend(step: Step, draft: BasisRef): Promise<ScriptView>
  previewReopen(target: ReopenTarget): Promise<ReopenPreview>
  reopen(target: ReopenTarget, fingerprint: string): Promise<ScriptView>
  onDocumentUpdate?(listener: (id: DocumentId) => void): () => void
  followWriting?(this: void, session: SessionId, focus: WritingFocus, signal: AbortSignal): AsyncIterable<boolean>
  selectionConversation?(session: SessionId): import('./selection.ts').SelectionConversation | undefined
  showPlaceholder?(session: SessionId, text: string): () => void
  watchScript?(request: PlaybookWatchRequest, signal: AbortSignal): AsyncIterable<PlaybookWatchFrame>
  /** 正在写的正文、思考和进度。首帧为当前全文，断开后重新订阅即可恢复。 */
  watchWriting?(id: ScriptId, signal: AbortSignal): AsyncIterable<WritingFrame>
  ensureWritingSession?(projectId: ProjectId, signal: AbortSignal): Promise<{ readonly sessionId: SessionId }>
  ensureMainSession?(canvasId: CanvasId, signal: AbortSignal): Promise<{ readonly sessionId: SessionId }>
  retainSession?(sessionId: SessionId): SessionReference
  openCanvas(canvasId?: CanvasId): void
  openDocuments?(scope?: DocumentScope, documentId?: DocumentId): void
  onNavigate?(listener: (target: PlaybookNavigateTarget) => void): () => void
  onReset?(listener: () => void): () => void
}

/** Variables for creating a new script. */
export interface CreateScriptVariables {
  readonly scope: DocumentScope
  readonly input: CreateScriptInput | CreateFromTextInput
}

/**
 * @param actions - 工作台 Host 接口。
 * @param scope - 当前方法或作品的作用域，未指定模型的作品无需加载。
 * @returns 可供步骤选用的本机对话模型。
 */
export function useWritingModels(actions: PlaybooksActions, scope?: DocumentScope) {
  return useQuery({
    queryKey: ['hua', 'playbooks', 'models', scope?.kind, scope?.id],
    enabled: !!scope,
    queryFn: () => scope && actions.listModels ? actions.listModels(scope) : [],
  })
}

const scriptLists = ['hua', 'playbooks', 'scripts'] as const

/** Hierarchical TanStack Query keys for the Playbooks client plugin. */
export const playbooksKeys = {
  all: ['hua', 'playbooks'] as const,
  clips: (id: CanvasId) => ['hua', 'playbooks', 'clips', id] as const,
  canvases: () => ['hua', 'playbooks', 'canvases'] as const,
  scriptLists,
  scripts: (scope: DocumentScope | undefined) => [...scriptLists, scope?.kind ?? 'none', scope?.id ?? 'none'] as const,
  script: (id: ScriptId | undefined, focusKey?: string) => ['hua', 'playbooks', 'script', id ?? 'none', focusKey ?? 'default'] as const,
  methods: (scope: DocumentScope | undefined) => ['hua', 'playbooks', 'methods', scope?.kind ?? 'none', scope?.id ?? 'none'] as const,
  method: (id: MethodId | undefined) => ['hua', 'playbooks', 'method', id ?? 'none'] as const,
  sources: (scope: DocumentScope | undefined) => ['hua', 'playbooks', 'sources', scope?.kind ?? 'none', scope?.id ?? 'none'] as const,
}

/**
 * Create a QueryClient configured for local Host RPC queries with deterministic test behavior.
 * @returns Configured `QueryClient` instance.
 */
export function createPlaybooksQueryClient(): QueryClient {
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

/**
 * Query available canvas workspaces for scope selection.
 * @param actions - Playbooks client actions.
 * @returns TanStack Query result of canvas summaries.
 */
export function useCanvasScopesQuery(actions: PlaybooksActions) {
  return useQuery({
    queryKey: playbooksKeys.canvases(),
    queryFn: () => actions.listCanvases(),
  })
}

/**
 * Paginated query for script summaries in the active scope.
 * @param actions - Playbooks client actions.
 * @param scope - Active document scope.
 * @param projects - 全部工作区按同一时间和 ID 游标取下一页。
 * @returns TanStack infinite query result.
 */
export function useScriptsPagesQuery(actions: PlaybooksActions, scope: DocumentScope | undefined, projects?: readonly ProjectId[]) {
  return useInfiniteQuery({
    queryKey: projects ? [...scriptLists, 'all', projects] : playbooksKeys.scripts(scope),
    enabled: !!projects?.length || scope !== undefined,
    initialPageParam: undefined as Page | undefined,
    queryFn: async ({ pageParam }): Promise<PageOf<ScriptSummary>> => {
      if (projects?.length) {
        const limit = 20
        const result = await Promise.all(projects.map(id => actions.listScripts({ kind: 'project', id }, { ...pageParam, limit })))
        const rows = result.flatMap(page => page.items).sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id))
        const items = rows.slice(0, limit)
        const last = items.at(-1)
        return last && (rows.length > limit || result.some(page => page.next))
          ? { items, next: { before: { id: last.id, updatedAt: last.updatedAt } } } : { items }
      }
      if (!scope) return Promise.resolve({ items: [] } as PageOf<ScriptSummary>)
      return actions.listScripts(scope, pageParam)
    },
    getNextPageParam: (lastPage) => lastPage.next,
  })
}

/**
 * Paginated query for published method summaries in the active scope.
 * @param actions - Playbooks client actions.
 * @param scope - Active document scope.
 * @param enabled - Whether loading should run immediately.
 * @returns TanStack infinite query result.
 */
export function useMethodsPagesQuery(
  actions: PlaybooksActions,
  scope: DocumentScope | undefined,
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: playbooksKeys.methods(scope),
    enabled: enabled && scope !== undefined,
    initialPageParam: undefined as Page | undefined,
    queryFn: ({ pageParam }) => {
      if (!scope) return Promise.resolve({ items: [] } as MethodPage)
      return actions.listMethods(scope, pageParam)
    },
    getNextPageParam: (lastPage) => lastPage.next,
  })
}

/**
 * Query a single published method snapshot by id.
 * @param actions - Playbooks client actions.
 * @param methodId - Method snapshot identifier.
 * @returns TanStack query result.
 */
export function useMethodSnapshotQuery(actions: PlaybooksActions, methodId: MethodId | undefined) {
  return useQuery({
    queryKey: playbooksKeys.method(methodId),
    enabled: methodId !== undefined,
    queryFn: () => {
      if (!methodId) throw new Error('HUA_PLY_NOT_FOUND')
      return actions.readMethod(methodId)
    },
  })
}

/**
 * Query eligible DOC source documents (`text` and `script`) in the active scope.
 * @param actions - Playbooks client actions.
 * @param scope - Active document scope.
 * @param enabled - Whether the query should execute.
 * @returns TanStack query result.
 */
export function useSourceDocumentsQuery(
  actions: PlaybooksActions,
  scope: DocumentScope | undefined,
  enabled = true,
) {
  return useQuery({
    queryKey: playbooksKeys.sources(scope),
    enabled: enabled && scope !== undefined,
    queryFn: () => {
      if (!scope) return Promise.resolve([] as readonly DocumentView[])
      return actions.listSourceDocuments(scope)
    },
  })
}

/**
 * Query a script view snapshot by id and optional focused position.
 * @param actions - Playbooks client actions.
 * @param scriptId - Script identifier.
 * @param focus - Optional focused step position.
 * @returns TanStack query result.
 */
export function useScriptViewQuery(
  actions: PlaybooksActions,
  scriptId: ScriptId | undefined,
  focus?: Position,
) {
  const focusKey = focus ? `${focus.stageId}:${focus.stepId}:${String(focus.episode)}` : 'default'
  return useQuery({
    queryKey: playbooksKeys.script(scriptId, focusKey),
    enabled: scriptId !== undefined,
    queryFn: () => {
      if (!scriptId) throw new Error('HUA_PLY_NOT_FOUND')
      return actions.readScript(scriptId, focus)
    },
  })
}

/**
 * Mutation creating a script and invalidating the active scope's script list.
 * @param actions - Playbooks client actions.
 * @returns TanStack mutation result.
 */
export function useCreateScriptMutation(actions: PlaybooksActions) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ scope, input }: CreateScriptVariables) => 'text' in input
      ? actions.createFromText(scope, input) : actions.createScript(scope, input),
    onSuccess: created => {
      queryClient.setQueryData(playbooksKeys.script(created.id), created)
      void queryClient.invalidateQueries({ queryKey: scriptLists })
    },
  })
}

/**
 * @param actions - 工作台报价入口。
 * @param request - 当前可见的连写范围。
 * @param enabled - 当前能否请求报价。
 * @param auto - 暂停的任务，同一修订上的重试也需刷新报价。
 * @returns 只在当前范围估价完成后提供可执行的报价。
 */
export function useAutoWriteQuote(
  actions: Pick<PlaybooksActions, 'estimateAutoWrite'>, request: AutoWriteRequest, enabled: boolean, auto?: AutoWriteView,
) {
  const query = useQuery({
    queryKey: ['hua-playbooks', 'autoWriteQuote', request, auto?.id, auto?.state],
    queryFn: () => actions.estimateAutoWrite(request),
    enabled,
    retry: false,
    staleTime: 0,
  })
  const data = query.data
  const quote = enabled && query.isSuccess && !query.isFetching && data
    && data.request.scriptId === request.scriptId && data.request.stageId === request.stageId
    && data.request.expectedRevision === request.expectedRevision && data.request.toEpisode === request.toEpisode
    && data.toEpisode === request.toEpisode ? data : undefined
  return { quote, error: query.error, isLoading: query.isFetching, refetch: query.refetch }
}
