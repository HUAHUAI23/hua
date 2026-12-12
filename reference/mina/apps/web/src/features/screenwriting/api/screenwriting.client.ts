import { ExtractedDocumentSchema } from '@mina/contracts/modules/media/document-text'
import {
ScriptAttachmentsResponseSchema,type ScriptAttachmentRef,
ScriptCastListSchema,type ExtractScriptCast,type SaveScriptCast,type SaveScriptCastSettings,
ReverseScriptChangeResponseSchema,type ReverseScriptChange,
ScriptPlaybookEditorWorkflowSchema,
ScriptBuiltinModuleListResponseSchema,ImportScriptBuiltinModulesResponseSchema,ScriptPromptPreviewResponseSchema,

ScriptStageChecksResponseSchema,ScriptCheckpointPageSchema,ScriptCheckpointDetailSchema,type ScriptCheckpointPageQuery,ScriptRollbackPreviewSchema,ScriptRollbackResponseSchema,
type ScriptRollbackPreviewRequest,type ScriptRollbackRequest,type ScriptRevalidateRequest,
ApplyScriptDocumentProposalResponseSchema,ScriptDocumentProposalHistoryResponseSchema,
DeleteScriptResponseSchema,
ImportScriptPlaybookSchema,
ScriptReopenPreviewSchema,type PreviewReopenScriptStageInput,
ScriptPlaybookImportPreviewResponseSchema,ScriptDocumentDiffResponseSchema,
ScriptDocumentHistoryResponseSchema,
ScriptDocumentListResponseSchema,
ScriptDocumentProposalResponseSchema,
ScriptDocumentResponseSchema,
ScriptDocumentVersionResponseSchema,
ScriptListResponseSchema,
ScriptOverviewResponseSchema,
ScriptPlaybookListResponseSchema,
ScriptPlaybookChoicesResponseSchema,
type ScriptPlaybookChoicesQuery,
ScriptPlaybookModuleListResponseSchema,
ScriptPlaybookModuleResponseSchema,
ScriptPlaybookResponseSchema,
ScriptPlaybookStageResponseSchema,
ScriptStageTemplatesResponseSchema,
ScriptResponseSchema,
RunScriptStepResponseSchema,
type RunScriptStepInput,
ScriptSessionMessageListResponseSchema,
ScriptSelectionAssistantResponseSchema,
ScriptStageRunResponseSchema,
ScriptStepRunListResponseSchema,
ScriptStepRunOutputListResponseSchema,
ScriptStepRoutingResponseSchema,
ScriptStepRunResponseSchema,
ScriptStepTraceResponseSchema,
ScriptUsageResponseSchema,type AdvanceScriptStageInput,
type CreateScriptInput,
type ImportScriptPlaybookInput,
type PlaybookStage,
type ReopenScriptStageInput,
type SaveScriptDocumentInput,
type SaveScriptDocumentProposalDraftInput,
type ScriptSelectionAssistantInput,
type ScriptPlaybookModule,
type UpdateScriptInput,
  AppendScriptEpisodesResponseSchema,
  ScriptEpisodeStructureResponseSchema,
  ScriptEpisodeChangesResponseSchema,
  ScriptRemovedEpisodesResponseSchema,
  ReviseScriptDocumentResponseSchema,
  ScriptRevisionStateResponseSchema,
  type ReviseScriptDocumentInput,
} from '@mina/contracts/modules/screenwriting'

import { getCurrentLocaleForRequest } from '../../../app/locale-storage'
import { webEnv } from '../../../config/env'
import { readStoredAuthToken } from '../../auth/auth-session'
import { readBlob,readJson } from '../../../lib/http'
import { readTaskStatus } from '../../../lib/task-status-polling'

type Parser<T> = { parse(value: unknown): T }
type ScriptLocale = 'en' | 'zh-Hans'
const apiBase = webEnv.apiBaseUrl === '/' ? '' : webEnv.apiBaseUrl
const segment = (value: string | number) => encodeURIComponent(String(value))

