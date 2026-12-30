import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { MediaSlotName } from '@mina/contracts/modules/media'
import type { MediaInput, TaskConfig } from '@mina/contracts/modules/tasks'
import type { ApiErrorMessageKey, MessageParams } from '@mina/i18n'

import { createLocalizedErrorDetails, localizedErrorFromUnknown } from '../../lib/http/localized-error'
import type { TaskConfigAssembler } from '../tasks/config/task-config-assembler'
import type { TasksService } from '../tasks/tasks.service'
import type { WorkflowMediaResolver } from './media/workflow-media-resolver'
import type { WorkflowNodeTaskRepository } from './repositories/workflow-node-task.repository'
import type { WorkflowRunNodeStateRepository } from './repositories/workflow-run-node-state.repository'
import type { WorkflowRunRecord } from './repositories/workflow-types'
import { buildMediaEnvelope } from './task-config'
import { HttpError } from '../../lib/http/http-error'
import { equivalentGenerationConfig } from './reusable-generation'
import { workflowRunEventPayload, type WorkflowRunEventLog } from './workflow-events'
import {
  NoopWorkflowRunEventPublisher,
  type WorkflowRunEventPublisher,
} from './workflow-run-event-publisher'

export interface StartNodeInput {
  edges: WorkflowCanvasEdge[]
  getSourceNode(nodeId: string): Promise<WorkflowCanvasNode | undefined>
  /** Digest of the node inputs as authored when the run was created. */
  inputDigest?: string | undefined
  node: WorkflowCanvasNode
  run: WorkflowRunRecord
}

export interface StartNodeResult {
  error?: string
  progressed: boolean
}

interface WorkflowNodeExecutorDependencies {
  eventPublisher?: WorkflowRunEventPublisher
  nodeStates: WorkflowRunNodeStateRepository
  nodeTasks: WorkflowNodeTaskRepository
  taskConfigAssembler: TaskConfigAssembler
  tasksService: TasksService
  workflowMediaResolver: WorkflowMediaResolver
  workflowRunEventLog: WorkflowRunEventLog
}

export class WorkflowNodeExecutor {
  private readonly eventPublisher: WorkflowRunEventPublisher

  constructor(private readonly dependencies: WorkflowNodeExecutorDependencies) {
    this.eventPublisher = dependencies.eventPublisher ?? new NoopWorkflowRunEventPublisher()
  }

  async observeRunningNode(input: {
    inputDigest?: string | undefined
    node: WorkflowCanvasNode
    run: WorkflowRunRecord
    taskId: string
  }): Promise<StartNodeResult> {
    const task = await this.dependencies.tasksService.getTask(input.taskId)
    const timestamp = new Date().toISOString()
    if (task.status === 'succeeded' && task.output) {
      const updated = await this.dependencies.nodeStates.markNodeSucceeded({
        workflowRunId: input.run.id,
        nodeId: input.node.id,
        taskId: task.id,
        output: task.output,
        completedAt: timestamp,
      })
      if (!updated) {
        return { progressed: false }
      }
      await this.recordWorkflowRunEvent(input.run, 'workflow.node.succeeded', 'Workflow node completed successfully.', {
        nodeId: input.node.id,
        outputResourceCount: task.output.resources.length,
        taskId: task.id,
      })
      this.eventPublisher.publishNodeTaskStatus({
        nodeId: input.node.id,
        run: input.run,
        status: 'succeeded',
        taskCreatedAt: task.createdAt,
        taskId: task.id,
        taskUpdatedAt: task.updatedAt,
        inputDigest: input.inputDigest,
      })
      return { progressed: true }
    }

    if (task.status === 'failed' || task.status === 'cancelled') {
      const message = `Task ${task.id} ended with status ${task.status}.`
      const error = createLocalizedErrorDetails({
        code: task.error?.code ?? 'WORKFLOW_NODE_FAILED',
        debugMessage: task.error?.debugMessage ?? message,
        fallbackMessage: task.error?.message ?? message,
        messageKey: (task.error?.messageKey as ApiErrorMessageKey | undefined) ?? 'api_error_workflow_node_failed',
        ...(task.error?.params ? { params: task.error.params } : {}),
      })
      const updated = await this.dependencies.nodeStates.markNodeFailed({
        workflowRunId: input.run.id,
        nodeId: input.node.id,
        taskId: task.id,
        error,
        completedAt: timestamp,
      })
      if (!updated) {
        return { progressed: false }
      }
      await this.recordWorkflowRunEvent(input.run, 'workflow.node.failed', message, {
        nodeId: input.node.id,
        taskId: task.id,
      })
      this.eventPublisher.publishNodeTaskStatus({
        nodeId: input.node.id,
        run: input.run,
        status: task.status,
        taskCreatedAt: task.createdAt,
        taskId: task.id,
        taskUpdatedAt: task.updatedAt,
        inputDigest: input.inputDigest,
      })
      return { error: error.message, progressed: true }
    }

    return { progressed: false }
  }

