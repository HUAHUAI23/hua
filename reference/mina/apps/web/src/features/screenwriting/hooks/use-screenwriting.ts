import { useInfiniteQuery,useMutation,useQuery,useQueryClient } from '@tanstack/react-query'
import { useEffect,useRef } from 'react'
import type {
AdvanceScriptStageInput,
RunScriptStepInput,
CreateScriptInput,
PlaybookStage,
ScriptCheckpointPageQuery,
ReopenScriptStageInput,
ScriptDocument,
ScriptOverview,
ScriptPlaybookModule,
ScriptSelectionAssistantInput,
UpdateScriptInput,ScriptRevalidateRequest,ScriptRollbackPreviewRequest,ScriptRollbackRequest,ReviseScriptDocumentInput
} from '@mina/contracts/modules/screenwriting'

import { screenwritingKeys } from '../api/keys'
import { screenwritingClient } from '../api/screenwriting.client'
import { ScriptChecksPolling } from '../domain/checks-polling'
import { TaskStatusPolling } from '../../../lib/task-status-polling'
import { isExpiredCheckpoint, isExpiredProposal } from './history-cache'
import { refreshScreenwritingExceptBodies, refreshScriptTargets, writeBackScriptDocument } from '../domain/script-refresh'
import { relaxWhileRealtime, useScriptRealtimeConnected } from '../domain/script-realtime'
import { slowWhileHidden } from '../../../lib/realtime-connectivity'

const useScreenwritingInvalidation = () => {
  const client = useQueryClient()
  return {
    /** Rare feature-wide actions: everything as before, except bodies cached per version. */
    all: () => refreshScreenwritingExceptBodies(client),
    /** One script's state after a structural action, plus the script list that shows its progress. */
    script: (scriptId: string) => Promise.all([
      client.invalidateQueries({ queryKey: screenwritingKeys.script(scriptId) }),
      client.invalidateQueries({ queryKey: screenwritingKeys.scripts() }),
    ]),
  }
}

export const useScriptChecks = (scriptId: string, stage: number, enabled: boolean) => {
  const invalidate = useScreenwritingInvalidation()
  const client = useQueryClient()
  const previous = useRef({ scope: '', status: '' })
  const polling = useRef(new ScriptChecksPolling())
  const realtime = useScriptRealtimeConnected(scriptId)
  const success = () => invalidate.script(scriptId)
  const query = useQuery({ enabled, queryKey: screenwritingKeys.checks(scriptId, stage),
    queryFn: ({ signal }) => screenwritingClient.stages.pollChecks(scriptId, stage, signal), retry: false,
    // Live events carry check results; polling is the safety net for a missed one.
    refetchInterval: query => slowWhileHidden(relaxWhileRealtime(polling.current.interval(`${scriptId}:${stage}`, query.state), realtime, query.state.status === 'error')),
    refetchIntervalInBackground: true })
  const status = query.data?.stageRun.status
  useEffect(() => {
    if (!status) return
    const scope = `${scriptId}:${stage}`
    if (previous.current.scope === scope && previous.current.status === 'running' && status !== 'running') {
      // The checks response can observe completion even if the initial steps
      // request failed and the browser never saw a running step record.
      void refreshScriptTargets(client, scriptId, ['overview', 'steps', 'messages', 'documents'])
    }
    previous.current = { scope, status }
  }, [client, scriptId, stage, status])
  return {
    query,
    revalidate: useMutation({ mutationFn: (input: ScriptRevalidateRequest) => screenwritingClient.stages.revalidate(scriptId, stage, input), onSuccess: success }),
  }
}

export const useScriptConfirmationHistory = (scriptId: string, enabled: boolean, filters: Pick<ScriptCheckpointPageQuery, 'search' | 'documentId'> = {}) => useInfiniteQuery({
  enabled: enabled && Boolean(scriptId),
  queryKey: [...screenwritingKeys.script(scriptId), 'confirmation-history', filters],
  initialPageParam: undefined as string | undefined,
  queryFn: ({ pageParam }) => screenwritingClient.stages.history(scriptId, { ...filters, ...(pageParam ? { cursor: pageParam } : {}) }),
  getNextPageParam: response => response.nextCursor,
  select: response => response.pages.flatMap(page => page.items),
})

