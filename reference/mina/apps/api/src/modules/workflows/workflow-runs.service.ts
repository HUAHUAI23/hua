import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { isAssetFlowConnection, normalizeWorkflowMediaSourceScopes } from '@mina/contracts/modules/canvas/group-conversion'
import type { Task } from '@mina/contracts/modules/tasks'
import type {
  CreateWorkflowRunInput,
  Workflow,
  WorkflowSummary,
  WorkflowRun,
  WorkflowRunListQuery,
  WorkflowRunListResponse,
} from '@mina/contracts/modules/workflows'
import { summarizeWorkflowRun } from '@mina/contracts/modules/workflows'
import { storyboardNodeInputDigest } from '@mina/contracts/modules/series/storyboard-video-sync'
import type { MinaLocale } from '@mina/i18n'

import { HttpError } from '../../lib/http/http-error'
import { publicErrorDetails } from '../../lib/http/localized-error'
import type { TaskConfigAssembler } from '../tasks/config/task-config-assembler'
import type { TasksService } from '../tasks/tasks.service'
import {
  findNearestFlowGroupId,
  getNodeMap,
  isDescendantOf,
  isExecutableNode,
  isMediaWorkflowNode,
  sortNodesForExecution,
} from './graph'
import { findCurrentOutput, slotToResourceKind } from './media/media-input-builder'
import { activeMediaSlotItemsForNode, nodeOutputDependenciesForNode } from './media/node-media-slots'
import { materializeVideoInputs } from './media/materialize-video-inputs'
import { continuationSourceMissingError, isContinuationItem } from './media/continuation-sources'
import { videoInputProblem } from '@mina/contracts/modules/media/video-input'
import type { WorkflowMediaResolver } from './media/workflow-media-resolver'
import type { WorkflowNodeRuntimeRow, WorkflowNodeTaskRepository } from './repositories/workflow-node-task.repository'
import type { CreateRunWithSnapshotInput, WorkflowRunRepository } from './repositories/workflow-run.repository'
import type { WorkflowRunNodeStateRepository } from './repositories/workflow-run-node-state.repository'
import type { WorkflowRunNodeDependency, WorkflowRunRecord } from './repositories/workflow-types'
import { validateFlowGroup } from './validation'
import { NoopWorkflowRunEventLog, workflowRunEventPayload, type WorkflowRunEventLog } from './workflow-events'
import {
  NoopWorkflowRunEventPublisher,
  type WorkflowRunEventPublisher,
} from './workflow-run-event-publisher'
import { WorkflowRunExecutor } from './run-executor'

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
    fallbackMessage: 'The workflow run list cursor is invalid.',
    issues: [{ code: 'INVALID', message: 'Invalid cursor.', path: ['cursor'] }],
    messageKey: 'api_error_validation_failed',
  })

const cloneNodes = (nodes: Workflow['nodes']): Workflow['nodes'] => structuredClone(nodes)
const cloneEdges = (edges: Workflow['edges']): Workflow['edges'] => structuredClone(edges)
type WorkflowSnapshotInput = WorkflowSummary & Pick<Workflow, 'edges' | 'nodes'>

const runRecordFromRun = (run: WorkflowRun): WorkflowRunRecord => ({
  id: run.id,
  workflowId: run.workflowId,
  accountId: run.accountId,
  workflowVersion: run.workflowVersion,
  runMode: run.runMode,
  selectedNodeId: run.selectedNodeId,
  ...(run.scopeGroupNodeId ? { scopeGroupNodeId: run.scopeGroupNodeId } : {}),
  status: run.status,
  ...(run.error ? { error: run.error } : {}),
  createdAt: run.createdAt,
  updatedAt: run.updatedAt,
  ...(run.startedAt ? { startedAt: run.startedAt } : {}),
  ...(run.completedAt ? { completedAt: run.completedAt } : {}),
})

interface WorkflowRunsServiceRepositories {
  nodeStates: WorkflowRunNodeStateRepository
  nodeTasks: WorkflowNodeTaskRepository
  runs: WorkflowRunRepository
}

export class WorkflowRunsService {
  private readonly runExecutor: WorkflowRunExecutor

