import type { MinaDbTransaction } from '../../db/client'
import { executionIdentity, quotePreparedRun } from './prepared-run'
import { appLogger } from '../../lib/logger/logger'
import type {
  CreateWorkflowInput,
  CreateWorkflowRunInput,
  UpdateWorkflowInput,
  Workflow,
  WorkflowNodeRuntime,
  WorkflowNodeTaskHistoryItem,
  WorkflowNodeTaskHistoryQuery,
  WorkflowNodeTaskHistoryResponse,
  WorkflowMediaGalleryManifest,
  WorkflowMediaGalleryExportRequest,
  WorkflowRun,
  WorkflowRunListQuery,
  WorkflowRunListResponse,
  WorkflowSummary,
} from '@mina/contracts/modules/workflows'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { NodeOutputResource, Task } from '@mina/contracts/modules/tasks'
import type { WorkflowEvent } from '@mina/contracts/modules/workflows/events'
import type { MinaLocale } from '@mina/i18n'

import { HttpError } from '../../lib/http/http-error'
import type { TaskConfigAssembler } from '../tasks/config/task-config-assembler'
import type { TasksService } from '../tasks/tasks.service'
import type { WorkflowMediaResolver } from './media/workflow-media-resolver'
import type { WorkflowDefinitionRepository } from './repositories/workflow-definition.repository'
import type { WorkflowNodeTaskRepository } from './repositories/workflow-node-task.repository'
import type { WorkflowRunRepository } from './repositories/workflow-run.repository'
import type { WorkflowRunNodeStateRepository } from './repositories/workflow-run-node-state.repository'
import { withoutEpisodeWorkflows, type EpisodeWorkflowReader } from './workflow-list-visibility'
import { validateCanvas } from './validation'
import { createWorkflowEventId, type WorkflowEventBus } from './workflow-event-bus'
import { NoopWorkflowRunEventLog, type WorkflowRunEventLog } from './workflow-events'
import {
  NoopWorkflowRunEventPublisher,
  type WorkflowRunEventPublisher,
} from './workflow-run-event-publisher'
import { WorkflowRunsService } from './workflow-runs.service'
import { materializeEffectiveMediaViews } from './media/materialize-effective-media-views'
import { continuationSourceIds } from './media/continuation-sources'
import type { WorkflowYjsRoomService, WorkflowYjsSnapshot } from './collaboration/workflow-yjs-room.service'
import type { AiCredentialResolver } from '../ai-credentials/credential-resolver'
import type { OperationGuard } from '../security/operation-guard'

const nowIso = (): string => new Date().toISOString()

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

const isValidCreatedAtIdCursor = (cursor: string): boolean => {
  const [createdAtValue, ...idParts] = cursor.split('|')
  if (!createdAtValue || idParts.length === 0) {
    return false
  }
  return Number.isFinite(new Date(createdAtValue).getTime()) && idParts.join('|').length > 0
}

const invalidCursorError = (): HttpError =>
  new HttpError(400, 'VALIDATION_FAILED', {
    fallbackMessage: 'The workflow history cursor is invalid.',
    issues: [{ code: 'INVALID', message: 'Invalid cursor.', path: ['cursor'] }],
    messageKey: 'api_error_validation_failed',
  })

const emptyMediaGalleryExport = (): HttpError => new HttpError(422, 'WORKFLOW_MEDIA_EXPORT_EMPTY', {
  fallbackMessage: 'The selected media is no longer available for export.',
})

const cloneNodes = (nodes: Workflow['nodes']): Workflow['nodes'] => structuredClone(nodes)
const cloneEdges = (edges: Workflow['edges']): Workflow['edges'] => structuredClone(edges)

const galleryNodeType = (node: WorkflowCanvasNode): 'image_generation' | 'video_generation' | 'local_upload' | undefined =>
  node.data.nodeType === 'image_generation' || node.data.nodeType === 'video_generation' || node.data.nodeType === 'local_upload'
    ? node.data.nodeType
    : undefined

type GalleryResource = Omit<NodeOutputResource, 'kind'> & { kind: 'image' | 'video' }

const isGalleryResource = (resource: NodeOutputResource): resource is GalleryResource =>
  (resource.kind === 'image' || resource.kind === 'video') &&
  (resource.role === 'generated_image' || resource.role === 'generated_video')

const galleryResources = (task: Task): GalleryResource[] => task.output?.resources.filter(isGalleryResource) ?? []