const request = async <T>(path: string, parser: Parser<T>, init: RequestInit = {}): Promise<T> => {
  const token = readStoredAuthToken()
  const response = await fetch(`${apiBase}/api${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Mina-Locale': getCurrentLocaleForRequest(),
      ...init.headers,
    },
  })
  return readJson(response, parser)
}

const requestBlob = async (path: string): Promise<Blob> => {
  const token = readStoredAuthToken()
  return readBlob(await fetch(`${apiBase}/api${path}`, {
    credentials: 'include',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      'X-Mina-Locale': getCurrentLocaleForRequest(),
    },
  }))
}

const json = (value: unknown): string => JSON.stringify(value)

export const screenwritingClient = {
  attachments: {
    text: (scriptId: string, messageId: string, attachmentIndex: number, signal: AbortSignal) => request(
      `/scripts/${segment(scriptId)}/messages/${segment(messageId)}/attachments/${attachmentIndex}/text`, ExtractedDocumentSchema, { signal }),
    prepare: (scriptId: string, attachments: ScriptAttachmentRef[]) => request(`/scripts/${segment(scriptId)}/attachments/prepare`, ScriptAttachmentsResponseSchema, { method: 'POST', body: json({ attachments }) }),
  },
  cast: {
    refresh: (scriptId: string, requestId: string) => request(`/scripts/${segment(scriptId)}/cast/refresh`, ScriptCastListSchema, { method: 'POST', body: json({ requestId }) }),
    list: (scriptId: string) => request(`/scripts/${segment(scriptId)}/cast`, ScriptCastListSchema),
    extract: (scriptId: string, input: ExtractScriptCast) => request(`/scripts/${segment(scriptId)}/cast/extract`, ScriptCastListSchema, { method: 'POST', body: json(input) }),
    save: (scriptId: string, input: SaveScriptCast) => request(`/scripts/${segment(scriptId)}/cast`, ScriptCastListSchema, { method: 'POST', body: json(input) }),
    settings: (scriptId: string, input: SaveScriptCastSettings) => request(`/scripts/${segment(scriptId)}/cast/settings`, ScriptCastListSchema, { method: 'PUT', body: json(input) }),
  },
  scripts: {
    list: () => request('/scripts?limit=50', ScriptListResponseSchema),
    create: (input: CreateScriptInput) => request('/scripts', ScriptResponseSchema, { body: json(input), method: 'POST' }),
    get: (scriptId: string) => request(`/scripts/${segment(scriptId)}`, ScriptResponseSchema),
    overview: (scriptId: string, signal?: AbortSignal) => request(`/scripts/${segment(scriptId)}/overview`, ScriptOverviewResponseSchema, signal ? { signal } : {}),
    update: (scriptId: string, input: UpdateScriptInput) => request(`/scripts/${segment(scriptId)}`, ScriptResponseSchema, {
      body: json(input), method: 'PATCH',
    }),
    delete: (scriptId: string) => request(`/scripts/${segment(scriptId)}`, DeleteScriptResponseSchema, { method: 'DELETE' }),
    usage: (scriptId: string) => request(`/scripts/${segment(scriptId)}/usage`, ScriptUsageResponseSchema),
    export: (scriptId: string, from = 1, to?: number) => requestBlob(`/scripts/${segment(scriptId)}/export?${new URLSearchParams({
      format: 'text', from: String(from), ...(to ? { to: String(to) } : {}),
    })}`),
  },
  stages: {
    history: (scriptId: string, query: Partial<ScriptCheckpointPageQuery> = {}) => request(`/scripts/${segment(scriptId)}/checkpoints?${new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]))}`, ScriptCheckpointPageSchema),
    checkpoints: (scriptId: string, stage: number, query: Partial<ScriptCheckpointPageQuery> = {}) => request(`/scripts/${segment(scriptId)}/stages/${stage}/checkpoints?${new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]))}`, ScriptCheckpointPageSchema),
    checkpoint: (scriptId: string, checkpointId: string) => request(`/scripts/${segment(scriptId)}/checkpoints/${segment(checkpointId)}`, ScriptCheckpointDetailSchema),
    previewRollback: (scriptId: string, stage: number, input: ScriptRollbackPreviewRequest) => request(`/scripts/${segment(scriptId)}/stages/${stage}/rollback/preview`, ScriptRollbackPreviewSchema, { method: 'POST', body: json(input) }),
    rollback: (scriptId: string, stage: number, input: ScriptRollbackRequest) => request(`/scripts/${segment(scriptId)}/stages/${stage}/rollback`, ScriptRollbackResponseSchema, { method: 'POST', body: json(input) }),
    checks: (scriptId: string, stage: number) => request(`/scripts/${segment(scriptId)}/stages/${stage}/checks`, ScriptStageChecksResponseSchema),
    pollChecks: (scriptId: string, stage: number, signal: AbortSignal) => readTaskStatus(signal, bounded =>
      request(`/scripts/${segment(scriptId)}/stages/${stage}/checks?view=poll`, ScriptStageChecksResponseSchema, { signal: bounded })),
    revalidate: (scriptId: string, stage: number, input: ScriptRevalidateRequest) => request(`/scripts/${segment(scriptId)}/stages/${stage}/checks/revalidate`, ScriptStageChecksResponseSchema, { body: json(input), method: 'POST' }),
    start: (scriptId: string, stage: number) => request(`/scripts/${segment(scriptId)}/stages/${stage}/start`, ScriptStageRunResponseSchema, { method: 'POST' }),
    extend: (scriptId: string, stage: number, expectedStateRevision: number) => request(`/scripts/${segment(scriptId)}/stages/${stage}/extend`, ScriptStageRunResponseSchema, {
      body: json({ expectedStateRevision }), method: 'POST',
    }),
    episodeChanges: (scriptId: string) => request(`/scripts/${segment(scriptId)}/episodes/changes`, ScriptEpisodeChangesResponseSchema),
    undoEpisodeChange: (scriptId: string, changeId: string) => request(`/scripts/${segment(scriptId)}/episodes/changes/${segment(changeId)}/undo`, ScriptEpisodeStructureResponseSchema, { method: 'POST' }),
    removedEpisodes: (scriptId: string) => request(`/scripts/${segment(scriptId)}/episodes/removed`, ScriptRemovedEpisodesResponseSchema),
    insertEpisode: (scriptId: string, position: number) => request(`/scripts/${segment(scriptId)}/episodes/insert`, ScriptEpisodeStructureResponseSchema, {
      body: json({ position }), method: 'POST',
    }),
    moveEpisode: (scriptId: string, episodeId: string, position: number) => request(`/scripts/${segment(scriptId)}/episodes/${segment(episodeId)}/move`, ScriptEpisodeStructureResponseSchema, {
      body: json({ position }), method: 'POST',
    }),
    changeEpisode: (scriptId: string, episodeId: string, operation: 'remove' | 'restore' | 'split' | 'merge') => request(`/scripts/${segment(scriptId)}/episodes/${segment(episodeId)}/${operation}`, ScriptEpisodeStructureResponseSchema, { method: 'POST' }),
    appendEpisodes: (scriptId: string, count: number) => request(`/scripts/${segment(scriptId)}/episodes/append`, AppendScriptEpisodesResponseSchema, {
      body: json({ count }), method: 'POST',
    }),
    gate: (scriptId: string, totalEpisodes: number, stage: number) => request(`/scripts/${segment(scriptId)}/stages/${stage}/gate`, ScriptStageRunResponseSchema, {
      body: json({ totalEpisodes }), method: 'POST',
    }),
    run: (scriptId: string, stage: number, input: RunScriptStepInput) => request(`/scripts/${segment(scriptId)}/stages/${stage}/steps`, RunScriptStepResponseSchema, {
      body: json(input), method: 'POST',
    }),
    advance: (scriptId: string, stage: number, input: AdvanceScriptStageInput) => request(`/scripts/${segment(scriptId)}/stages/${stage}/advance`, ScriptStageRunResponseSchema, {
      body: json(input), method: 'POST',
    }),
    previewReopen: (scriptId: string, stage: number, input: PreviewReopenScriptStageInput) => request(`/scripts/${segment(scriptId)}/stages/${stage}/reopen/preview`, ScriptReopenPreviewSchema, {
      body: json(input), method: 'POST',
    }),
    stopAutoContinue: (scriptId: string, stage: number) => request(`/scripts/${segment(scriptId)}/stages/${stage}/auto-continue/stop`, ScriptStageRunResponseSchema, { method: 'POST' }),
    startAutoWrite: (scriptId: string, stage: number, input: { toEpisode: number; expectedStateRevision?: number }) => request(`/scripts/${segment(scriptId)}/stages/${stage}/auto-write`, ScriptStageRunResponseSchema, {
      body: json(input), method: 'POST',
    }),
    stopAutoWrite: (scriptId: string, stage: number) => request(`/scripts/${segment(scriptId)}/stages/${stage}/auto-write/stop`, ScriptStageRunResponseSchema, { method: 'POST' }),
    reopen: (scriptId: string, stage: number, input: ReopenScriptStageInput) => request(`/scripts/${segment(scriptId)}/stages/${stage}/reopen`, ScriptStageRunResponseSchema, {
      body: json(input), method: 'POST',
    }),
    steps: (scriptId: string, stage?: number, signal?: AbortSignal) => readTaskStatus(signal ?? new AbortController().signal, bounded => request(`/scripts/${segment(scriptId)}/steps?${new URLSearchParams({
      // The workbench polls this as a status read: settled steps come without their violation detail.
      limit: '50', view: 'compact', ...(stage ? { stage: String(stage) } : {}),
    })}`, ScriptStepRunListResponseSchema, { signal: bounded })),
    routing: (scriptId: string, stepRunId: string, signal: AbortSignal) => request(`/scripts/${segment(scriptId)}/steps/${segment(stepRunId)}/routing`, ScriptStepRoutingResponseSchema, { signal }),
    outputs: (scriptId: string, stepRunId: string) => request(`/scripts/${segment(scriptId)}/steps/${segment(stepRunId)}/outputs`, ScriptStepRunOutputListResponseSchema),
    cancel: (scriptId: string, stepRunId: string) => request(`/scripts/${segment(scriptId)}/steps/${segment(stepRunId)}/cancel`, ScriptStepRunResponseSchema, { method: 'POST', signal: AbortSignal.timeout(30_000) }),
    trace: (scriptId: string, stepRunId: string) => request(`/scripts/${segment(scriptId)}/steps/${segment(stepRunId)}/trace`, ScriptStepTraceResponseSchema),
    conversation: (scriptId: string, stepRunId: string) => request(`/scripts/${segment(scriptId)}/steps/${segment(stepRunId)}/conversation`, ScriptSessionMessageListResponseSchema),
    messages: (scriptId: string, stage: number) => request(`/scripts/${segment(scriptId)}/stages/${stage}/messages?limit=50`, ScriptSessionMessageListResponseSchema),
  },
  documents: {
    reverseChange: (documentId: string, input: ReverseScriptChange, apply = false) => request(`/script-documents/${segment(documentId)}/changes/${apply ? 'apply' : 'preview'}`, ReverseScriptChangeResponseSchema, { body: json(input), method: 'POST' }),
    list: (scriptId: string, signal?: AbortSignal) => request(`/scripts/${segment(scriptId)}/documents`, ScriptDocumentListResponseSchema, signal ? { signal } : {}),
    /** The current body. Lists carry summaries only; open one document at a time through this. */
    get: (documentId: string, signal?: AbortSignal) => request(`/script-documents/${segment(documentId)}`, ScriptDocumentResponseSchema, signal ? { signal } : {}),
    save: (documentId: string, input: SaveScriptDocumentInput) => request(`/script-documents/${segment(documentId)}`, ScriptDocumentResponseSchema, {
      body: json(input), method: 'PUT',
    }),
    assistSelection: (documentId: string, input: ScriptSelectionAssistantInput) => request(`/script-documents/${segment(documentId)}/selection-assistant`, ScriptSelectionAssistantResponseSchema, {
      body: json(input), method: 'POST',
    }),
    finalize: (documentId: string) => request(`/script-documents/${segment(documentId)}/finalize`, ScriptDocumentResponseSchema, { method: 'POST' }),
    history: (documentId: string, cursor?: string) => request(`/script-documents/${segment(documentId)}/history?${new URLSearchParams({ limit: '50', ...(cursor ? { cursor } : {}) })}`, ScriptDocumentHistoryResponseSchema),
    version: (documentId: string, version: number) => request(`/script-documents/${segment(documentId)}/versions/${version}`, ScriptDocumentVersionResponseSchema),
    diff: (documentId: string, fromVersion: number, toVersion: number) => request(`/script-documents/${segment(documentId)}/diff?${new URLSearchParams({
      fromVersion: String(fromVersion), toVersion: String(toVersion),
    })}`, ScriptDocumentDiffResponseSchema),
    restore: (documentId: string, sourceVersion: number, expectedCurrentVersion: number) => request(`/script-documents/${segment(documentId)}/restore`, ScriptDocumentResponseSchema, {
      body: json({ expectedCurrentVersion, sourceVersion }), method: 'POST',
    }),
    proposalHistory: (documentId: string, cursor?: string) => request(`/script-documents/${segment(documentId)}/proposals?${new URLSearchParams({ limit: '30', ...(cursor ? { cursor } : {}) })}`, ScriptDocumentProposalHistoryResponseSchema),
    proposal: (documentId: string, proposalId: string) => request(`/script-documents/${segment(documentId)}/proposals/${segment(proposalId)}`, ScriptDocumentProposalResponseSchema),
    saveProposalDraft: (documentId: string, proposalId: string, input: SaveScriptDocumentProposalDraftInput) => request(`/script-documents/${segment(documentId)}/proposals/${segment(proposalId)}/draft`, ScriptDocumentProposalResponseSchema, {
      body: json(input), method: 'PUT',
    }),
    apply: (documentId: string, proposalId: string, expectedCurrentVersion: number, resolvedContent?: string) => request(`/script-documents/${segment(documentId)}/proposals/${segment(proposalId)}/apply`, ApplyScriptDocumentProposalResponseSchema, {
      body: json({ expectedCurrentVersion, ...(resolvedContent === undefined ? {} : { resolvedContent }) }), method: 'POST',
    }),
    reject: (documentId: string, proposalId: string) => request(`/script-documents/${segment(documentId)}/proposals/${segment(proposalId)}/reject`, ScriptDocumentProposalResponseSchema, {
      body: json({ expectedStatus: 'pending' }), method: 'POST',
    }),
    revisions: (scriptId: string) => request(`/scripts/${segment(scriptId)}/revisions`, ScriptRevisionStateResponseSchema),
    adopt: (documentId: string, expectedVersion: number) => request(`/script-documents/${segment(documentId)}/adopt`, ScriptDocumentResponseSchema, {
      body: json({ expectedVersion }), method: 'POST',
    }),
    discard: (documentId: string, expectedVersion: number) => request(`/script-documents/${segment(documentId)}/discard`, ScriptDocumentResponseSchema, {
      body: json({ expectedVersion }), method: 'POST',
    }),
    revise: (documentId: string, input: ReviseScriptDocumentInput) => request(`/script-documents/${segment(documentId)}/revise`, ReviseScriptDocumentResponseSchema, {
      body: json(input), method: 'POST',
    }),
    acknowledge: (documentId: string, upstreamIds?: string[]) => request(`/script-documents/${segment(documentId)}/basis/acknowledge`, ScriptDocumentResponseSchema, {
      body: json(upstreamIds ? { upstreamIds } : {}), method: 'POST',
    }),
    /** Clears the review mark auto-write left on an adopted episode. */
    markReviewed: (documentId: string) => request(`/script-documents/${segment(documentId)}/reviewed`, ScriptDocumentResponseSchema, { method: 'POST' }),
  },
  playbooks: {
    /** Stages and the module library as summaries; module instructions are read one module at a time. */
    workflow: (id: string, signal?: AbortSignal) => request(`/script-playbooks/${segment(id)}/workflow`, ScriptPlaybookEditorWorkflowSchema, signal ? { signal } : {}),
    saveWorkflow: (id: string, stages: PlaybookStage[], expectedRevision: number) => request(`/script-playbooks/${segment(id)}/workflow`, ScriptPlaybookEditorWorkflowSchema, { method: 'PUT', body: json({ stages, expectedRevision }) }),
    list: () => request('/script-playbooks', ScriptPlaybookListResponseSchema),
    choices: (query: ScriptPlaybookChoicesQuery, signal?: AbortSignal) => {
      const params = new URLSearchParams({ limit: String(query.limit ?? 20) })
      if (query.cursor) params.set('cursor', query.cursor)
      if (query.search) params.set('search', query.search)
      return request(`/script-playbook-choices?${params}`, ScriptPlaybookChoicesResponseSchema, signal ? { signal } : {})
    },
    create: (input: { description: string; locale?: ScriptLocale; mode: 'blank' | 'fork'; name: string; sourceId?: string }) => request('/script-playbooks', ScriptPlaybookResponseSchema, { body: json(input), method: 'POST' }),
    update: (playbookId: string, input: { description?: string; name?: string }) => request(`/script-playbooks/${segment(playbookId)}`, ScriptPlaybookResponseSchema, { body: json(input), method: 'PATCH' }),
    delete: (playbookId: string) => request(`/script-playbooks/${segment(playbookId)}`, DeleteScriptResponseSchema, { method: 'DELETE' }),
    deactivate: (playbookId: string) => request(`/script-playbooks/${segment(playbookId)}/deactivate`, DeleteScriptResponseSchema, { method: 'POST' }),
    setDefault: (playbookId: string) => request(`/script-playbooks/${segment(playbookId)}/default`, ScriptPlaybookResponseSchema, { method: 'POST' }),
    export: (playbookId: string, locale: ScriptLocale) => request(`/script-playbooks/${segment(playbookId)}/export?locale=${segment(locale)}`, ImportScriptPlaybookSchema),
    previewImport: (input: unknown) => request('/script-playbooks/import/preview', ScriptPlaybookImportPreviewResponseSchema, {
      body: json(ImportScriptPlaybookSchema.parse(input)), method: 'POST',
    }),
    import: async (input: unknown) => request('/script-playbooks/import', ScriptPlaybookResponseSchema, {
      body: json(ImportScriptPlaybookSchema.parse(input) satisfies ImportScriptPlaybookInput), method: 'POST',
    }),
    stage: (playbookId: string, locale: ScriptLocale, stage: number) => request(`/script-playbooks/${segment(playbookId)}/stages/${stage}?locale=${segment(locale)}`, ScriptPlaybookStageResponseSchema),
    /** Ready-made stages to add at a position: a blank one and the two episode templates. */
    stageTemplates: (locale: ScriptLocale, stage: number) => request(`/script-stage-templates?${new URLSearchParams({ locale, stage: String(stage) })}`, ScriptStageTemplatesResponseSchema),
    saveStage: (playbookId: string, stage: PlaybookStage, expectedRevision?: number) => request(`/script-playbooks/${segment(playbookId)}/stages/${stage.stage}`, ScriptPlaybookStageResponseSchema, {
      body: json({ ...stage, source: undefined, ...(expectedRevision !== undefined ? { expectedRevision } : {}) }), method: 'PUT',
    }),
    previewPrompt: (playbookId: string, stage: number, step: number) => request(`/script-playbooks/${segment(playbookId)}/stages/${stage}/steps/${step}/preview`, ScriptPromptPreviewResponseSchema),
    builtinModules: (playbookId: string) => request(`/script-playbooks/${segment(playbookId)}/builtin-modules`, ScriptBuiltinModuleListResponseSchema),
    importBuiltinModules: (playbookId: string, keys: string[]) => request(`/script-playbooks/${segment(playbookId)}/builtin-modules`, ImportScriptBuiltinModulesResponseSchema, {
      body: json({ keys }), method: 'POST',
    }),
    resetStage: (playbookId: string, locale: ScriptLocale, stage: number) => request(`/script-playbooks/${segment(playbookId)}/stages/${stage}?locale=${segment(locale)}`, ScriptPlaybookStageResponseSchema, { method: 'DELETE' }),
    modules: (playbookId: string, locale: ScriptLocale) => request(`/script-playbooks/${segment(playbookId)}/modules?locale=${segment(locale)}`, ScriptPlaybookModuleListResponseSchema),
    module: (playbookId: string, locale: ScriptLocale, moduleKey: string) => request(`/script-playbooks/${segment(playbookId)}/modules/${segment(moduleKey)}?locale=${segment(locale)}`, ScriptPlaybookModuleResponseSchema),
    saveModule: (playbookId: string, module: ScriptPlaybookModule, expectedRevision?: number) => request(`/script-playbooks/${segment(playbookId)}/modules/${segment(module.key)}`, ScriptPlaybookModuleResponseSchema, {
      body: json({ ...module, fingerprint: undefined, source: undefined, ...(expectedRevision !== undefined ? { expectedRevision } : {}) }), method: 'PUT',
    }),
    deleteModule: (playbookId: string, locale: ScriptLocale, moduleKey: string) => request(`/script-playbooks/${segment(playbookId)}/modules/${segment(moduleKey)}?locale=${segment(locale)}`, DeleteScriptResponseSchema, { method: 'DELETE' }),

  },
}

export const scriptEventsWebSocketUrl = (scriptId: string, sinceSequence: number, streamEpoch?: string, replayFloor = 0): string => {
  const origin = apiBase ? new URL(apiBase, window.location.origin) : new URL(window.location.origin)
  origin.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:'
  origin.pathname = `/api/scripts/${segment(scriptId)}/events`
  origin.search = new URLSearchParams({ sinceSequence: String(sinceSequence), streamEpoch: streamEpoch ?? '', replayFloor: String(replayFloor) }).toString()
  return origin.toString()
}