  async startNode(input: StartNodeInput): Promise<StartNodeResult> {
    try {
      const canStart = await this.dependencies.nodeStates.tryMarkNodeStarting({
        workflowRunId: input.run.id,
        nodeId: input.node.id,
      })
      if (!canStart) {
        return { progressed: false }
      }

      const constraints = input.run.executionConstraints
      const authorization = constraints?.nodes?.[input.node.id]
      if (constraints && (constraints.version !== 1 || !authorization)) {
        throw new HttpError(409, 'GENERATION_AUTHORIZATION_CHANGED', 'This node is outside the authorized workflow.')
      }
      const taskConfig = await this.buildTaskConfigForNode(input)
      const reused = await this.reuseAssetOutput(input, taskConfig)
      if (reused) return reused
      const task = await this.dependencies.tasksService.createTask({
        accountId: input.run.accountId,
        config: taskConfig,
        ...(authorization ? { authorization,
          guardStart: (tx: import('../../db/client').MinaDbTransaction) => this.dependencies.nodeStates.tryMarkNodeStarting({
            workflowRunId: input.run.id, nodeId: input.node.id,
          }, tx) } : {}),
        idempotencyKey: `workflow_run:${input.run.id}:node:${input.node.id}`,
        // Whether this canvas is in real-person mode is the task's to find out (media review).
        workflowId: input.run.workflowId,
      })
      await this.dependencies.nodeTasks.linkNodeTask({
        nodeId: input.node.id,
        taskId: task.id,
        workflowId: input.run.workflowId,
        workflowRunId: input.run.id,
      })

      const startedAt = new Date().toISOString()
      const marked = await this.dependencies.nodeStates.markNodeRunning({
        workflowRunId: input.run.id,
        nodeId: input.node.id,
        taskId: task.id,
        startedAt,
      })
      if (!marked) {
        return { progressed: false }
      }

      const inputResourceCount = (await this.dependencies.tasksService.listTaskResources(task.id)).filter(
        (resource) => resource.direction === 'input',
      ).length
      await this.recordWorkflowRunEvent(input.run, 'workflow.node.task_created', 'Workflow node task was created.', {
        inputResourceCount,
        nodeId: input.node.id,
        taskId: task.id,
      })
      await this.recordWorkflowRunEvent(input.run, 'workflow.node.started', 'Workflow node started running.', {
        nodeId: input.node.id,
        taskId: task.id,
      })
      this.eventPublisher.publishNodeTaskStatus({
        nodeId: input.node.id,
        run: input.run,
        status: task.status,
        taskCreatedAt: task.createdAt,
        taskId: task.id,
        taskUpdatedAt: task.updatedAt,
        inputDigest: input.inputDigest,
      })

      return { progressed: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Workflow node execution failed.'
      // A refusal with its own code (no membership, allowance used up, ...) keeps it, so the
      // canvas can offer the action that resolves it instead of a generic failure.
      const details = error instanceof HttpError
        ? createLocalizedErrorDetails({
            code: error.code,
            debugMessage: error.message,
            fallbackMessage: error.fallbackMessage,
            ...(error.messageKey ? { messageKey: error.messageKey } : {}),
            ...(error.params ? { params: error.params as MessageParams } : {}),
          })
        : localizedErrorFromUnknown('WORKFLOW_NODE_FAILED', error, 'Workflow node execution failed.', {
            messageKey: 'api_error_workflow_node_failed',
          })
      const updated = await this.dependencies.nodeStates.markNodeFailed({
        workflowRunId: input.run.id,
        nodeId: input.node.id,
        error: details,
        expectedStatus: 'pending',
        completedAt: new Date().toISOString(),
      })
      if (!updated) {
        return { progressed: false }
      }
      await this.recordWorkflowRunEvent(input.run, 'workflow.node.failed', message, {
        nodeId: input.node.id,
      })
      return { error: details.message, progressed: true }
    }
  }

  private async reuseAssetOutput(input: StartNodeInput, config: TaskConfig): Promise<StartNodeResult | undefined> {
    const { node, run } = input
    // Clicking an individual node is an explicit regeneration request. A group
    // run can reuse unchanged completed images, including its upstream nodes.
    if (node.data.nodeType !== 'image_generation'
      || node.id === run.selectedNodeId || !run.scopeGroupNodeId) return
    if (!(node.data.config.assetBinding || node.data.config.planItemRef?.identityKey.startsWith('asset_variant:'))) return
    const view = node.data.mediaView
    if (!view?.taskId) return
    // An output made from other inputs than the node has now is not reused.
    const ranWith = (await this.dependencies.nodeTasks.findTaskRuntimeLink(view.taskId))?.inputDigest
    if (ranWith && input.inputDigest && ranWith !== input.inputDigest) return
    let task
    try { task = await this.dependencies.tasksService.getTaskForAccount(run.accountId, view.taskId) }
    catch (error) {
      if (error instanceof HttpError && error.status === 404) return
      throw error
    }
    if (task.status !== 'succeeded' || !task.output?.resources.length
      || !equivalentGenerationConfig(config, task.config)) return
    const images = task.output.resources.filter(resource => resource.kind === 'image' && resource.role === 'generated_image')
    if (!images.length || (view.outputResourceId && !images.some(resource => resource.id === view.outputResourceId))
      || (view.outputIndex !== undefined && !images.some(resource => resource.index === view.outputIndex))) return
    const reuseAllowed = await this.dependencies.nodeTasks.recordReusedTask({ nodeId: node.id, taskId: task.id,
      workflowId: run.workflowId, workflowRunId: run.id })
    if (!reuseAllowed) return
    const marked = await this.dependencies.nodeStates.markNodeRunning({ workflowRunId: run.id,
      nodeId: node.id, taskId: task.id, startedAt: new Date().toISOString() })
    if (!marked) return { progressed: false }
    await this.recordWorkflowRunEvent(run, 'workflow.node.output_reused', 'Reused an unchanged asset image.', { nodeId: node.id, taskId: task.id })
    return this.observeRunningNode({ inputDigest: input.inputDigest, node, run, taskId: task.id })
  }

  private async buildTaskConfigForNode(input: StartNodeInput): Promise<TaskConfig> {
    const { node, run } = input
    if (node.data.nodeType !== 'image_generation' && node.data.nodeType !== 'video_generation') {
      throw new Error('Node is not executable.')
    }
    if (!node.data.config.task) {
      throw new Error('Executable node is missing task config.')
    }
    if (node.data.config.task.kind !== node.data.nodeType) {
      throw new Error('Executable node task kind does not match node type.')
    }

    const inputs = await this.dependencies.workflowMediaResolver.resolveNodeMedia({
      node,
      edges: input.edges,
      getSourceNode: input.getSourceNode,
      getSourceNodeState: (nodeId) => this.dependencies.nodeStates.getNodeState(run.id, nodeId),
      getLatestSucceededTaskId: async (nodeId) => {
        const row = (await this.dependencies.nodeTasks.listLatestNodeTasks(run.workflowId)).find(candidate => candidate.nodeId === nodeId)
        return row?.status === 'succeeded' ? row.latestTaskId : row?.latestSucceededTaskId
      },
      run: {
        id: run.id,
        workflowId: run.workflowId,
        accountId: run.accountId,
        runMode: run.runMode,
        ...(run.executionConstraints ? { deferredSources: run.executionConstraints.deferredSources ?? [] } : {}),
      },
    })
    const inputsBySlot = inputs.reduce<Partial<Record<MediaSlotName, MediaInput[]>>>(
      (accumulator, item) => ({
        ...accumulator,
        [item.slot]: [...(accumulator[item.slot] ?? []), item.input],
      }),
      {},
    )
    return this.dependencies.taskConfigAssembler.prepare({
      draft: node.data.config.task,
      media: buildMediaEnvelope(inputsBySlot),
    })
  }

  private async recordWorkflowRunEvent(
    run: WorkflowRunRecord,
    eventType: string,
    message: string,
    payload: Record<string, unknown> = {},
  ): Promise<void> {
    await this.dependencies.workflowRunEventLog.record({
      eventType,
      message,
      ...(typeof payload.nodeId === 'string' ? { nodeId: payload.nodeId } : {}),
      payload: {
        ...workflowRunEventPayload({
          ...run,
          snapshotNodes: [],
          snapshotEdges: [],
          nodeStates: {},
        }),
        ...payload,
      },
      workflowRunId: run.id,
    })
  }
}