  constructor(
    private readonly repositories: WorkflowRunsServiceRepositories,
    private readonly tasksService: TasksService,
    private readonly taskConfigAssembler: TaskConfigAssembler,
    workflowMediaResolver: WorkflowMediaResolver,
    private readonly workflowRunEventLog: WorkflowRunEventLog = new NoopWorkflowRunEventLog(),
    private readonly eventPublisher: WorkflowRunEventPublisher = new NoopWorkflowRunEventPublisher(),
  ) {
    this.runExecutor = new WorkflowRunExecutor(
      repositories,
      tasksService,
      taskConfigAssembler,
      workflowMediaResolver,
      workflowRunEventLog,
      eventPublisher,
    )
  }

  async createRunFromSnapshot(
    workflow: WorkflowSnapshotInput,
    input: CreateWorkflowRunInput,
    runtime: readonly WorkflowNodeRuntimeRow[],
  ): Promise<WorkflowRun> {
    const prepared = await this.prepareRunFromSnapshot(workflow, input)
    const selected = workflow.nodes.find(node => node.id === input.selectedNodeId)
    if (!input.targetNodeIds?.length && selected?.data.nodeType === 'node_group' && selected.data.config.section?.kind === 'episode_assets') {
      prepared.assetSectionRuntime = new Map(runtime.map(row => [row.nodeId, row.status]))
    }
    const created = await this.repositories.runs.createRunWithSnapshot(prepared)
    return this.startPersistedRun(created)
  }

  async startPersistedRun(created: WorkflowRun): Promise<WorkflowRun> {
    await this.recordWorkflowRunEvent(created, 'workflow.run.created', 'Workflow run was created.')
    return this.reconcileRun(created.id)
  }