export const useScriptCheckpointDetail = (scriptId: string, checkpointId: string | undefined, enabled: boolean) => {
  const client = useQueryClient()
  const query = useQuery({
    enabled: enabled && Boolean(checkpointId),
    queryKey: [...screenwritingKeys.script(scriptId), 'checkpoint', checkpointId],
    queryFn: () => screenwritingClient.stages.checkpoint(scriptId, checkpointId!),
    select: response => response.item,
    refetchOnMount: 'always',
    retry: (failures, error) => !isExpiredCheckpoint(error) && failures < 3,
  })
  useEffect(() => {
    if (isExpiredCheckpoint(query.error)) void client.invalidateQueries({ queryKey: [...screenwritingKeys.script(scriptId), 'confirmation-history'] })
  }, [client, query.error, scriptId])
  // React Query retains old data after a refetch error. An expired payload must
  // become unavailable even when its last successful read is still cached.
  return { ...query, data: isExpiredCheckpoint(query.error) ? undefined : query.data }
}

export const useScriptCheckpoints = (scriptId: string, stage: number, enabled: boolean) => {
  const invalidate = useScreenwritingInvalidation()
  return {
    query: useQuery({ enabled, queryKey: screenwritingKeys.checkpoints(scriptId, stage), queryFn: () => screenwritingClient.stages.checkpoints(scriptId, stage) }),
    preview: useMutation({ mutationFn: (input: ScriptRollbackPreviewRequest) => screenwritingClient.stages.previewRollback(scriptId, stage, input) }),
    restore: useMutation({ mutationFn: (input: ScriptRollbackRequest) => screenwritingClient.stages.rollback(scriptId, stage, input), onSettled: invalidate.all }),
  }
}

export const useScripts = () => {
  const invalidate = useScreenwritingInvalidation()
  const query = useQuery({ queryFn: screenwritingClient.scripts.list, queryKey: screenwritingKeys.scripts() })
  const create = useMutation({
    mutationFn: (input: CreateScriptInput) => screenwritingClient.scripts.create(input),
    onSuccess: invalidate.all,
  })
  const update = useMutation({
    mutationFn: ({ input, scriptId }: { input: UpdateScriptInput; scriptId: string }) => screenwritingClient.scripts.update(scriptId, input),
    onSuccess: invalidate.all,
  })
  const remove = useMutation({ mutationFn: screenwritingClient.scripts.delete, onSuccess: invalidate.all })
  return { create, data: query.data?.items ?? [], isLoading: query.isLoading, remove, update }
}

export const useScriptPlaybookChoices = (search: string, enabled: boolean) => useInfiniteQuery({
  enabled,
  initialPageParam: undefined as string | undefined,
  queryFn: ({ pageParam, signal }) => screenwritingClient.playbooks.choices({
    limit: 20,
    ...(pageParam ? { cursor: pageParam } : {}),
    ...(search.trim() ? { search: search.trim() } : {}),
  }, signal),
  queryKey: screenwritingKeys.playbookChoices(search.trim()),
  getNextPageParam: response => response.nextCursor,
})

export const useScriptOverview = (scriptId: string) => useQuery({
  queryFn: ({ signal }) => screenwritingClient.scripts.overview(scriptId, signal),
  queryKey: screenwritingKeys.overview(scriptId),
  select: (response) => response.item,
})

/** Summaries only: no body travels with the list. Read a body with `useScriptDocumentBody`. */
export const useScriptDocuments = (scriptId: string) => useQuery({
  queryFn: ({ signal }) => screenwritingClient.documents.list(scriptId, signal),
  queryKey: screenwritingKeys.documents(scriptId),
  select: (response) => response.items,
})

/**
 * The body of one listed document at its listed version. A version's body
 * never changes, so it is fetched once and reused; while a newer version
 * loads, the previous body of the same document stays on screen.
 */
export const useScriptDocumentBody = (document: { id: string; version: number } | undefined) => useQuery({
  enabled: Boolean(document),
  queryKey: screenwritingKeys.documentBody(document?.id ?? 'none', document?.version ?? 0),
  queryFn: ({ signal }) => screenwritingClient.documents.get(document!.id, signal),
  select: (response) => response.item,
  staleTime: Infinity,
  placeholderData: previous => previous?.item.id === document?.id ? previous : undefined,
})