const posterForVideo = (task: Task, videoResourceId: string): (Omit<NodeOutputResource, 'kind'> & { kind: 'image' }) | undefined => {
  const resources = task.output?.resources ?? []
  const matches = (resource: (typeof resources)[number]) =>
    resource.metadata?.sourceVideoResourceId === videoResourceId ||
    resource.metadata?.sourceFirstFrameVideoResourceId === videoResourceId ||
    resource.metadata?.sourceLastFrameVideoResourceId === videoResourceId
  const poster = resources.find((resource) => resource.kind === 'image' && resource.role === 'video_cover' && matches(resource))
    ?? resources.find((resource) => resource.kind === 'image' && resource.role === 'video_cover')
    ?? resources.find((resource) => resource.kind === 'image' && (resource.role === 'first_frame' || resource.role === 'last_frame'))
  return poster ? { ...poster, kind: 'image' } : undefined
}

interface WorkflowsServiceRepositories {
  definitions: WorkflowDefinitionRepository
  nodeStates: WorkflowRunNodeStateRepository
  nodeTasks: WorkflowNodeTaskRepository
  runs: WorkflowRunRepository
}

export class WorkflowsService {
  private languageModelPolicy?: { assertSelectable(accountId: string, model: string, role: 'assistant'): Promise<void> }
  useLanguageModelPolicy(policy: NonNullable<typeof this.languageModelPolicy>) { this.languageModelPolicy = policy }
  /** Registers a finished video's last frame for real-person mode before a continuation needs it (docs/design/agent-plaza/37 §4). */
  private continuationTailRegistration?: (input: { task: Task; workflowId: string; mediaObjectIds: readonly string[] }) => Promise<boolean>
  useContinuationTailRegistration(register: NonNullable<typeof this.continuationTailRegistration>) { this.continuationTailRegistration = register }

  private readonly workflowRunsService: WorkflowRunsService

  constructor(
    private readonly repositories: WorkflowsServiceRepositories,
    private readonly tasksService: TasksService,
    taskConfigAssembler: TaskConfigAssembler,
    workflowMediaResolver: WorkflowMediaResolver,
    private readonly workflowYjsRoomService: WorkflowYjsRoomService,
    workflowRunEventLog: WorkflowRunEventLog = new NoopWorkflowRunEventLog(),
    private readonly workflowRunEventPublisher: WorkflowRunEventPublisher = new NoopWorkflowRunEventPublisher(),
    private readonly workflowEventBus?: WorkflowEventBus,
    private readonly credentialResolver?: AiCredentialResolver,
    private readonly operationGuard?: OperationGuard,
    private readonly episodeCanvases?: EpisodeWorkflowReader,
  ) {
    this.workflowRunsService = new WorkflowRunsService(
      repositories,
      tasksService,
      taskConfigAssembler,
      workflowMediaResolver,
      workflowRunEventLog,
      workflowRunEventPublisher,
    )
  }

  async createWorkflow(input: CreateWorkflowInput, accountId: string, idempotencyKey?: string): Promise<Workflow> {
    if (input.assistantModel) await this.languageModelPolicy?.assertSelectable(accountId, input.assistantModel, 'assistant')
    const stableId = idempotencyKey ? `workflow_episode_${new Bun.CryptoHasher('sha256').update(`${accountId}:${idempotencyKey}`).digest('hex')}` : undefined
    if (stableId) {
      const existing = await this.repositories.definitions.findById(stableId)
      if (existing) {
        await this.workflowYjsRoomService.ensureEmptyWorkflow(existing)
        return this.workflowFromSnapshot(existing, await this.workflowYjsRoomService.snapshotForWorkflow(existing))
      }
    }
    const timestamp = nowIso()
    const nodes = cloneNodes(input.nodes)
    const edges = cloneEdges(input.edges)
    validateCanvas(nodes, edges)
    const metadata = await this.repositories.definitions.create({
      id: stableId ?? createId('workflow'),
      accountId,
      name: input.name,
      ...(input.assistantModel ? { assistantModel: input.assistantModel } : {}),
      version: 1,
      timestamp,
    })
    const yjsSnapshot = await this.workflowYjsRoomService.initializeWorkflow(metadata, { edges, nodes })
    const workflow = this.workflowFromSnapshot(metadata, yjsSnapshot)
    return workflow
  }