  async prepareRunFromSnapshot(workflow: WorkflowSnapshotInput, input: CreateWorkflowRunInput,
    precedingNodes: ReadonlySet<string> = new Set(), deferredSources: readonly string[] = []): Promise<CreateRunWithSnapshotInput> {
    const retainedNodesById = getNodeMap(workflow.nodes)
    // Older compiled plans and ungrouped canvases can retain run_output outside
    // a flow. Repair the execution snapshot so saved nodes work without rewiring.
    workflow = { ...workflow, ...materializeVideoInputs(normalizeWorkflowMediaSourceScopes(workflow.nodes), workflow.edges, task => this.taskConfigAssembler.mediaCapabilities(task)) }
    const nodeMap = getNodeMap(workflow.nodes)
    const selectedNode = nodeMap.get(input.selectedNodeId)
    if (!selectedNode) {
      throw new HttpError(404, 'WORKFLOW_NODE_NOT_FOUND', {
        fallbackMessage: 'Selected workflow node not found.',
        messageKey: 'api_error_workflow_node_not_found',
      })
    }
    const assetSection = selectedNode.data.nodeType === 'node_group' && selectedNode.data.config.section?.kind === 'episode_assets'
    if (selectedNode.data.nodeType !== 'flow_group' && !assetSection && !isExecutableNode(selectedNode)) {
      throw new HttpError(422, 'WORKFLOW_NODE_NOT_EXECUTABLE', {
        fallbackMessage: 'Selected workflow node is not executable.',
        messageKey: 'api_error_workflow_node_not_executable',
      })
    }

    const target = this.resolveRunTarget(workflow, selectedNode, input.targetNodeIds)
    const scopeGroupNodeId = target.scopeGroupNodeId
    const executableNodeIds = target.executableNodeIds
    if (input.targetNodeIds?.length) {
      // A node of the group that is not being run is read as it is now, not waited for.
      const running = new Set(executableNodeIds)
      workflow = { ...workflow, nodes: workflow.nodes.map(node => {
        if (!running.has(node.id) || !('mediaSlots' in node.data) || !node.data.mediaSlots) return node
        const slots = Object.fromEntries(Object.entries(node.data.mediaSlots).map(([slot, items]) => [slot, (items ?? []).map(item =>
          item.source.type === 'node_output' && item.source.resolve === 'run_output' && !running.has(item.source.nodeId)
            ? { ...item, source: { ...item.source, resolve: 'current_media' as const } } : item)]))
        return { ...node, data: { ...node.data, mediaSlots: slots } } as typeof node
      }) }
    }
    for (const nodeId of executableNodeIds) {
      const retained = retainedNodesById.get(nodeId)
      if (retained?.data.nodeType === 'image_generation' && retained.data.config.assetBinding?.request) {
        const draft = retained.data.config.task
        const count = retained.data.mediaSlots?.inputImages?.length ?? 0
        const max = draft && this.taskConfigAssembler.mediaCapabilities(draft)?.inputImages?.max
        if (!draft || count > (max ?? 0)) throw new HttpError(422, 'WORKFLOW_IMAGE_INPUT_INVALID',
          `The selected model accepts ${max ?? 0} image inputs. This request has ${count}.`)
      }
      if (retained?.data.nodeType !== 'video_generation' || !retained.data.config.videoInput) continue
      const problem = videoInputProblem(retained.data.mediaSlots ?? {}, retained.data.config.videoInput,
        retained.data.config.task ? this.taskConfigAssembler.mediaCapabilities(retained.data.config.task) : undefined)
      if (problem) throw new HttpError(422, 'WORKFLOW_VIDEO_INPUT_INVALID', {
        fallbackMessage: problem === 'firstFrame' ? 'Choose a first-frame image.' : problem === 'limit'
          ? 'Reference media exceed this model’s limits.' : 'The selected video input mode is not supported by this model.',
        messageKey: 'api_error_workflow_validation_failed',
      })
    }
    const dependencies = scopeGroupNodeId
      ? this.deriveDependencies(workflow, executableNodeIds)
      : []

    if (scopeGroupNodeId) {
      const group = nodeMap.get(scopeGroupNodeId)
      validateFlowGroup(workflow.nodes, workflow.edges, scopeGroupNodeId,
        (group?.data.nodeType === 'flow_group' && group.data.config.assetIds?.length)
          || (group?.data.nodeType === 'node_group' && group.data.config.section?.kind === 'episode_assets') ? executableNodeIds : undefined)
    } else {
      await this.preflightIsolatedNode(workflow, selectedNode, precedingNodes, deferredSources)
    }

    // Digests come from the nodes as authored, not the repaired execution snapshot, so the canvas
    // can compare them with the nodes it holds.
    const inputDigests = Object.fromEntries(executableNodeIds.flatMap((nodeId) => {
      const retained = retainedNodesById.get(nodeId)
      return retained && (retained.data.nodeType === 'image_generation' || retained.data.nodeType === 'video_generation')
        ? [[nodeId, storyboardNodeInputDigest(retained)]] : []
    }))
    const timestamp = nowIso()
    const run: WorkflowRun = {
      id: createId('workflow_run'),
      workflowId: workflow.id,
      accountId: workflow.accountId,
      workflowVersion: workflow.version,
      runMode: scopeGroupNodeId ? 'flow_group' : 'isolated_node',
      selectedNodeId: selectedNode.id,
      ...(scopeGroupNodeId ? { scopeGroupNodeId } : {}),
      snapshotNodes: cloneNodes(workflow.nodes),
      snapshotEdges: cloneEdges(workflow.edges),
      nodeStates: Object.fromEntries(executableNodeIds.map((nodeId) => [nodeId, {
        status: 'pending' as const,
        ...(inputDigests[nodeId] ? { inputDigest: inputDigests[nodeId] } : {}),
      }])),
      status: 'running',
      createdAt: timestamp,
      updatedAt: timestamp,
      startedAt: timestamp,
    }

    return {
      run: { ...runRecordFromRun(run), ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}) },
      snapshotNodes: run.snapshotNodes,
      snapshotEdges: run.snapshotEdges,
      executableNodeIds,
      inputDigests,
      dependencies: dependencies.map((dependency) => ({
        ...dependency,
        workflowRunId: run.id,
      })),
    }
  }

  findRunByIdempotencyKey(accountId: string, idempotencyKey: string): Promise<WorkflowRun | undefined> {
    return this.repositories.runs.findRunByIdempotencyKey(accountId, idempotencyKey)
  }

  findRunsByIdempotencyPrefix(accountId: string, workflowId: string, prefix: string): Promise<WorkflowRun[]> {
    return this.repositories.runs.findRunsByIdempotencyPrefix(accountId, workflowId, prefix)
  }

  async cancelRun(runId: string): Promise<void> {
    const run = await this.getRun(runId)
    if (run.status !== 'running' && run.status !== 'queued') {
      const prior = (await this.repositories.runs.getSnapshot(runId))?.run
      if (prior?.executionConstraints) {
        if (prior.status === 'cancelled') await this.cancelRestrictedTasks(prior)
        return
      }
      throw new HttpError(409, 'WORKFLOW_RUN_NOT_CANCELLABLE', {
        fallbackMessage: 'Only queued or running workflow runs can be cancelled.',
        messageKey: 'api_error_workflow_run_not_cancellable',
      })
    }

    const cancelled = await this.repositories.runs.cancelRun(runId, nowIso())
    if (cancelled) {
      await this.workflowRunEventLog.record({
        eventType: 'workflow.run.cancelled',
        message: 'Workflow run was cancelled.',
        payload: workflowRunEventPayload({ ...run, status: 'cancelled' }),
        workflowRunId: run.id,
      })
      this.eventPublisher.publishRunStatus({ run: cancelled, runId: cancelled.id, status: cancelled.status })
      await this.cancelRestrictedTasks(cancelled)
    }
  }

  private async cancelRestrictedTasks(run: import('./repositories/workflow-types').WorkflowRunRecord) {
    // The run has already closed under its row lock. Late task inserts must observe
    // that status, and a retry can find every already committed task by its key.
    for (const node of Object.keys(run.executionConstraints?.nodes ?? {})) {
      await this.tasksService.cancelByCreationKey(run.accountId, `workflow_run:${run.id}:node:${node}`)
    }
  }

  async getRun(runId: string): Promise<WorkflowRun> {
    const run = await this.repositories.runs.findRunById(runId)
    if (!run) {
      throw new HttpError(404, 'WORKFLOW_RUN_NOT_FOUND', {
        fallbackMessage: 'Workflow run not found.',
        messageKey: 'api_error_workflow_run_not_found',
      })
    }
    return run
  }

  async getTask(accountId: string, taskId: string): Promise<Task> {
    return this.tasksService.getTaskForAccount(accountId, taskId)
  }

  async getTaskLocalized(accountId: string, taskId: string, locale: MinaLocale): Promise<Task> {
    return this.tasksService.getTaskForAccountLocalized(accountId, taskId, locale)
  }

  async listRuns(workflowId?: string, query: Partial<WorkflowRunListQuery> = {}): Promise<WorkflowRunListResponse> {
    if (query.cursor && !isValidCreatedAtIdCursor(query.cursor)) {
      throw invalidCursorError()
    }
    // Lists never carry canvas snapshots: the canvas polls this while runs are active.
    const result = await this.repositories.runs.listRuns({
      ...(query.cursor ? { cursor: query.cursor } : {}),
      ...(query.limit ? { limit: query.limit } : {}),
      ...(workflowId ? { workflowId } : {}),
    })
    return { items: result.items.map(summarizeWorkflowRun), ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}) }
  }

  async listRunsLocalized(
    workflowId: string | undefined,
    locale: MinaLocale,
    query: Partial<WorkflowRunListQuery> = {},
  ): Promise<WorkflowRunListResponse> {
    if (query.cursor && !isValidCreatedAtIdCursor(query.cursor)) {
      throw invalidCursorError()
    }
    const result = await this.repositories.runs.listRuns({
      ...(query.cursor ? { cursor: query.cursor } : {}),
      ...(query.limit ? { limit: query.limit } : {}),
      ...(workflowId ? { workflowId } : {}),
    })
    return {
      items: result.items.map((run) => summarizeWorkflowRun(this.localizeRun(run, locale))),
      ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}),
    }
  }

  localizeRun(run: WorkflowRun, locale: MinaLocale): WorkflowRun {
    return {
      ...run,
      ...(run.error ? { error: publicErrorDetails(run.error, locale) } : {}),
      nodeStates: Object.fromEntries(
        Object.entries(run.nodeStates).map(([nodeId, state]) => [
          nodeId,
          state.error
            ? {
                ...state,
                error: publicErrorDetails(state.error, locale),
              }
            : state,
        ]),
      ),
    }
  }

  async reconcileRunningRuns(): Promise<WorkflowRun[]> {
    return this.runExecutor.reconcileRunningRuns()
  }

  async reconcileRun(runId: string): Promise<WorkflowRun> {
    return this.runExecutor.reconcileRun(runId)
  }

  private deriveDependencies(
    workflow: WorkflowSnapshotInput,
    executableNodeIds: string[],
  ): Omit<WorkflowRunNodeDependency, 'workflowRunId'>[] {
    const executableIds = new Set(executableNodeIds)
    return sortNodesForExecution(
      workflow.nodes.filter(
        (node) => isExecutableNode(node) && executableIds.has(node.id),
      ),
    ).flatMap((node) =>
      nodeOutputDependenciesForNode(node, workflow.edges)
        .filter((sourceId) => executableIds.has(sourceId))
        .map((sourceId) => ({
          nodeId: node.id,
          dependsOnNodeId: sourceId,
        })),
    )
  }

  private flowGroupExecutableNodeIds(workflow: WorkflowSnapshotInput, scopeGroupNodeId: string): string[] {
    const nodeMap = getNodeMap(workflow.nodes)
    const scope = nodeMap.get(scopeGroupNodeId)
    // Running an episode's asset section renders its images. A video placed in it (a shot's video
    // dragged there, say) is not an asset and is not rendered or paid for by an asset run.
    const assetSection = scope?.data.nodeType === 'node_group' && scope.data.config.section?.kind === 'episode_assets'
    return sortNodesForExecution(
      workflow.nodes.filter(
        (node) => isExecutableNode(node) && isDescendantOf(node.id, scopeGroupNodeId, nodeMap) && (!assetSection || node.data.nodeType !== 'video_generation'),
      ),
    ).map((node) => node.id)
  }

  private resolveRunTarget(
    workflow: WorkflowSnapshotInput,
    selectedNode: WorkflowCanvasNode,
    targetNodeIds?: readonly string[],
  ): { executableNodeIds: string[]; scopeGroupNodeId?: string } {
    const nodeMap = getNodeMap(workflow.nodes)
    if (selectedNode.data.nodeType === 'flow_group'
      || (selectedNode.data.nodeType === 'node_group' && selectedNode.data.config.section?.kind === 'episode_assets')) {
      if (targetNodeIds?.length) {
        const inGroup = new Set(this.flowGroupExecutableNodeIds(workflow, selectedNode.id))
        const wanted = new Set(targetNodeIds)
        if ([...wanted].some(nodeId => !inGroup.has(nodeId))) {
          throw new HttpError(422, 'WORKFLOW_NODE_NOT_EXECUTABLE', {
            fallbackMessage: 'A node to run is not part of the selected group.',
            messageKey: 'api_error_workflow_node_not_executable',
          })
        }
        return { scopeGroupNodeId: selectedNode.id, executableNodeIds: sortNodesForExecution(workflow.nodes.filter(node => wanted.has(node.id))).map(node => node.id) }
      }
      return {
        scopeGroupNodeId: selectedNode.id,
        executableNodeIds: this.upstreamClosureNodeIds(workflow, selectedNode.id,
          this.flowGroupExecutableNodeIds(workflow, selectedNode.id)),
      }
    }

    const scopeGroupNodeId = findNearestFlowGroupId(selectedNode.id, nodeMap)
    if (!scopeGroupNodeId) {
      return { executableNodeIds: [selectedNode.id] }
    }

    return {
      scopeGroupNodeId,
      executableNodeIds: this.upstreamClosureNodeIds(workflow, scopeGroupNodeId, [selectedNode.id]),
    }
  }

  private upstreamClosureNodeIds(workflow: WorkflowSnapshotInput, scopeGroupNodeId: string, targetNodeIds: string[]): string[] {
    const nodeMap = getNodeMap(workflow.nodes)
    const scopedExecutableIds = new Set(
      workflow.nodes
        .filter((node) => isExecutableNode(node) && isDescendantOf(node.id, scopeGroupNodeId, nodeMap))
        .map((node) => node.id),
    )
    const closure = new Set<string>()
    const visit = (nodeId: string, consumerId?: string): void => {
      if (closure.has(nodeId) || (!scopedExecutableIds.has(nodeId)
        && (!consumerId || !isAssetFlowConnection(nodeId, consumerId, nodeMap)))) {
        return
      }
      closure.add(nodeId)
      const node = nodeMap.get(nodeId)
      if (!node) {
        return
      }
      for (const sourceId of nodeOutputDependenciesForNode(node, workflow.edges)) {
        visit(sourceId, nodeId)
      }
    }
    targetNodeIds.forEach(nodeId => visit(nodeId))
    return sortNodesForExecution(workflow.nodes.filter((node) => closure.has(node.id))).map((node) => node.id)
  }

  private async preflightIsolatedNode(workflow: WorkflowSnapshotInput, node: WorkflowCanvasNode, preceding: ReadonlySet<string>,
    deferredSources: readonly string[]): Promise<void> {
    const nodeMap = getNodeMap(workflow.nodes)
    for (const item of activeMediaSlotItemsForNode(node)) {
      if (!item.required) {
        continue
      }

      if (item.source.type === 'media_object' || item.source.type === 'external_url') {
        continue
      }

      if (item.source.resolve !== 'current_media') {
        throw new HttpError(
          422,
          'WORKFLOW_ISOLATED_RUN_OUTPUT_SELECTOR',
          {
            fallbackMessage: 'Ordinary canvas execution requires current media selectors.',
            messageKey: 'api_error_workflow_isolated_run_output_selector',
          },
        )
      }

      const sourceNode = nodeMap.get(item.source.nodeId)
      const missing = () => sourceNode && isContinuationItem(item)
        ? continuationSourceMissingError(sourceNode)
        : new HttpError(422, 'WORKFLOW_UPSTREAM_OUTPUT_MISSING', {
            fallbackMessage: 'Required upstream MediaView output is missing.',
            messageKey: 'api_error_workflow_upstream_output_missing',
          })
      if (!sourceNode || !isMediaWorkflowNode(sourceNode)) {
        throw missing()
      }
      // An unpinned continuation source still rendering is waited for; otherwise its latest success is read.
      const view = isContinuationItem(item) && deferredSources.includes(sourceNode.id) ? undefined : sourceNode.data.mediaView
      let taskId = view?.taskId
      if (!taskId && isContinuationItem(item)) {
        if (preceding.has(sourceNode.id)) continue
        if (await this.repositories.nodeStates.hasActiveNodeState({ workflowId: workflow.id, nodeId: sourceNode.id, exceptWorkflowRunId: '' })) continue
        const row = (await this.repositories.nodeTasks.listLatestNodeTasks(workflow.id)).find(candidate => candidate.nodeId === sourceNode.id)
        taskId = row?.status === 'succeeded' ? row.latestTaskId : row?.latestSucceededTaskId
      }
      if (!taskId) {
        throw missing()
      }

      const output = await this.tasksService.getTaskOutputForAccount(workflow.accountId, taskId)
      const resource = output ? findCurrentOutput(output, view ?? {}, item.source.selector) : undefined
      const expectedKind = slotToResourceKind(item.slot)
      if (!resource) {
        throw missing()
      }
      if (resource.kind !== expectedKind) {
        throw new HttpError(422, 'WORKFLOW_UPSTREAM_OUTPUT_KIND_MISMATCH', {
          fallbackMessage: 'Upstream output kind does not match target slot.',
          messageKey: 'api_error_workflow_upstream_output_kind_mismatch',
        })
      }
    }
  }

  private async recordWorkflowRunEvent(run: WorkflowRun, eventType: string, message: string): Promise<void> {
    await this.workflowRunEventLog.record({
      eventType,
      message,
      payload: workflowRunEventPayload(run),
      workflowRunId: run.id,
    })
  }
}