export const useScriptSteps = (scriptId: string, stage: number) => {
  const client = useQueryClient()
  const previous = useRef({ scope: '', runningIds: [] as string[] })
  const polling = useRef(new TaskStatusPolling())
  const realtime = useScriptRealtimeConnected(scriptId)
  const query = useQuery({
    queryFn: ({ signal }) => screenwritingClient.stages.steps(scriptId, stage, signal),
    retry: false,
    queryKey: screenwritingKeys.steps(scriptId, stage),
    select: (response) => response.items,
    // Live events make the UI fast; polling makes a missed event recoverable.
    refetchInterval: query => slowWhileHidden(relaxWhileRealtime(polling.current.interval(`${scriptId}:${stage}`, query.state,
      query.state.data?.items.some(item => item.status === 'running') ?? false), realtime, query.state.status === 'error')),
    refetchIntervalInBackground: true,
  })
  useEffect(() => {
    if (!query.data) return
    const scope = `${scriptId}:${stage}`
    const runningIds = query.data.filter(item => item.status === 'running').map(item => item.id)
    const finished = previous.current.scope === scope && previous.current.runningIds.some(id => !runningIds.includes(id))
    previous.current = { scope, runningIds }
    if (finished) void refreshScriptTargets(client, scriptId, ['overview', 'checks', 'messages', 'documents'])
  }, [client, query.data, scriptId, stage])
  return query
}

export const useScriptOutputs = (scriptId: string, stepRunId?: string) => useQuery({
  enabled: Boolean(stepRunId),
  queryFn: () => screenwritingClient.stages.outputs(scriptId, stepRunId ?? ''),
  queryKey: screenwritingKeys.outputs(scriptId, stepRunId ?? 'none'),
  select: (response) => response.items,
})

export const useScriptMessages = (scriptId: string, stage: number, enabled: boolean) => useQuery({
  enabled,
  queryFn: () => screenwritingClient.stages.messages(scriptId, stage),
  queryKey: screenwritingKeys.messages(scriptId, stage),
  select: (response) => response.items,
})

export const useScriptStageActions = (scriptId: string, stage: number) => {
  const invalidate = useScreenwritingInvalidation()
  const client = useQueryClient()
  const success = () => invalidate.script(scriptId)
  const refreshFinishedStep = async () => {
    // Discard reads started during generation, then obtain post-commit state
    // before releasing the running button/editor lock. Never infer permission
    // to confirm from the creative response itself.
    const keys = [screenwritingKeys.overview(scriptId), screenwritingKeys.steps(scriptId, stage), screenwritingKeys.checks(scriptId, stage)]
    await Promise.all(keys.map(queryKey => client.cancelQueries({ queryKey })))
    await Promise.all(keys.map(queryKey => client.invalidateQueries({ queryKey })))
  }
  return {
    advance: useMutation({ mutationFn: (input: AdvanceScriptStageInput) => screenwritingClient.stages.advance(scriptId, stage, input), onSettled: invalidate.all }),
    gate: useMutation({ mutationFn: (totalEpisodes: number) => screenwritingClient.stages.gate(scriptId, totalEpisodes, stage), onSuccess: success }),
    reopen: useMutation({ mutationFn: (input: ReopenScriptStageInput) => screenwritingClient.stages.reopen(scriptId, stage, input), onSettled: invalidate.all }),
    /** Resumes a completed episode stage at the first episode it has not adopted yet. */
    extend: useMutation({ mutationFn: (expectedStateRevision: number) => screenwritingClient.stages.extend(scriptId, stage, expectedStateRevision), onSettled: invalidate.all }),
    appendEpisodes: useMutation({ mutationFn: (count: number) => screenwritingClient.stages.appendEpisodes(scriptId, count), onSettled: invalidate.all }),
    // A failed provider call can still persist a paused round and consume an
    // attempt. Refresh its recovery actions on both success and failure.
    run: useMutation({ mutationFn: (input: RunScriptStepInput) => screenwritingClient.stages.run(scriptId, stage, input),
      onSuccess: refreshFinishedStep,
      // Success already re-read overview, steps and checks. What the step wrote arrives as summaries
      // and proposals; untouched bodies are keyed by version and stay cached.
      onSettled: () => Promise.all([
        refreshScriptTargets(client, scriptId, ['script']),
        client.invalidateQueries({ queryKey: [...screenwritingKeys.all, 'document'], predicate: query => query.queryKey[3] !== 'body' }),
      ]) }),
    start: useMutation({ mutationFn: () => screenwritingClient.stages.start(scriptId, stage), onSuccess: success }),
  }
}