  async deleteWorkflow(id: string, accountId: string): Promise<void> {
    await this.getWorkflow(id, accountId)
    const deleted = await this.repositories.definitions.delete(id)
    if (!deleted) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', {
        fallbackMessage: 'Workflow not found.',
        messageKey: 'api_error_workflow_not_found',
      })
    }
  }

  async getNodeTasks(
    workflowId: string,
    nodeId: string,
    accountId: string,
    query: Partial<WorkflowNodeTaskHistoryQuery> = {},
    locale?: MinaLocale,
  ): Promise<WorkflowNodeTaskHistoryResponse> {
    await this.getWorkflow(workflowId, accountId)
    if (query.cursor && !isValidCreatedAtIdCursor(query.cursor)) {
      throw invalidCursorError()
    }
    const result = await this.repositories.nodeTasks.listNodeTaskLinks({
      ...(query.cursor ? { cursor: query.cursor } : {}),
      limit: query.limit ?? 25,
      nodeId,
      workflowId,
    })
    return {
      items: result.items.map(({ inputDigest, link, task }): WorkflowNodeTaskHistoryItem => ({
        workflowRunId: link.workflowRunId,
        nodeId: link.nodeId,
        ...(inputDigest ? { inputDigest } : {}),
        task: locale ? this.tasksService.localizeTask(task, locale) : task,
      })),
      ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
    }
  }

  async getMediaGalleryManifest(id: string, accountId: string): Promise<WorkflowMediaGalleryManifest> {
    const workflow = await this.getWorkflow(id, accountId)
    const nodes = workflow.nodes.flatMap((node) => {
      const nodeType = galleryNodeType(node)
      return nodeType ? [{ node, nodeType }] : []
    })
    const [latestRows, counts] = await Promise.all([
      this.repositories.nodeTasks.listLatestNodeTaskOutputs(id),
      this.repositories.nodeTasks.listNodeTaskCounts(id),
    ])
    const latestByNodeId = new Map(latestRows.map((row) => [row.nodeId, row.task]))
    const countByNodeId = new Map(counts.map((row) => [row.nodeId, row.count]))
    const pinnedTaskIds = nodes.flatMap(({ node }) =>
      (node.data.nodeType === 'image_generation' || node.data.nodeType === 'video_generation') &&
      node.data.mediaView?.taskId && node.data.mediaView.taskId !== latestByNodeId.get(node.id)?.id
        ? [node.data.mediaView.taskId]
        : [],
    )
    const pinnedLinks = pinnedTaskIds.length
      ? await this.repositories.nodeTasks.listTaskRuntimeLinks(pinnedTaskIds)
      : []
    const validPins = new Map(pinnedLinks
      .filter((link) => link.workflowId === id)
      .map((link) => [`${link.nodeId}:${link.taskId}`, link]))
    const pinnedTasks = await Promise.all(nodes.flatMap(({ node }) => {
      if ((node.data.nodeType !== 'image_generation' && node.data.nodeType !== 'video_generation') || !node.data.mediaView?.taskId) return []
      const taskId = node.data.mediaView.taskId
      if (latestByNodeId.get(node.id)?.id === taskId || !validPins.has(`${node.id}:${taskId}`)) return []
      return [this.tasksService.getTaskForAccount(accountId, taskId).then((task) => [node.id, task] as const)]
    }))
    const pinnedByNodeId = new Map(pinnedTasks)

    return {
      nodes: nodes.map(({ node, nodeType }) => {
        if (node.data.nodeType === 'local_upload') {
          const mediaObjectId = node.data.config.mediaObjectId
          const kind = node.data.config.kind
          return {
            nodeId: node.id,
            nodeType,
            title: node.data.title,
            historyCount: 0,
            current: mediaObjectId && kind ? [{
              resource: {
                id: `local:${mediaObjectId}`,
                index: 0,
                kind,
                mediaObjectId,
                role: kind === 'video' ? 'generated_video' : 'generated_image',
                url: `mina://media/${mediaObjectId}`,
              },
              isCurrent: true,
            }] : [],
          }
        }

        const task = pinnedByNodeId.get(node.id) ?? latestByNodeId.get(node.id)
        const resources = task ? galleryResources(task) : []
        const mediaView = node.data.nodeType === 'image_generation' || node.data.nodeType === 'video_generation'
          ? node.data.mediaView
          : undefined
        const selectedResource = mediaView?.outputResourceId
          ? resources.find((resource) => resource.id === mediaView.outputResourceId)
          : mediaView?.outputIndex !== undefined
            ? resources.find((resource) => resource.index === mediaView.outputIndex)
            : resources[0]
        return {
          nodeId: node.id,
          nodeType,
          title: node.data.title,
          historyCount: Math.max(0, (countByNodeId.get(node.id) ?? 0) - (latestByNodeId.has(node.id) ? 1 : 0)),
          current: resources.map((resource) => ({
            ...(task ? { taskId: task.id, createdAt: task.createdAt } : {}),
            resource,
            ...(task && resource.kind === 'video' ? { poster: posterForVideo(task, resource.id) } : {}),
            isCurrent: Boolean(task && selectedResource?.id === resource.id && selectedResource?.index === resource.index),
          })),
        }
      }),
    }
  }

  async resolveMediaGalleryExportItems(
    id: string,
    accountId: string,
    input: WorkflowMediaGalleryExportRequest,
  ): Promise<Array<{ mediaObjectId: string; filename: string }>> {
    const workflow = await this.getWorkflow(id, accountId)
    const eligibleNodes = workflow.nodes.flatMap((node) => {
      const nodeType = galleryNodeType(node)
      return nodeType ? [{ node, nodeType }] : []
    })
    const filenames = new Map<string, string>()
    const add = (mediaObjectId: string | undefined, filename: string) => {
      if (!mediaObjectId || filenames.has(mediaObjectId)) return
      if (filenames.size >= 500) {
        throw new HttpError(413, 'WORKFLOW_MEDIA_EXPORT_TOO_LARGE', {
          fallbackMessage: 'This canvas has too many media files for one archive. Select fewer files and try again.',
        })
      }
      filenames.set(mediaObjectId, filename)
    }

    if (input.scope === 'all') {
      for (const { node } of eligibleNodes) {
        if (node.data.nodeType === 'local_upload') {
          add(node.data.config.mediaObjectId, `${node.data.title}-upload`)
          continue
        }
        let cursor: string | undefined
        do {
          const page = await this.repositories.nodeTasks.listNodeTaskLinks({ workflowId: id, nodeId: node.id, limit: 100, ...(cursor ? { cursor } : {}) })
          for (const item of page.items) {
            for (const resource of galleryResources(item.task)) {
              add(resource.mediaObjectId, `${node.data.title}-${item.task.createdAt.slice(0, 10)}-${resource.index + 1}`)
            }
          }
          cursor = page.nextCursor
          if (filenames.size >= 500 && cursor) {
            throw new HttpError(413, 'WORKFLOW_MEDIA_EXPORT_TOO_LARGE', {
              fallbackMessage: 'This canvas has too many media files for one archive. Select fewer files and try again.',
            })
          }
        } while (cursor)
      }
      if (filenames.size === 0) throw emptyMediaGalleryExport()
      return [...filenames].map(([mediaObjectId, filename]) => ({ mediaObjectId, filename }))
    }

    const nodeById = new Map(eligibleNodes.map(({ node }) => [node.id, node]))
    const requested = input.items
    const requestedNodeIds = input.nodeIds ?? []
    const addNodeResources = async (nodeId: string): Promise<void> => {
      const node = nodeById.get(nodeId)
      if (!node) return
      if (node.data.nodeType === 'local_upload') {
        add(node.data.config.mediaObjectId, `${node.data.title}-upload`)
        return
      }
      let cursor: string | undefined
      do {
        const page = await this.repositories.nodeTasks.listNodeTaskLinks({
          workflowId: id,
          nodeId,
          limit: 100,
          ...(cursor ? { cursor } : {}),
        })
        for (const item of page.items) {
          for (const resource of galleryResources(item.task)) {
            add(resource.mediaObjectId, `${node.data.title}-${item.task.createdAt.slice(0, 10)}-${resource.index + 1}`)
          }
        }
        cursor = page.nextCursor
      } while (cursor)
    }
    for (const nodeId of requestedNodeIds) {
      await addNodeResources(nodeId)
    }
    const taskRefs = requested.filter((item) => item.taskId && item.resourceId)
    const links = taskRefs.length
      ? await this.repositories.nodeTasks.listTaskRuntimeLinks(taskRefs.map((item) => item.taskId!))
      : []
    const validLinkKeys = new Set(links.filter((link) => link.workflowId === id).map((link) => `${link.nodeId}:${link.taskId}`))
    for (const item of requested) {
      const node = nodeById.get(item.nodeId)
      if (!node) continue
      if (item.taskId && item.resourceId) {
        if (!validLinkKeys.has(`${item.nodeId}:${item.taskId}`)) continue
        const task = await this.tasksService.getTaskForAccount(accountId, item.taskId)
        const resource = galleryResources(task).find((candidate) => candidate.id === item.resourceId)
        add(resource?.mediaObjectId, `${node.data.title}-${task.createdAt.slice(0, 10)}-${(resource?.index ?? 0) + 1}`)
      } else if (item.mediaObjectId && node.data.nodeType === 'local_upload' && node.data.config.mediaObjectId === item.mediaObjectId) {
        add(item.mediaObjectId, `${node.data.title}-upload`)
      }
    }
    const excludedMediaObjectIds = new Set((input.excludedItems ?? []).flatMap((item) => item.mediaObjectId ? [item.mediaObjectId] : []))
    if (filenames.size === 0) throw emptyMediaGalleryExport()
    const resolved = [...filenames]
      .filter(([mediaObjectId]) => !excludedMediaObjectIds.has(mediaObjectId))
      .map(([mediaObjectId, filename]) => ({ mediaObjectId, filename }))
    if (resolved.length === 0) throw emptyMediaGalleryExport()
    return resolved
  }

  async getRun(runId: string, locale?: MinaLocale): Promise<WorkflowRun> {
    const run = await this.workflowRunsService.getRun(runId)
    return locale ? this.workflowRunsService.localizeRun(run, locale) : run
  }

  async getRunAccessFacts(runId: string): Promise<{ accountId: string; workflowId: string }> {
    const facts = await this.repositories.runs.findRunAccessFacts(runId)
    if (!facts) {
      throw new HttpError(404, 'WORKFLOW_RUN_NOT_FOUND', {
        fallbackMessage: 'Workflow run not found.',
        messageKey: 'api_error_workflow_run_not_found',
      })
    }
    return facts
  }

  async getWorkflow(id: string, accountId: string): Promise<Workflow> {
    const metadata = await this.repositories.definitions.findById(id)
    if (!metadata) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', {
        fallbackMessage: 'Workflow not found.',
        messageKey: 'api_error_workflow_not_found',
      })
    }
    this.assertAccountAccess(metadata.accountId, accountId)
    return this.workflowFromSnapshot(metadata, await this.workflowYjsRoomService.snapshotForWorkflow(metadata))
  }

  async listNodeRuntime(id: string, accountId: string): Promise<WorkflowNodeRuntime[]> {
    const metadata = await this.repositories.definitions.findById(id)
    if (!metadata) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', {
        fallbackMessage: 'Workflow not found.',
        messageKey: 'api_error_workflow_not_found',
      })
    }
    this.assertAccountAccess(metadata.accountId, accountId)
    const rows = await this.repositories.nodeTasks.listLatestNodeTasks(id)
    return rows.map((row) => ({
      latestTaskCreatedAt: row.latestTaskCreatedAt,
      latestTaskId: row.latestTaskId,
      ...(row.latestSucceededTaskId ? { latestSucceededTaskId: row.latestSucceededTaskId } : {}),
      nodeId: row.nodeId,
      status: row.status,
      statusUpdatedAt: row.statusUpdatedAt,
      ...(row.inputDigest ? { inputDigests: { [row.latestTaskId]: row.inputDigest } } : {}),
    }))
  }

  /** Nodes that a running run has yet to start: a continuation waiting for the shot it continues, or a node queued behind another. */
  async listPendingRunNodeIds(id: string, accountId: string): Promise<string[]> {
    const metadata = await this.repositories.definitions.findById(id)
    if (!metadata) return []
    this.assertAccountAccess(metadata.accountId, accountId)
    const { items } = await this.workflowRunsService.listRuns(id, { limit: 50 })
    return [...new Set(items.filter(run => run.status === 'running' || run.status === 'queued')
      .flatMap(run => Object.entries(run.nodeStates).flatMap(([nodeId, state]) => state.status === 'pending' ? [nodeId] : [])))]
  }

  /** A node pinned to an older output needs that task's digest too; one lookup, only when pins exist. */
  async withPinnedInputDigests(runtime: WorkflowNodeRuntime[], nodes: readonly WorkflowCanvasNode[]): Promise<WorkflowNodeRuntime[]> {
    const latestByNodeId = new Map(runtime.map((row) => [row.nodeId, row.latestTaskId]))
    const pinned = new Map(nodes.flatMap((node) => {
      const taskId = (node.data.nodeType === 'image_generation' || node.data.nodeType === 'video_generation')
        ? node.data.mediaView?.taskId : undefined
      return taskId && taskId !== latestByNodeId.get(node.id) ? [[taskId, node.id] as const] : []
    }))
    if (pinned.size === 0) return runtime
    const digests = new Map<string, Record<string, string>>()
    for (const link of await this.repositories.nodeTasks.listTaskRuntimeLinks([...pinned.keys()])) {
      if (!link.inputDigest || pinned.get(link.taskId) !== link.nodeId) continue
      digests.set(link.nodeId, { ...digests.get(link.nodeId), [link.taskId]: link.inputDigest })
    }
    const merged = runtime.map((row) => digests.has(row.nodeId)
      ? { ...row, inputDigests: { ...row.inputDigests, ...digests.get(row.nodeId) } } : row)
    const known = new Set(runtime.map((row) => row.nodeId))
    return [...merged, ...[...digests].filter(([nodeId]) => !known.has(nodeId)).map(([nodeId, inputDigests]) => ({ nodeId, inputDigests }))]
  }

  async listRuns(
    workflowId: string,
    accountId: string,
    query: WorkflowRunListQuery,
    locale?: MinaLocale,
  ): Promise<WorkflowRunListResponse> {
    await this.getWorkflow(workflowId, accountId)
    return locale
      ? this.workflowRunsService.listRunsLocalized(workflowId, locale, query)
      : this.workflowRunsService.listRuns(workflowId, query)
  }

  async listWorkflows(accountId: string): Promise<WorkflowSummary[]> {
    return withoutEpisodeWorkflows(await this.repositories.definitions.list(accountId), this.episodeCanvases)
  }

  async updateWorkflow(id: string, input: UpdateWorkflowInput, accountId: string): Promise<Workflow> {
    await this.getWorkflow(id, accountId)
    const metadata = await this.repositories.definitions.updateName(id, input.name, nowIso())
    if (!metadata) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', {
        fallbackMessage: 'Workflow not found.',
        messageKey: 'api_error_workflow_not_found',
      })
    }
    return this.workflowFromSnapshot(metadata, await this.workflowYjsRoomService.snapshotForWorkflow(metadata))
  }

  async createRun(
    workflowId: string,
    input: CreateWorkflowRunInput,
    accountId: string,
    locale?: MinaLocale,
  ): Promise<WorkflowRun> {
    const metadata = await this.getWorkflowMetadata(workflowId, accountId)
    if (input.idempotencyKey) {
      const existing = await this.workflowRunsService.findRunByIdempotencyKey(accountId, input.idempotencyKey)
      if (existing) {
        if (existing.workflowId !== workflowId || existing.selectedNodeId !== input.selectedNodeId ||
          (input.targetNodeIds && JSON.stringify([...new Set(input.targetNodeIds)].sort()) !== JSON.stringify(Object.keys(existing.nodeStates).sort()))) throw new HttpError(409, 'WORKFLOW_RUN_IDEMPOTENCY_CONFLICT', {
          fallbackMessage: 'This request identity already belongs to another workflow run.', messageKey: 'api_error_workflow_version_conflict',
        })
        return locale ? this.workflowRunsService.localizeRun(existing, locale) : existing
      }
    }
    const workflow = await this.runWorkflow(metadata)
    await this.assertRunBilling(workflow, input, accountId)
    const nodeRuntime = await this.repositories.nodeTasks.listLatestNodeTasks(workflow.id)
    const run = await this.workflowRunsService.createRunFromSnapshot({
      ...workflow, nodes: materializeEffectiveMediaViews(workflow.nodes, nodeRuntime, continuationSourceIds(workflow.nodes)),
    }, input, nodeRuntime)
    this.publishInitialRun(run)
    return locale ? this.workflowRunsService.localizeRun(run, locale) : run
  }

  private async runWorkflow(metadata: Awaited<ReturnType<WorkflowsService['getWorkflowMetadata']>>) {
    const snapshot = await this.workflowYjsRoomService.compactWorkflow(metadata, 'create_run')
    if (snapshot.version !== metadata.version) {
      await this.repositories.definitions.touch(metadata.id, nowIso(), snapshot.version)
    }
    return this.workflowFromSnapshot({ ...metadata, version: snapshot.version }, snapshot)
  }

  private async assertRunBilling(workflow: Workflow, input: CreateWorkflowRunInput, accountId: string) {
    // Only what this run executes is billed: the selected node and what it contains. A canvas
    // holding video nodes must not stop an image-only run for want of a video connection.
    // A node inside a flow runs with its flow, so the flow is the scope then. (Each task still
    // checks its own billing when it is created; this is the early, whole-run check.)
    const parentOf = new Map(workflow.nodes.map(node => [node.id, node.parentId]))
    const selectedParent = workflow.nodes.find(node => node.id === parentOf.get(input.selectedNodeId))
    const scopeRoot = selectedParent?.data.nodeType === 'flow_group' ? selectedParent.id : input.selectedNodeId
    const inRun = (nodeId: string): boolean => {
      const seen = new Set<string>()
      for (let current: string | undefined = nodeId; current && !seen.has(current); current = parentOf.get(current)) {
        if (current === scopeRoot) return true
        seen.add(current)
      }
      return false
    }
    const capabilities = new Set(workflow.nodes.filter(node => inRun(node.id)).flatMap((node) =>
      node.data.nodeType === 'image_generation'
        ? ['image' as const]
        : node.data.nodeType === 'video_generation' ? ['video' as const] : []))
    const billingModes = this.credentialResolver
      ? await Promise.all([...capabilities].map((capability) =>
          this.credentialResolver!.billingMode(accountId, capability)))
      : ['platform_credit' as const]
    await this.operationGuard?.assertBillingAllowed({ billableAccountId: accountId, billingModes })
  }

  private publishInitialRun(run: WorkflowRun) {
    // The initial "running" signal; per-node task transitions are owned by the run executor's
    // event publisher (startNode/observeRunningNode), which fires during the synchronous reconcile.
    this.publishWorkflowEvent({
      id: createWorkflowEventId(),
      accountId: run.accountId,
      createdAt: run.updatedAt,
      payload: { runId: run.id, status: run.status },
      type: 'workflow.run.updated',
      version: run.workflowVersion,
      workflowId: run.workflowId,
    })
  }

  /** Prepare once per canvas observation. Only the local write joins the caller's transaction. */
  async prepareRestrictedRuns(accountId: string, workflowId: string, inputs: readonly CreateWorkflowRunInput[], realPersonMode: boolean,
    project?: (canvas: Pick<Workflow, 'nodes' | 'edges'>) => Pick<Workflow, 'nodes' | 'edges'>) {
    const base = await this.runWorkflow(await this.getWorkflowMetadata(workflowId, accountId))
    const workflow = project ? { ...base, ...project(base) } : base
    const runtime = await this.repositories.nodeTasks.listLatestNodeTasks(workflowId)
    // The same source can supply both a regular reference and a continuation. Pin its
    // regular view; only the last-frame selector may wait for a newer successful take.
    const deferred = workflow.nodes.flatMap(node => node.data.nodeType === 'video_generation' && !node.data.mediaView?.taskId ? [node.id] : [])
    const nodes = materializeEffectiveMediaViews(workflow.nodes, runtime)
    const observed = new Map(runtime.map(row => [row.nodeId, row]))
    const earlier = new Set<string>()
    const prepared = []
    for (const input of inputs) {
      await this.assertRunBilling(workflow, input, accountId)
      const snapshot = await this.workflowRunsService.prepareRunFromSnapshot({ ...workflow, nodes }, input, earlier, deferred)
      for (const nodeId of snapshot.executableNodeIds) earlier.add(nodeId)
      const sources = continuationSourceIds(snapshot.snapshotNodes.filter(node => snapshot.executableNodeIds.includes(node.id)))
      const constraints = await quotePreparedRun(snapshot, this.tasksService, realPersonMode, deferred.filter(id => sources.has(id)))
      const verifyRuntime = async (tx: MinaDbTransaction) => {
        const current = await this.repositories.nodeTasks.listLatestNodeTasks(workflowId, tx)
        const latest = new Map(current.map(row => [row.nodeId, row]))
        for (const id of snapshot.executableNodeIds) {
          const before = observed.get(id), after = latest.get(id)
          if (before?.latestTaskId !== after?.latestTaskId || before?.status !== after?.status
            || before?.latestSucceededTaskId !== after?.latestSucceededTaskId) {
            throw new HttpError(409, 'WORKFLOW_VERSION_CONFLICT', 'A selected node changed during preparation.')
          }
        }
        const effective = new Map(materializeEffectiveMediaViews(workflow.nodes, current).map(node => [node.id, node]))
        const checked = snapshot.snapshotNodes.map(node => {
          const source = effective.get(node.id)
          if (!source || (source.data.nodeType !== 'image_generation' && source.data.nodeType !== 'video_generation')) return node
          const data = { ...node.data } as typeof source.data
          if (source.data.mediaView) data.mediaView = source.data.mediaView
          else delete data.mediaView
          return { ...node, data } as WorkflowCanvasNode
        })
        if (executionIdentity({ ...snapshot, snapshotNodes: checked }, realPersonMode, constraints.deferredSources) !== constraints.semanticHash) {
          throw new HttpError(409, 'WORKFLOW_VERSION_CONFLICT', 'An effective input changed during preparation.')
        }
      }
      const insert = async (tx: MinaDbTransaction, key: string) => {
        if (!this.repositories.runs.insertPrepared) throw new Error('The run repository cannot accept a restricted run.')
        const id = await this.repositories.runs.insertPrepared({ ...snapshot, run: { ...snapshot.run, idempotencyKey: key,
          executionConstraints: constraints } }, tx, () => verifyRuntime(tx))
        return { id, publish: async () => {
          const run = await this.workflowRunsService.getRun(id)
          this.publishInitialRun(await this.workflowRunsService.startPersistedRun(run))
        } }
      }
      const rendersAssetImage = snapshot.snapshotNodes.some(node => node.data.nodeType === 'image_generation'
        && node.data.config.assetBinding && snapshot.executableNodeIds.includes(node.id))
      prepared.push({ key: input.selectedNodeId, constraints, insert, rendersAssetImage })
    }
    return prepared
  }

  async runCostReceipt(accountId: string, workflowId: string, runId: string) {
    return this.repositories.runs.costReceipt?.(accountId, workflowId, runId)
  }

  async cancelRun(runId: string): Promise<void> {
    await this.getRun(runId)
    await this.workflowRunsService.cancelRun(runId)
  }

  async reconcileRunningRuns(): Promise<WorkflowRun[]> {
    return this.workflowRunsService.reconcileRunningRuns()
  }

  async reconcileRun(runId: string): Promise<WorkflowRun> {
    return this.workflowRunsService.reconcileRun(runId)
  }

  /** The run a request identity created on this workflow, if any. */
  async findRunByIdempotencyKey(accountId: string, workflowId: string, idempotencyKey: string): Promise<WorkflowRun | undefined> {
    const run = await this.workflowRunsService.findRunByIdempotencyKey(accountId, idempotencyKey)
    return run?.workflowId === workflowId ? run : undefined
  }

  findRunsByIdempotencyPrefix(accountId: string, workflowId: string, prefix: string): Promise<WorkflowRun[]> {
    return this.workflowRunsService.findRunsByIdempotencyPrefix(accountId, workflowId, prefix)
  }

  async publishTaskStatusUpdates(tasks: readonly Task[]): Promise<void> {
    if (tasks.length === 0) {
      return
    }
    const taskById = new Map(tasks.map((task) => [task.id, task]))
    const links = await this.repositories.nodeTasks.listTaskRuntimeLinks([...taskById.keys()])
    for (const link of links) {
      const task = taskById.get(link.taskId)
      if (!task) {
        continue
      }
      this.workflowRunEventPublisher.publishNodeTaskStatus({
        nodeId: link.nodeId,
        run: {
          accountId: link.accountId,
          workflowId: link.workflowId,
          workflowVersion: link.workflowVersion,
        },
        status: task.status,
        taskCreatedAt: task.createdAt,
        taskId: task.id,
        taskUpdatedAt: task.updatedAt,
        inputDigest: link.inputDigest,
      })
      if (task.status === 'succeeded' && task.kind === 'video_generation' && this.continuationTailRegistration) {
        void this.registerContinuationTail(task, link.workflowId, link.nodeId).catch((error: unknown) =>
          appLogger.warn({ error, taskId: task.id }, 'Registering a continuation\'s tail frame ahead failed; the continuation registers it itself.'))
      }
    }
  }

  /** Only when some node on the canvas opens on this node's last frame. */
  private async registerContinuationTail(task: Task, workflowId: string, nodeId: string): Promise<void> {
    const metadata = await this.repositories.definitions.findById(workflowId)
    if (!metadata) return
    const snapshot = await this.workflowYjsRoomService.snapshotForWorkflow(metadata)
    const continued = snapshot.nodes.some(node => (node.data.nodeType === 'video_generation' || node.data.nodeType === 'image_generation')
      && Object.values(node.data.mediaSlots ?? {}).some(items => items?.some(item => item.source.type === 'node_output'
        && item.source.nodeId === nodeId && item.source.selector?.role === 'last_frame')))
    if (!continued) return
    const output = task.output ?? await this.tasksService.getTaskOutputForAccount(task.accountId, task.id)
    const frames = (output?.resources ?? []).flatMap(resource => resource.kind === 'image' && resource.role === 'last_frame' && resource.mediaObjectId ? [resource.mediaObjectId] : [])
    if (frames.length) await this.continuationTailRegistration!({ task, workflowId, mediaObjectIds: frames })
  }

  private publishWorkflowEvent(event: WorkflowEvent): void {
    this.workflowEventBus?.publish(event)
  }

  private async getWorkflowMetadata(id: string, accountId: string): Promise<WorkflowSummary> {
    const metadata = await this.repositories.definitions.findById(id)
    if (!metadata) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', {
        fallbackMessage: 'Workflow not found.',
        messageKey: 'api_error_workflow_not_found',
      })
    }
    this.assertAccountAccess(metadata.accountId, accountId)
    return metadata
  }

  private workflowFromSnapshot(metadata: WorkflowSummary, snapshot: WorkflowYjsSnapshot): Workflow {
    return {
      id: metadata.id,
      accountId: metadata.accountId,
      name: metadata.name,
      version: snapshot.version,
      nodes: snapshot.nodes,
      edges: snapshot.edges,
      ...(Object.keys(snapshot.shotBindings).length ? { shotBindings: snapshot.shotBindings } : {}),
      createdAt: metadata.createdAt,
      updatedAt: metadata.updatedAt,
    }
  }

  private assertAccountAccess(resourceAccountId: string, expectedAccountId: string): void {
    if (resourceAccountId !== expectedAccountId) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', {
        fallbackMessage: 'Workflow not found.',
        messageKey: 'api_error_workflow_not_found',
      })
    }
  }
}