/**
 * A proposal and the version it was written on. The card that announces the
 * change and the review dialog that resolves it read the same two entries, so
 * opening the review costs nothing beyond what the card already fetched.
 */
export const useScriptProposal = (documentId?: string, proposalId?: string) => {
  const client = useQueryClient()
  const query = useQuery({
    enabled: Boolean(documentId && proposalId),
    queryFn: () => screenwritingClient.documents.proposal(documentId ?? '', proposalId ?? ''),
    queryKey: screenwritingKeys.proposals(documentId ?? 'none', proposalId ?? 'none'),
    select: response => response.item, refetchOnMount: 'always',
    retry: (failures, error) => !isExpiredProposal(error) && failures < 3,
  })
  useEffect(() => {
    if (documentId && isExpiredProposal(query.error)) void client.invalidateQueries({ queryKey: [...screenwritingKeys.document(documentId), 'draft-history'] })
  }, [client, documentId, query.error])
  return { ...query, data: isExpiredProposal(query.error) ? undefined : query.data }
}

export const useScriptDraftHistory = (documentId?: string, enabled = true) => useInfiniteQuery({
  enabled: enabled && Boolean(documentId),
  initialPageParam: undefined as string | undefined,
  queryKey: [...screenwritingKeys.document(documentId ?? 'none'), 'draft-history'],
  queryFn: ({ pageParam }) => screenwritingClient.documents.proposalHistory(documentId ?? '', pageParam),
  getNextPageParam: page => page.nextCursor,
})

export const useScriptDocumentVersion = (documentId?: string, version?: number) => useQuery({
  enabled: Boolean(documentId) && typeof version === 'number' && version > 0,
  queryFn: () => screenwritingClient.documents.version(documentId ?? '', version ?? 1),
  queryKey: screenwritingKeys.documentVersion(documentId ?? 'none', version ?? 0),
  select: (response) => response.item,
})

export const useScriptDocumentHistory = (documentId?: string, enabled = true) => {
  const query = useInfiniteQuery({
    enabled: enabled && Boolean(documentId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => screenwritingClient.documents.history(documentId ?? '', pageParam),
    queryKey: screenwritingKeys.documentHistory(documentId ?? 'none'),
    getNextPageParam: page => page.nextCursor,
  })
  return { ...query, data: query.data?.pages.flatMap(page => page.items) }
}

/** The episode list as an ordered set (docs/design/script-revision-sync §2.4). */
export const useEpisodeStructure = (scriptId: string, enabled: boolean) => {
  const invalidate = useScreenwritingInvalidation()
  const success = () => invalidate.script(scriptId)
  return {
    removed: useQuery({ enabled, queryFn: () => screenwritingClient.stages.removedEpisodes(scriptId), queryKey: screenwritingKeys.removedEpisodes(scriptId), select: data => data.items }),
    insert: useMutation({ mutationFn: (position: number) => screenwritingClient.stages.insertEpisode(scriptId, position), onSuccess: success }),
    move: useMutation({ mutationFn: (input: { episodeId: string; position: number }) => screenwritingClient.stages.moveEpisode(scriptId, input.episodeId, input.position), onSuccess: success }),
    change: useMutation({ mutationFn: (input: { episodeId: string; operation: 'remove' | 'restore' | 'split' | 'merge' }) => screenwritingClient.stages.changeEpisode(scriptId, input.episodeId, input.operation), onSuccess: success }),
  }
}

/** Episode list changes on the writing timeline, each undoable once. */
export const useEpisodeChanges = (scriptId: string, enabled: boolean) => {
  const invalidate = useScreenwritingInvalidation()
  return {
    list: useQuery({ enabled, queryFn: () => screenwritingClient.stages.episodeChanges(scriptId), queryKey: screenwritingKeys.episodeChanges(scriptId), select: data => data.items }),
    undo: useMutation({ mutationFn: (changeId: string) => screenwritingClient.stages.undoEpisodeChange(scriptId, changeId), onSuccess: () => invalidate.script(scriptId) }),
  }
}

/** Working changes, basis and staleness of every manuscript (docs/design/script-revision-sync). */
export const useScriptRevisions = (scriptId: string | undefined) => useQuery({
  enabled: Boolean(scriptId),
  queryFn: () => screenwritingClient.documents.revisions(scriptId!),
  queryKey: screenwritingKeys.revisions(scriptId ?? ''),
  select: data => data.items,
})

export const useDocumentActions = (scriptId: string) => {
  const invalidate = useScreenwritingInvalidation()
  const queryClient = useQueryClient()
  const writeBack = (result: unknown) => {
    const item = (result as { item?: Partial<ScriptDocument> } | undefined)?.item
    if (item && typeof item.content === 'string' && typeof item.scriptId === 'string' && typeof item.version === 'number') writeBackScriptDocument(queryClient, item as ScriptDocument)
  }
  // A body is immutable per version; refresh this document's history and proposals, never its cached bodies.
  const documentQueries = (documentId: string) => queryClient.invalidateQueries({ queryKey: screenwritingKeys.document(documentId),
    predicate: query => query.queryKey[3] !== 'body' })
  const success = (result: unknown, input: string | { documentId: string }) => {
    writeBack(result)
    return Promise.all([invalidate.script(scriptId), documentQueries(typeof input === 'string' ? input : input.documentId)])
  }
  return {
    assistSelection: useMutation({
      mutationFn: (input: { documentId: string; payload: ScriptSelectionAssistantInput }) =>
        screenwritingClient.documents.assistSelection(input.documentId, input.payload),
    }),
    apply: useMutation({ mutationFn: (input: { documentId: string; expectedCurrentVersion: number; proposalId: string; resolvedContent?: string }) => screenwritingClient.documents.apply(input.documentId, input.proposalId, input.expectedCurrentVersion, input.resolvedContent), onSuccess: success }),
    finalize: useMutation({ mutationFn: screenwritingClient.documents.finalize, onSuccess: success }),
    reject: useMutation({ mutationFn: (input: { documentId: string; proposalId: string }) => screenwritingClient.documents.reject(input.documentId, input.proposalId), onSuccess: success }),
    restore: useMutation({ mutationFn: (input: { documentId: string; expectedCurrentVersion: number; sourceVersion: number }) => screenwritingClient.documents.restore(input.documentId, input.sourceVersion, input.expectedCurrentVersion), onSuccess: success }),
    save: useMutation({ mutationFn: (input: { changeKind?: 'manual' | 'selection'; content: string; documentId: string; expectedVersion: number; title?: string }) => screenwritingClient.documents.save(input.documentId, {
      ...(input.changeKind ? { changeKind: input.changeKind } : {}),
      content: input.content, expectedVersion: input.expectedVersion, ...(input.title ? { title: input.title } : {}),
    }),
    // Autosave fires on every pause in typing: write the returned document back and re-read only
    // the small revision states, instead of refetching every manuscript of the script.
    // A first save after completion also moves the script back to drafting: then the overview and
    // the library row re-read too. Checks re-read because their staleness follows document versions.
    onSuccess: (result, input) => {
      writeBack(result)
      const drafting = queryClient.getQueryData<{ item: ScriptOverview }>(screenwritingKeys.overview(scriptId))?.item.script.status === 'drafting'
      return Promise.all([
        refreshScriptTargets(queryClient, scriptId, drafting ? ['revisions', 'checks'] : ['revisions', 'checks', 'overview']),
        drafting ? undefined : queryClient.invalidateQueries({ queryKey: screenwritingKeys.scripts() }),
        queryClient.invalidateQueries({ queryKey: screenwritingKeys.documentHistory(input.documentId) }),
      ])
    } }),
    adopt: useMutation({ mutationFn: (input: { documentId: string; expectedVersion: number }) => screenwritingClient.documents.adopt(input.documentId, input.expectedVersion), onSuccess: success }),
    discard: useMutation({ mutationFn: (input: { documentId: string; expectedVersion: number }) => screenwritingClient.documents.discard(input.documentId, input.expectedVersion), onSuccess: success }),
    revise: useMutation({ mutationFn: (input: { documentId: string } & ReviseScriptDocumentInput) => screenwritingClient.documents.revise(input.documentId, { purpose: input.purpose, instruction: input.instruction ?? '' }),
      onSuccess: (_result, input) => Promise.all([success(_result, input), queryClient.invalidateQueries({ queryKey: [...screenwritingKeys.script(scriptId), 'messages'] })]) }),
    acknowledge: useMutation({ mutationFn: (input: { documentId: string; upstreamIds?: string[] }) => screenwritingClient.documents.acknowledge(input.documentId, input.upstreamIds), onSuccess: success }),
    markReviewed: useMutation({ mutationFn: (input: { documentId: string }) => screenwritingClient.documents.markReviewed(input.documentId), onSuccess: success }),
    saveProposalDraft: useMutation({
      mutationFn: (input: { changeKind?: 'manual' | 'selection'; content: string; documentId: string; expectedUpdatedAt: string; proposalId: string }) => screenwritingClient.documents.saveProposalDraft(input.documentId, input.proposalId, {
        ...(input.changeKind ? { changeKind: input.changeKind } : {}), content: input.content, expectedUpdatedAt: input.expectedUpdatedAt,
      }),
      onSuccess: (result, input) => {
        queryClient.setQueryData(screenwritingKeys.proposals(input.documentId, input.proposalId), result)
        // The draft's own response is the new state; the document itself did not change.
        return Promise.all([
          refreshScriptTargets(queryClient, scriptId, ['revisions', 'checks']),
          queryClient.invalidateQueries({ queryKey: [...screenwritingKeys.document(input.documentId), 'draft-history'] }),
        ])
      },
    }),
  }
}

export const usePlaybooks = () => {
  const invalidate = useScreenwritingInvalidation()
  const query = useQuery({ queryFn: screenwritingClient.playbooks.list, queryKey: screenwritingKeys.playbooks() })
  return {
    query,
    create: useMutation({ mutationFn: screenwritingClient.playbooks.create, onSuccess: invalidate.all }),
    data: query.data?.items ?? [],
    delete: useMutation({ mutationFn: screenwritingClient.playbooks.delete, onSuccess: invalidate.all }),
    isLoading: query.isLoading,
    importPlaybook: useMutation({ mutationFn: screenwritingClient.playbooks.import, onSuccess: invalidate.all }),
    deactivate: useMutation({ mutationFn: screenwritingClient.playbooks.deactivate, onSuccess: invalidate.all }),
    setDefault: useMutation({ mutationFn: screenwritingClient.playbooks.setDefault, onSuccess: invalidate.all }),
    update: useMutation({ mutationFn: ({ input, playbookId }: { input: { description?: string; name?: string }; playbookId: string }) => screenwritingClient.playbooks.update(playbookId, input), onSuccess: invalidate.all }),
  }
}

export const usePlaybookEditor = (playbookId: string, locale: 'en' | 'zh-Hans', stageNumber: number) => {
  const invalidate = useScreenwritingInvalidation()
  const stage = useQuery({
    queryFn: () => screenwritingClient.playbooks.stage(playbookId, locale, stageNumber),
    queryKey: screenwritingKeys.playbookStage(playbookId, locale, stageNumber),
    select: (response) => response.item,
  })
  const modules = useQuery({
    queryFn: () => screenwritingClient.playbooks.modules(playbookId, locale),
    queryKey: screenwritingKeys.modules(playbookId, locale),
    select: (response) => response.items,
  })
  const success = () => invalidate.all()
  return {
    modules,
    deleteModule: useMutation({ mutationFn: (moduleKey: string) => screenwritingClient.playbooks.deleteModule(playbookId, locale, moduleKey), onSuccess: success }),
    resetStage: useMutation({ mutationFn: () => screenwritingClient.playbooks.resetStage(playbookId, locale, stageNumber), onSuccess: success }),
    saveModule: useMutation({ mutationFn: (module: ScriptPlaybookModule) => screenwritingClient.playbooks.saveModule(playbookId, module), onSuccess: success }),
    saveStage: useMutation({ mutationFn: (value: PlaybookStage) => screenwritingClient.playbooks.saveStage(playbookId, value), onSuccess: success }),
    stage,
  }
}
