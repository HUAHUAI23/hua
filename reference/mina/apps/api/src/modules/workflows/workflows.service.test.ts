import { describe, expect, test } from 'bun:test'
import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { MediaSlotName, NodeOutputSelector } from '@mina/contracts/modules/media'
import type { WorkflowEvent } from '@mina/contracts/modules/workflows/events'
import type { AiCredentialResolver } from '../ai-credentials/credential-resolver'
import type { OperationGuard } from '../security/operation-guard'

import { DEFAULT_ACCOUNT_ID } from '../accounts/accounts.data'
import { MediaObjectService } from '../media/media-object.service'
import { PricingService } from '../pricing/pricing.service'
import { TaskConfigAssembler } from '../tasks/config/task-config-assembler'
import { ModelRegistry } from '../tasks/models/model-registry'
import { standaloneProviderRouter } from '../../test/doubles/tasks/standalone-provider-router'
import { registerTaskModels } from '../tasks/models/register-models'
import { OutputPostProcessor } from '../tasks/output/output-post-processor'
import { TaskOutputFinalizer } from '../tasks/output/task-output-finalizer'
import { DeterministicVideoFrameGenerator } from '../tasks/output/video-frame-generator'
import type { TaskProvider } from '../tasks/providers/provider'
import { TasksService } from '../tasks/tasks.service'
import { validateCanvas } from './validation'
import { WorkflowMediaResolver } from './media/workflow-media-resolver'
import { InMemoryWorkflowEventBus } from './workflow-event-bus'
import { BusWorkflowRunEventPublisher } from './workflow-run-event-publisher'
import {
  FakeMediaObjectRepository,
  FakeObjectStorage,
  FakePricingRepository,
  FakeTaskRepository,
  FakeWorkflowDefinitionRepository,
  FakeWorkflowNodeTaskRepository,
  FakeWorkflowRunEventLog,
  FakeWorkflowRunRepository,
  FakeWorkflowYjsRepository,
} from '../../test/doubles'
import { WorkflowsService } from './workflows.service'
import { WorkflowYjsRoomService } from './collaboration/workflow-yjs-room.service'

const createWorkflowRepositories = (taskRepository: FakeTaskRepository) => {
  const runs = new FakeWorkflowRunRepository()
  return {
    definitions: new FakeWorkflowDefinitionRepository(),
    nodeStates: runs,
    nodeTasks: new FakeWorkflowNodeTaskRepository(runs, taskRepository),
    runs,
  }
}

const createServices = (taskProvider?: TaskProvider, workflowOptions: {
  credentialResolver?: AiCredentialResolver
  operationGuard?: OperationGuard
} = {}) => {
  const taskRepository = new FakeTaskRepository()
  const workflowRunEventLog = new FakeWorkflowRunEventLog()
  const modelRegistry = registerTaskModels(new ModelRegistry())
  const taskConfigAssembler = new TaskConfigAssembler(modelRegistry)
  const mediaObjectService = new MediaObjectService(
    new FakeMediaObjectRepository(),
    new FakeObjectStorage(),
    {
      fetch: async () => {
        throw new Error('fetcher not configured')
      },
    },
  )
  const tasksService = new TasksService(
    taskRepository,
    new PricingService(new FakePricingRepository()),
    taskProvider ?? standaloneProviderRouter(modelRegistry),
    modelRegistry,
    new TaskOutputFinalizer(mediaObjectService),
    new OutputPostProcessor(
      new DeterministicVideoFrameGenerator(mediaObjectService),
    ),
  )
  const workflowRepositories = createWorkflowRepositories(taskRepository)
  const workflowYjsRoomService = new WorkflowYjsRoomService(
    new FakeWorkflowYjsRepository(),
    undefined,
    {
      onSnapshotSaved: async ({ timestamp, version, workflowId }) => {
        await workflowRepositories.definitions.touch(workflowId, timestamp, version)
      },
    },
  )
  const workflowEventBus = new InMemoryWorkflowEventBus()
  const workflowsService = new WorkflowsService(
    workflowRepositories,
    tasksService,
    taskConfigAssembler,
    new WorkflowMediaResolver(mediaObjectService, tasksService),
    workflowYjsRoomService,
    workflowRunEventLog,
    new BusWorkflowRunEventPublisher(workflowEventBus),
    workflowEventBus,
    workflowOptions.credentialResolver,
    workflowOptions.operationGuard,
  )

  return {
    mediaObjectService,
    taskRepository,
    tasksService,
    workflowRepositories,
    workflowRunEventLog,
    workflowEventBus,
    workflowYjsRoomService,
    workflowsService,
  }
}

const collectWorkflowEvents = (bus: InMemoryWorkflowEventBus, workflowId: string) => {
  const events: WorkflowEvent[] = []
  const unsubscribe = bus.subscribe(workflowId, (event) => events.push(event))
  return { events, unsubscribe }
}

const updateWorkflowSnapshot = async (
  services: Pick<ReturnType<typeof createServices>, 'workflowYjsRoomService' | 'workflowsService'>,
  workflowId: string,
  input: { edges: WorkflowCanvasEdge[]; nodes: WorkflowCanvasNode[] },
) => {
  const current = await services.workflowsService.getWorkflow(workflowId, DEFAULT_ACCOUNT_ID)
  await services.workflowYjsRoomService.replaceSnapshotForWorkflow(current, input, 'test_update')
  return services.workflowsService.getWorkflow(workflowId, DEFAULT_ACCOUNT_ID)
}

const runBackgroundCycle = async (
  services: Pick<
    ReturnType<typeof createServices>,
    'tasksService' | 'workflowsService'
  >,
) => {
  await services.tasksService.startQueuedTasks()
  await services.tasksService.pollAsyncTasks()
  return services.workflowsService.reconcileRunningRuns()
}

const imageNode = (
  id: string,
  count: number,
  parentId?: string,
): WorkflowCanvasNode => ({
  id,
  type: 'image_generation',
  position: { x: 0, y: 0 },
  ...(parentId ? { parentId, extent: 'parent' as const } : {}),
  data: {
    nodeType: 'image_generation',
    title: id,
    config: {
      task: {
        kind: 'image_generation',
        provider: 'dev',
        model: 'dev-image',
        prompt: `prompt ${id}`,
        params: {
          count,
          size: '1024x1024',
        },
      },
    },
  },
})

const imageNodeWithMediaSlots = (
  node: WorkflowCanvasNode,
  mediaSlots: Extract<
    WorkflowCanvasNode['data'],
    { nodeType: 'image_generation' }
  >['mediaSlots'],
): WorkflowCanvasNode => {
  if (node.data.nodeType !== 'image_generation') {
    throw new Error('Expected image generation node.')
  }
  return {
    ...node,
    data: {
      ...node.data,
      mediaSlots,
    },
  }
}

const videoNode = (id: string, parentId?: string): WorkflowCanvasNode => ({
  id,
  type: 'video_generation',
  position: { x: 300, y: 0 },
  ...(parentId ? { parentId, extent: 'parent' as const } : {}),
  data: {
    nodeType: 'video_generation',
    title: id,
    config: {
      task: {
        kind: 'video_generation',
        provider: 'dev',
        model: 'dev-video',
        prompt: `prompt ${id}`,
        params: {
          durationSeconds: 5,
          outputLastFrame: true,
          resolution: '1080p',
        },
      },
    },
  },
})

const videoNodeWithMediaSlots = (
  node: WorkflowCanvasNode,
  mediaSlots: Extract<
    WorkflowCanvasNode['data'],
    { nodeType: 'video_generation' }
  >['mediaSlots'],
): WorkflowCanvasNode => {
  if (node.data.nodeType !== 'video_generation') {
    throw new Error('Expected video generation node.')
  }
  return {
    ...node,
    data: {
      ...node.data,
      mediaSlots,
    },
  }
}

const flowGroupNode = (id: string): WorkflowCanvasNode => ({
  id,
  type: 'flow_group',
  position: { x: 0, y: 0 },
  width: 800,
  height: 400,
  data: {
    nodeType: 'flow_group',
    title: id,
    config: {},
  },
})

const mediaEdge = (
  id: string,
  source: string,
  target: string,
  targetSlot: MediaSlotName,
  targetSlotItemId: string,
): WorkflowCanvasEdge => ({
  id,
  type: 'media',
  source,
  target,
  data: {
    connection: {
      kind: 'media_link',
      targetSlot,
      targetSlotItemId,
    },
  },
})

const nodeOutputSlot = (
  slot: MediaSlotName,
  nodeId: string,
  resolve: 'current_media' | 'run_output',
  selector?: NodeOutputSelector,
) => ({
  id: `slot-${nodeId}-${slot}`,
  order: 0,
  required: true,
  slot,
  source:
    resolve === 'run_output'
      ? {
          type: 'node_output' as const,
          nodeId,
          resolve,
          selector: selector ?? {
            resourceKind: 'image' as const,
            role: 'generated_image' as const,
            index: 0,
          },
        }
      : {
          type: 'node_output' as const,
          nodeId,
          resolve,
        },
})

describe('WorkflowsService execution semantics', () => {
  test.each(['isolated', 'flow', 'between flows'] as const)('legacy compiled %s dependencies consume completed external outputs without rewiring or rerunning the source', async location => {
    const services = createServices()
    const { workflowsService, taskRepository } = services
    const target = videoNodeWithMediaSlots(videoNode('target', location !== 'isolated' ? 'group' : undefined), {
      firstFrame: [nodeOutputSlot('firstFrame', 'source', 'run_output')],
    })
    const workflow = await workflowsService.createWorkflow({
      name: 'compiled external reference',
      nodes: [imageNode('source', 1, location === 'between flows' ? 'source-group' : undefined),
        ...(location === 'between flows' ? [flowGroupNode('source-group')] : []),
        ...(location !== 'isolated' ? [flowGroupNode('group')] : []), target],
      edges: [mediaEdge('source-target', 'source', 'target', 'firstFrame', 'slot-source-firstFrame')],
    }, DEFAULT_ACCOUNT_ID)
    const sourceRun = await workflowsService.createRun(workflow.id, { selectedNodeId: 'source' }, DEFAULT_ACCOUNT_ID)
    await runBackgroundCycle(services)
    const run = await workflowsService.createRun(workflow.id, {
      selectedNodeId: location !== 'isolated' ? 'group' : 'target',
    }, DEFAULT_ACCOUNT_ID)
    expect(run.status).toBe('running')
    expect(Object.keys(run.nodeStates)).toEqual(['target'])
    const inputResources = (await taskRepository.listResources(run.nodeStates.target!.taskId!)).filter(resource => resource.direction === 'input')
    expect(inputResources).toHaveLength(1)
    expect(inputResources[0]?.source).toMatchObject({ type: 'workflow_current_media', nodeId: 'source', taskId: sourceRun.nodeStates.source!.taskId })
    expect((await workflowsService.getNodeTasks(workflow.id, 'source', DEFAULT_ACCOUNT_ID)).items).toHaveLength(1)
    await runBackgroundCycle(services)
    expect((await workflowsService.getRun(run.id)).status).toBe('succeeded')
    // Compatibility repair belongs to the execution snapshot, not a destructive canvas rewrite.
    const saved = await workflowsService.getWorkflow(workflow.id, DEFAULT_ACCOUNT_ID)
    const savedTarget = saved.nodes.find(node => node.id === 'target')!
    expect(savedTarget.data.nodeType === 'video_generation' && savedTarget.data.mediaSlots?.firstFrame?.[0]?.source)
      .toMatchObject({ resolve: 'run_output' })
  })

  test('legacy isolated references still require an actual upstream output', async () => {
    const { workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'missing compiled source',
      nodes: [imageNode('source', 1), videoNodeWithMediaSlots(videoNode('target'), {
        firstFrame: [nodeOutputSlot('firstFrame', 'source', 'run_output')],
      })],
      edges: [mediaEdge('source-target', 'source', 'target', 'firstFrame', 'slot-source-firstFrame')],
    }, DEFAULT_ACCOUNT_ID)
    await expect(workflowsService.createRun(workflow.id, { selectedNodeId: 'target' }, DEFAULT_ACCOUNT_ID))
      .rejects.toMatchObject({ code: 'WORKFLOW_UPSTREAM_OUTPUT_MISSING' })
    expect((await workflowsService.getNodeTasks(workflow.id, 'source', DEFAULT_ACCOUNT_ID)).items).toHaveLength(0)
  })

  test('preflights only the generation capabilities the run executes', async () => {
    const capabilityCalls: string[] = []
    const billingChecks: unknown[] = []
    const credentialResolver = {
      async billingMode(_accountId: string, capability: string) {
        capabilityCalls.push(capability)
        return capability === 'image' ? 'byok' as const : 'platform_credit' as const
      },
    } as unknown as AiCredentialResolver
    const operationGuard = {
      async assertBillingAllowed(input: unknown) { billingChecks.push(input) },
    } as unknown as OperationGuard
    const { workflowsService } = createServices(undefined, { credentialResolver, operationGuard })
    const workflow = await workflowsService.createWorkflow({
      name: 'mixed credential preflight',
      nodes: [imageNode('image', 1), videoNode('video')],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    await workflowsService.createRun(workflow.id, { selectedNodeId: 'image' }, DEFAULT_ACCOUNT_ID)

    // A video node elsewhere on the canvas does not make an image run need a video connection.
    expect(capabilityCalls).toEqual(['image'])
    expect(billingChecks).toEqual([{
      billableAccountId: DEFAULT_ACCOUNT_ID,
      billingModes: ['byok'],
    }])
  })

  test.each(['root', 'asset section'])('isolated execution in %s uses source MediaView without rerunning upstream nodes', async (location) => {
    const services = createServices()
    const { taskRepository, tasksService, workflowsService } = services
    const containers: WorkflowCanvasNode[] = location === 'asset section' ? [
      {
        id: 'assets', type: 'node_group', position: { x: 0, y: 0 },
        data: { nodeType: 'node_group', title: 'Assets', config: { section: { episodeId: 'ep', kind: 'episode_assets' } } },
      },
      {
        id: 'manual', type: 'node_group', parentId: 'assets', extent: 'parent', position: { x: 32, y: 64 },
        data: { nodeType: 'node_group', title: 'Run individually', config: {} },
      },
    ] : []
    const nodes = [
      imageNode('a', 2),
      videoNodeWithMediaSlots(videoNode('b'), {
        firstFrame: [nodeOutputSlot('firstFrame', 'a', 'current_media')],
      }),
    ]
    const workflow = await workflowsService.createWorkflow({
      name: 'ordinary media view',
      nodes: [
        ...containers,
        ...nodes.map((node) => location === 'asset section' ? { ...node, parentId: 'manual', extent: 'parent' as const } : node),
      ],
      edges: [
        mediaEdge('a-b', 'a', 'b', 'firstFrame', 'slot-a-firstFrame'),
      ],
    }, DEFAULT_ACCOUNT_ID)

    const sourceRun = await workflowsService.createRun(workflow.id, { selectedNodeId: 'a' }, DEFAULT_ACCOUNT_ID)
    const sourceTaskId = sourceRun.nodeStates.a?.taskId
    expect(sourceRun.status).toBe('running')
    expect(typeof sourceTaskId).toBe('string')
    if (!sourceTaskId) {
      throw new Error('Source task id was not created.')
    }
    const [completedSourceRun] = await runBackgroundCycle({
      tasksService,
      workflowsService,
    })
    expect(completedSourceRun?.status).toBe('succeeded')

    const sourceTask = await tasksService.getTask(sourceTaskId)
    const selectedOutput = sourceTask.output?.resources[1]
    expect(selectedOutput?.role).toBe('generated_image')
    if (!selectedOutput) {
      throw new Error('Selected output was not created.')
    }

    const updatedWorkflow = await updateWorkflowSnapshot(services, workflow.id, {
      nodes: workflow.nodes.map((node) =>
        node.id === 'a' && node.data.nodeType === 'image_generation'
          ? {
              ...node,
              data: {
                ...node.data,
                mediaView: {
                  taskId: sourceTask.id,
                  outputResourceId: selectedOutput.id,
                  outputIndex: 1,
                },
              },
            }
          : node,
      ),
      edges: workflow.edges,
    })

    const targetRun = await workflowsService.createRun(updatedWorkflow.id, { selectedNodeId: 'b' }, DEFAULT_ACCOUNT_ID)
    const targetTaskId = targetRun.nodeStates.b?.taskId
    expect(targetRun.status).toBe('running')
    expect(targetRun.runMode).toBe('isolated_node')
    expect(targetRun.scopeGroupNodeId).toBeUndefined()
    expect(Object.keys(targetRun.nodeStates)).toEqual(['b'])
    expect(typeof targetTaskId).toBe('string')
    if (!targetTaskId) {
      throw new Error('Target task id was not created.')
    }

    const sourceLinks = (await workflowsService.getNodeTasks(workflow.id, 'a', DEFAULT_ACCOUNT_ID)).items
    expect(sourceLinks).toHaveLength(1)
    expect(sourceLinks[0]?.task.id).toBe(sourceTask.id)

    const inputResources = (
      await taskRepository.listResources(targetTaskId)
    ).filter((resource) => resource.direction === 'input')
    expect(inputResources).toHaveLength(1)
    expect(inputResources[0]?.role).toBe('first_frame')
    expect(inputResources[0]?.url).toBe(selectedOutput?.url)
    expect(inputResources[0]?.mediaObjectId).toBe(selectedOutput?.mediaObjectId)
    expect(inputResources[0]?.source).toMatchObject({
      type: 'workflow_current_media',
      nodeId: 'a',
      taskId: sourceTask.id,
    })
  })

  test('ordinary canvas materializes latest source output when MediaView is following latest', async () => {
    const services = createServices()
    const { taskRepository, tasksService, workflowsService } = services
    const workflow = await workflowsService.createWorkflow({
      name: 'ordinary latest media view',
      nodes: [
        imageNode('source', 1),
        videoNodeWithMediaSlots(videoNode('target'), {
          firstFrame: [nodeOutputSlot('firstFrame', 'source', 'current_media')],
        }),
      ],
      edges: [
        mediaEdge('source-target', 'source', 'target', 'firstFrame', 'slot-source-firstFrame'),
      ],
    }, DEFAULT_ACCOUNT_ID)

    const sourceRun = await workflowsService.createRun(workflow.id, { selectedNodeId: 'source' }, DEFAULT_ACCOUNT_ID)
    const sourceTaskId = sourceRun.nodeStates.source?.taskId
    if (!sourceTaskId) {
      throw new Error('Source task id was not created.')
    }
    await runBackgroundCycle({ tasksService, workflowsService })
    const sourceTask = await tasksService.getTask(sourceTaskId)
    const sourceOutput = sourceTask.output?.resources[0]
    if (!sourceOutput) {
      throw new Error('Source output was not created.')
    }

    const targetRun = await workflowsService.createRun(workflow.id, { selectedNodeId: 'target' }, DEFAULT_ACCOUNT_ID)
    const targetTaskId = targetRun.nodeStates.target?.taskId
    expect(targetRun.status).toBe('running')
    expect(typeof targetTaskId).toBe('string')
    if (!targetTaskId) {
      throw new Error('Target task id was not created.')
    }
    expect(targetRun.snapshotNodes.find((node) => node.id === 'source')?.data).toMatchObject({
      mediaView: { taskId: sourceTaskId },
    })
    const inputResources = (await taskRepository.listResources(targetTaskId)).filter((resource) => resource.direction === 'input')
    expect(inputResources[0]?.url).toBe(sourceOutput.url)
    expect(inputResources[0]?.source).toMatchObject({
      type: 'workflow_current_media',
      nodeId: 'source',
      taskId: sourceTaskId,
    })
  })

  test('ordinary canvas keeps pinned history when a newer task exists', async () => {
    const providerOutputByPrompt = new Map<string, string>()
    const taskProvider: TaskProvider = {
      poll: async () => ({
        code: 'NOT_ASYNC',
        message: 'not async',
        status: 'failed',
      }),
      start: async (task) => {
        const mediaObjectId = providerOutputByPrompt.get(task.config.prompt)
        if (!mediaObjectId) {
          throw new Error(`Missing provider output for ${task.config.prompt}.`)
        }
        return {
          output: {
            resources: [
              {
                id: `${task.id}:image:0`,
                index: 0,
                kind: 'image',
                role: 'generated_image',
                url: `mina://media/${mediaObjectId}`,
              },
            ],
            variables: {},
          },
          status: 'succeeded',
        }
      },
    }
    const services = createServices(taskProvider)
    const { mediaObjectService, taskRepository, tasksService, workflowsService } = services
    const oldMedia = await mediaObjectService.createFromBuffer({
      accountId: DEFAULT_ACCOUNT_ID,
      body: new TextEncoder().encode('old'),
      kind: 'image',
      mimeType: 'image/png',
      origin: 'task_output',
      purpose: 'task_output',
      retention: 'task_scoped',
    })
    const newMedia = await mediaObjectService.createFromBuffer({
      accountId: DEFAULT_ACCOUNT_ID,
      body: new TextEncoder().encode('new'),
      kind: 'image',
      mimeType: 'image/png',
      origin: 'task_output',
      purpose: 'task_output',
      retention: 'task_scoped',
    })

    const baseSource = imageNode('source', 1)
    providerOutputByPrompt.set('prompt source', oldMedia.id)
    const workflow = await workflowsService.createWorkflow({
      name: 'pinned history wins',
      nodes: [
        baseSource,
        videoNodeWithMediaSlots(videoNode('target'), {
          firstFrame: [nodeOutputSlot('firstFrame', 'source', 'current_media')],
        }),
      ],
      edges: [
        mediaEdge('source-target', 'source', 'target', 'firstFrame', 'slot-source-firstFrame'),
      ],
    }, DEFAULT_ACCOUNT_ID)
    const oldRun = await workflowsService.createRun(workflow.id, { selectedNodeId: 'source' }, DEFAULT_ACCOUNT_ID)
    await runBackgroundCycle({ tasksService, workflowsService })
    const oldTaskId = oldRun.nodeStates.source?.taskId
    if (!oldTaskId) {
      throw new Error('Old source task id was not created.')
    }

    const pinnedWorkflow = await updateWorkflowSnapshot(services, workflow.id, {
      edges: workflow.edges,
      nodes: workflow.nodes.map((node) =>
        node.id === 'source' && node.data.nodeType === 'image_generation'
          ? { ...node, data: { ...node.data, mediaView: { taskId: oldTaskId } } }
          : node,
      ),
    })

    providerOutputByPrompt.set('prompt source', newMedia.id)
    const newRun = await workflowsService.createRun(pinnedWorkflow.id, { selectedNodeId: 'source' }, DEFAULT_ACCOUNT_ID)
    await runBackgroundCycle({ tasksService, workflowsService })
    const newTaskId = newRun.nodeStates.source?.taskId
    if (!newTaskId) {
      throw new Error('New source task id was not created.')
    }
    expect(newTaskId).not.toBe(oldTaskId)

    const targetRun = await workflowsService.createRun(pinnedWorkflow.id, { selectedNodeId: 'target' }, DEFAULT_ACCOUNT_ID)
    const targetTaskId = targetRun.nodeStates.target?.taskId
    if (!targetTaskId) {
      throw new Error('Target task id was not created.')
    }

    expect(targetRun.snapshotNodes.find((node) => node.id === 'source')?.data).toMatchObject({
      mediaView: { taskId: oldTaskId },
    })
    const inputResources = (await taskRepository.listResources(targetTaskId)).filter((resource) => resource.direction === 'input')
    expect(inputResources[0]?.mediaObjectId).toBe(oldMedia.id)
    expect(inputResources[0]?.mediaObjectId).not.toBe(newMedia.id)
    expect(inputResources[0]?.source).toMatchObject({
      type: 'workflow_current_media',
      nodeId: 'source',
      taskId: oldTaskId,
    })
  })

  test('ordinary canvas rejects required current media when the latest task has no output yet', async () => {
    const pendingProvider: TaskProvider = {
      poll: async () => ({
        nextPollAfterSeconds: 60,
        status: 'pending',
      }),
      start: async (task) => ({
        externalTaskId: `external_${task.id}`,
        status: 'submitted',
      }),
    }
    const services = createServices(pendingProvider)
    const { tasksService, workflowsService } = services
    const workflow = await workflowsService.createWorkflow({
      name: 'latest not ready',
      nodes: [
        videoNode('source'),
        videoNodeWithMediaSlots(videoNode('target'), {
          firstFrame: [nodeOutputSlot('firstFrame', 'source', 'current_media')],
        }),
      ],
      edges: [
        mediaEdge('source-target', 'source', 'target', 'firstFrame', 'slot-source-firstFrame'),
      ],
    }, DEFAULT_ACCOUNT_ID)

    const sourceRun = await workflowsService.createRun(workflow.id, { selectedNodeId: 'source' }, DEFAULT_ACCOUNT_ID)
    const sourceTaskId = sourceRun.nodeStates.source?.taskId
    if (!sourceTaskId) {
      throw new Error('Source task id was not created.')
    }
    const [startedTask] = await tasksService.startQueuedTasks()
    expect(startedTask?.id).toBe(sourceTaskId)
    expect(startedTask?.status).toBe('running')
    expect(startedTask?.output).toBeUndefined()

    await expect(
      workflowsService.createRun(workflow.id, { selectedNodeId: 'target' }, DEFAULT_ACCOUNT_ID),
    ).rejects.toMatchObject({
      code: 'WORKFLOW_UPSTREAM_OUTPUT_MISSING',
      status: 422,
    })
  })

  test('ordinary canvas runs a node with media object slot input and no edges', async () => {
    const { mediaObjectService, taskRepository, workflowsService } =
      createServices()
    const mediaObject = await mediaObjectService.createFromBuffer({
      accountId: DEFAULT_ACCOUNT_ID,
      body: new TextEncoder().encode('input-image'),
      kind: 'image',
      mimeType: 'image/png',
      origin: 'user_upload',
      purpose: 'workflow_slot',
      retention: 'project_scoped',
    })
    const node = imageNode('image', 1)
    const workflow = await workflowsService.createWorkflow({
      name: 'media object slot',
      nodes: [
        imageNodeWithMediaSlots(node, {
          inputImages: [
            {
              id: 'slot-local',
              order: 0,
              required: true,
              slot: 'inputImages',
              source: {
                type: 'media_object',
                mediaObjectId: mediaObject.id,
              },
            },
          ],
        }),
      ],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'image' }, DEFAULT_ACCOUNT_ID)
    const taskId = run.nodeStates.image?.taskId
    expect(typeof taskId).toBe('string')
    if (!taskId) {
      throw new Error('Task id was not created.')
    }
    const inputResources = (await taskRepository.listResources(taskId)).filter(
      (resource) => resource.direction === 'input',
    )
    expect(inputResources).toHaveLength(1)
    expect(inputResources[0]).toMatchObject({
      mediaObjectId: mediaObject.id,
      role: 'reference_image',
      slot: 'inputImages',
      slotItemId: 'slot-local',
      slotOrder: 0,
      source: {
        type: 'media_object',
        mediaObjectId: mediaObject.id,
      },
    })
  })

  test('mediaSlots preserve mixed item order inside one slot', async () => {
    const { mediaObjectService, taskRepository, workflowsService } =
      createServices()
    const first = await mediaObjectService.createFromBuffer({
      accountId: DEFAULT_ACCOUNT_ID,
      body: new TextEncoder().encode('first'),
      kind: 'image',
      mimeType: 'image/png',
      origin: 'user_upload',
      purpose: 'workflow_slot',
      retention: 'project_scoped',
    })
    const second = await mediaObjectService.createFromBuffer({
      accountId: DEFAULT_ACCOUNT_ID,
      body: new TextEncoder().encode('second'),
      kind: 'image',
      mimeType: 'image/png',
      origin: 'user_upload',
      purpose: 'workflow_slot',
      retention: 'project_scoped',
    })
    const node = imageNode('image', 1)
    const workflow = await workflowsService.createWorkflow({
      name: 'media object order',
      nodes: [
        imageNodeWithMediaSlots(node, {
          inputImages: [
            {
              id: 'slot-second',
              order: 20,
              required: true,
              slot: 'inputImages',
              source: { type: 'media_object', mediaObjectId: second.id },
            },
            {
              id: 'slot-first',
              order: 10,
              required: true,
              slot: 'inputImages',
              source: { type: 'media_object', mediaObjectId: first.id },
            },
          ],
        }),
      ],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'image' }, DEFAULT_ACCOUNT_ID)
    const taskId = run.nodeStates.image?.taskId
    expect(typeof taskId).toBe('string')
    if (!taskId) {
      throw new Error('Task id was not created.')
    }

    const inputResources = (await taskRepository.listResources(taskId)).filter(
      (resource) => resource.direction === 'input',
    )
    expect(inputResources.map((resource) => resource.mediaObjectId)).toEqual([
      first.id,
      second.id,
    ])
    expect(inputResources.map((resource) => resource.slotOrder)).toEqual([
      10, 20,
    ])
  })

  test('mediaSlots preserve media object plus upstream A and B mixed order', async () => {
    const providerOutputByPrompt = new Map<string, string>()
    const taskProvider: TaskProvider = {
      poll: async () => ({
        code: 'NOT_ASYNC',
        message: 'not async',
        status: 'failed',
      }),
      start: async (task) => {
        const mediaObjectId = providerOutputByPrompt.get(task.config.prompt)
        if (!mediaObjectId) {
          throw new Error(`Missing provider output for ${task.config.prompt}.`)
        }
        return {
          output: {
            resources: [
              {
                id: `${task.id}:image:0`,
                kind: 'image',
                role: 'generated_image',
                index: 0,
                url: `mina://media/${mediaObjectId}`,
              },
            ],
            variables: {},
          },
          status: 'succeeded',
        }
      },
    }
    const services = createServices(taskProvider)
    const { mediaObjectService, taskRepository, tasksService, workflowsService } = services
    const local = await mediaObjectService.createFromBuffer({
      accountId: DEFAULT_ACCOUNT_ID,
      body: new TextEncoder().encode('local'),
      kind: 'image',
      mimeType: 'image/png',
      origin: 'user_upload',
      purpose: 'workflow_slot',
      retention: 'project_scoped',
    })
    const fromA = await mediaObjectService.createFromBuffer({
      accountId: DEFAULT_ACCOUNT_ID,
      body: new TextEncoder().encode('a'),
      kind: 'image',
      mimeType: 'image/png',
      origin: 'task_output',
      purpose: 'task_output',
      retention: 'task_scoped',
    })
    const fromB = await mediaObjectService.createFromBuffer({
      accountId: DEFAULT_ACCOUNT_ID,
      body: new TextEncoder().encode('b'),
      kind: 'image',
      mimeType: 'image/png',
      origin: 'task_output',
      purpose: 'task_output',
      retention: 'task_scoped',
    })
    providerOutputByPrompt.set('prompt a', fromA.id)
    providerOutputByPrompt.set('prompt b', fromB.id)

    const baseA = imageNode('a', 1)
    const baseB = imageNode('b', 1)
    const sourceWorkflow = await workflowsService.createWorkflow({
      name: 'mixed order sources',
      nodes: [baseA, baseB],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)
    const runA = await workflowsService.createRun(sourceWorkflow.id, { selectedNodeId: 'a' }, DEFAULT_ACCOUNT_ID)
    await tasksService.startQueuedTasks()
    await workflowsService.reconcileRunningRuns()
    const taskAId = runA.nodeStates.a?.taskId
    if (!taskAId) {
      throw new Error('Task A id was not created.')
    }
    const workflowWithA = await updateWorkflowSnapshot(services, sourceWorkflow.id, {
      nodes: sourceWorkflow.nodes.map((node) =>
        node.id === 'a' && node.data.nodeType === 'image_generation'
          ? {
              ...node,
              data: {
                ...node.data,
                mediaView: {
                  taskId: taskAId,
                  outputIndex: 0,
                },
              },
            }
          : node,
      ),
      edges: sourceWorkflow.edges,
    })
    const runB = await workflowsService.createRun(sourceWorkflow.id, { selectedNodeId: 'b' }, DEFAULT_ACCOUNT_ID)
    await tasksService.startQueuedTasks()
    await workflowsService.reconcileRunningRuns()
    const taskBId = runB.nodeStates.b?.taskId
    if (!taskBId) {
      throw new Error('Task B id was not created.')
    }

    const target = imageNodeWithMediaSlots(imageNode('target', 1), {
      inputImages: [
        {
          id: 'slot-b',
          order: 30,
          required: true,
          slot: 'inputImages',
          source: { type: 'node_output', nodeId: 'b', resolve: 'current_media' },
        },
        {
          id: 'slot-local',
          order: 10,
          required: true,
          slot: 'inputImages',
          source: { type: 'media_object', mediaObjectId: local.id },
        },
        {
          id: 'slot-a',
          order: 20,
          required: true,
          slot: 'inputImages',
          source: { type: 'node_output', nodeId: 'a', resolve: 'current_media' },
        },
      ],
    })
    const workflowWithB = await updateWorkflowSnapshot(services, sourceWorkflow.id, {
      nodes: workflowWithA.nodes.map((node) =>
        node.id === 'b' && node.data.nodeType === 'image_generation'
          ? {
              ...node,
              data: {
                ...node.data,
                mediaView: {
                  taskId: taskBId,
                  outputIndex: 0,
                },
              },
            }
          : node,
      ),
      edges: workflowWithA.edges,
    })
    const workflow = await updateWorkflowSnapshot(services, sourceWorkflow.id, {
      nodes: [
        workflowWithB.nodes[0] ?? baseA,
        workflowWithB.nodes[1] ?? baseB,
        target,
      ],
      edges: [
        {
          id: 'edge-a-target',
          type: 'media',
          source: 'a',
          target: 'target',
          data: {
            connection: {
              kind: 'media_link',
              targetSlot: 'inputImages',
              targetSlotItemId: 'slot-a',
            },
          },
        },
        {
          id: 'edge-b-target',
          type: 'media',
          source: 'b',
          target: 'target',
          data: {
            connection: {
              kind: 'media_link',
              targetSlot: 'inputImages',
              targetSlotItemId: 'slot-b',
            },
          },
        },
      ],
    })

    const targetRun = await workflowsService.createRun(workflow.id, { selectedNodeId: 'target' }, DEFAULT_ACCOUNT_ID)
    const targetTaskId = targetRun.nodeStates.target?.taskId
    if (!targetTaskId) {
      throw new Error('Target task id was not created.')
    }
    const inputResources = (await taskRepository.listResources(targetTaskId)).filter(
      (resource) => resource.direction === 'input',
    )

    expect(inputResources.map((resource) => resource.mediaObjectId)).toEqual([
      local.id,
      fromA.id,
      fromB.id,
    ])
    expect(inputResources.map((resource) => resource.slotItemId)).toEqual([
      'slot-local',
      'slot-a',
      'slot-b',
    ])
  })

  test('optional missing node output slot is skipped', async () => {
    const { taskRepository, workflowsService } = createServices()
    const target = imageNodeWithMediaSlots(imageNode('target', 1), {
      inputImages: [
        {
          id: 'slot-optional',
          order: 0,
          required: false,
          slot: 'inputImages',
          source: { type: 'node_output', nodeId: 'source', resolve: 'current_media' },
        },
      ],
    })
    const workflow = await workflowsService.createWorkflow({
      name: 'optional missing',
      nodes: [imageNode('source', 1), target],
      edges: [
        {
          id: 'edge-source-target',
          type: 'media',
          source: 'source',
          target: 'target',
          data: {
            connection: {
              kind: 'media_link',
              targetSlot: 'inputImages',
              targetSlotItemId: 'slot-optional',
            },
          },
        },
      ],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'target' }, DEFAULT_ACCOUNT_ID)
    const taskId = run.nodeStates.target?.taskId
    if (!taskId) {
      throw new Error('Task id was not created.')
    }

    const inputResources = (await taskRepository.listResources(taskId)).filter(
      (resource) => resource.direction === 'input',
    )
    expect(inputResources).toHaveLength(0)
  })

  test('validates media_link edges against mediaSlots', () => {
    const target = imageNodeWithMediaSlots(imageNode('target', 1), {
      inputImages: [
        {
          id: 'slot-a',
          order: 0,
          required: true,
          slot: 'inputImages',
          source: { type: 'node_output', nodeId: 'a', resolve: 'current_media' },
        },
      ],
    })

    expect(() =>
      validateCanvas(
        [
          imageNode('a', 1),
          imageNode('b', 1),
          target,
        ],
        [
          {
            id: 'edge-a-target',
            type: 'media',
            source: 'a',
            target: 'target',
            data: {
              connection: {
                kind: 'media_link',
                targetSlot: 'inputImages',
                targetSlotItemId: 'slot-a',
              },
            },
          },
          {
            id: 'edge-b-target',
            type: 'media',
            source: 'b',
            target: 'target',
            data: {
              connection: {
                kind: 'media_link',
                targetSlot: 'inputImages',
                targetSlotItemId: 'missing-slot',
              },
            },
          },
        ],
      ),
    ).toThrow('Media edge must point to a matching media slot item.')
  })

  test('accepts media edges from local upload nodes only when the managed media id matches', () => {
    const upload: WorkflowCanvasNode = {
      id: 'upload',
      type: 'local_upload',
      position: { x: 0, y: 0 },
      data: {
        nodeType: 'local_upload',
        title: 'Local upload',
        config: { kind: 'image', mediaObjectId: 'media_local' },
      },
    }
    const target = imageNodeWithMediaSlots(imageNode('target', 1), {
      inputImages: [{
        id: 'slot-local',
        order: 0,
        required: true,
        slot: 'inputImages',
        source: { type: 'media_object', mediaObjectId: 'media_local' },
      }],
    })
    const edge = mediaEdge('edge-local', 'upload', 'target', 'inputImages', 'slot-local')

    expect(() => validateCanvas([upload, target], [edge])).not.toThrow()
    expect(() => validateCanvas([
      {
        ...upload,
        data: { ...upload.data, config: { kind: 'image', mediaObjectId: 'media_other' } },
      } as WorkflowCanvasNode,
      target,
    ], [edge])).toThrow('Media edge must point to a matching media slot item.')
  })

  test('ordinary canvas rejects a required upstream slot without MediaView output', async () => {
    const { workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'missing upstream',
      nodes: [
        imageNode('a', 1),
        videoNodeWithMediaSlots(videoNode('b'), {
          firstFrame: [nodeOutputSlot('firstFrame', 'a', 'current_media')],
        }),
      ],
      edges: [
        mediaEdge('a-b', 'a', 'b', 'firstFrame', 'slot-a-firstFrame'),
      ],
    }, DEFAULT_ACCOUNT_ID)

    await expect(
      workflowsService.createRun(workflow.id, { selectedNodeId: 'b' }, DEFAULT_ACCOUNT_ID),
    ).rejects.toMatchObject({
      code: 'WORKFLOW_UPSTREAM_OUTPUT_MISSING',
      status: 422,
    })
  })

  test('fails execution when node type and task kind do not match', async () => {
    const { workflowsService } = createServices()
    const baseNode = imageNode('image', 1)
    const invalidNode: WorkflowCanvasNode = {
      ...baseNode,
      data: {
        nodeType: 'image_generation',
        title: 'image',
        config: {
          task: {
            kind: 'video_generation',
            provider: 'dev',
            model: 'dev-video',
            prompt: 'wrong kind',
            params: {},
          },
        },
      },
    }
    const workflow = await workflowsService.createWorkflow({
      name: 'kind mismatch',
      nodes: [invalidNode],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'image' }, DEFAULT_ACCOUNT_ID)

    expect(run.status).toBe('failed')
    expect(run.error?.debugMessage ?? run.error?.message).toContain('task kind does not match node type')
  })

  test('running a node stops at that node while running its group schedules downstream nodes', async () => {
    const { tasksService, workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'node versus group scope',
      nodes: [
        flowGroupNode('group'),
        imageNode('a', 1, 'group'),
        videoNodeWithMediaSlots(videoNode('b', 'group'), {
          firstFrame: [nodeOutputSlot('firstFrame', 'a', 'run_output', {
            resourceKind: 'image', role: 'generated_image', index: 0,
          })],
        }),
      ],
      edges: [mediaEdge('a-b', 'a', 'b', 'firstFrame', 'slot-a-firstFrame')],
    }, DEFAULT_ACCOUNT_ID)
    const request = { selectedNodeId: 'a', idempotencyKey: 'studio:retry' }
    const nodeRun = await workflowsService.createRun(workflow.id, request, DEFAULT_ACCOUNT_ID)
    expect((await workflowsService.createRun(workflow.id, request, DEFAULT_ACCOUNT_ID)).id).toBe(nodeRun.id)
    await expect(workflowsService.createRun(workflow.id, { ...request, selectedNodeId: 'group' }, DEFAULT_ACCOUNT_ID))
      .rejects.toMatchObject({ code: 'WORKFLOW_RUN_IDEMPOTENCY_CONFLICT' })
    expect(Object.keys(nodeRun.nodeStates)).toEqual(['a'])
    await runBackgroundCycle({ tasksService, workflowsService })
    expect((await workflowsService.getNodeTasks(workflow.id, 'b', DEFAULT_ACCOUNT_ID)).items).toHaveLength(0)

    const groupRun = await workflowsService.createRun(workflow.id, { selectedNodeId: 'group' }, DEFAULT_ACCOUNT_ID)
    expect(groupRun.nodeStates.b?.status).toBe('pending')
    expect(groupRun.nodeStates.b?.taskId).toBeUndefined()
    const continued = await runBackgroundCycle({ tasksService, workflowsService })
    const run = continued.find((item) => item.id === groupRun.id)!
    expect(run.nodeStates.a?.status).toBe('succeeded')
    expect(run.nodeStates.b?.status).toBe('running')
    expect(run.nodeStates.b?.taskId).toBeDefined()
  })

  test('flow group executes all roots and resolves selected run outputs by role and index', async () => {
    const { taskRepository, tasksService, workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'flow group',
      nodes: [
        flowGroupNode('group'),
        { ...imageNode('a', 2, 'group'), position: { x: 40, y: 80 } },
        { ...imageNode('c', 1, 'group'), position: { x: 40, y: 220 } },
        {
          ...videoNodeWithMediaSlots(videoNode('b', 'group'), {
            firstFrame: [
              nodeOutputSlot('firstFrame', 'a', 'run_output', {
                resourceKind: 'image',
                role: 'generated_image',
                index: 1,
              }),
            ],
            referenceImages: [
              nodeOutputSlot('referenceImages', 'c', 'run_output', {
                resourceKind: 'image',
                role: 'generated_image',
                index: 0,
              }),
            ],
          }),
          position: { x: 420, y: 120 },
        },
      ],
      edges: [
        mediaEdge('a-b', 'a', 'b', 'firstFrame', 'slot-a-firstFrame'),
        mediaEdge('c-b', 'c', 'b', 'referenceImages', 'slot-c-referenceImages'),
      ],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'b' }, DEFAULT_ACCOUNT_ID)
    expect(run.status).toBe('running')
    expect(run.nodeStates.a?.status).toBe('running')
    expect(run.nodeStates.c?.status).toBe('running')
    expect(run.nodeStates.b?.status).toBe('pending')

    const [rootCompletedRun] = await runBackgroundCycle({
      tasksService,
      workflowsService,
    })
    expect(rootCompletedRun?.status).toBe('running')
    expect(rootCompletedRun?.nodeStates.a?.status).toBe('succeeded')
    expect(rootCompletedRun?.nodeStates.c?.status).toBe('succeeded')
    expect(rootCompletedRun?.nodeStates.b?.status).toBe('running')

    const videoTaskId = rootCompletedRun?.nodeStates.b?.taskId
    expect(typeof videoTaskId).toBe('string')
    if (!videoTaskId) {
      throw new Error('Video task id was not created.')
    }
    const inputResources = (
      await taskRepository.listResources(videoTaskId)
    ).filter((resource) => resource.direction === 'input')
    expect(inputResources.map((resource) => resource.role)).toEqual([
      'first_frame',
      'reference_image',
    ])
    expect(inputResources[0]?.source).toMatchObject({
      type: 'workflow_run_output',
      nodeId: 'a',
    })
    expect(inputResources[1]?.source).toMatchObject({
      type: 'workflow_run_output',
      nodeId: 'c',
    })

    const [completedRun] = await runBackgroundCycle({
      tasksService,
      workflowsService,
    })
    expect(completedRun?.status).toBe('succeeded')
    expect(
      completedRun?.nodeStates.b?.output?.resources.map(
        (resource) => resource.role,
      ),
    ).toEqual(['generated_video', 'last_frame', 'first_frame', 'video_cover'])
  })

  test('flow group resolves video frame run outputs with role-local selector indexes', async () => {
    const { taskRepository, tasksService, workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'flow group video frame selector',
      nodes: [
        flowGroupNode('group'),
        { ...videoNode('a', 'group'), position: { x: 40, y: 80 } },
        {
          ...videoNodeWithMediaSlots(videoNode('b', 'group'), {
            firstFrame: [
              nodeOutputSlot('firstFrame', 'a', 'run_output', {
                resourceKind: 'image',
                role: 'first_frame',
                index: 0,
              }),
            ],
          }),
          position: { x: 420, y: 120 },
        },
      ],
      edges: [
        mediaEdge('a-b', 'a', 'b', 'firstFrame', 'slot-a-firstFrame'),
      ],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'b' }, DEFAULT_ACCOUNT_ID)
    expect(run.nodeStates.a?.status).toBe('running')
    expect(run.nodeStates.b?.status).toBe('pending')

    const [sourceCompletedRun] = await runBackgroundCycle({
      tasksService,
      workflowsService,
    })
    expect(sourceCompletedRun?.nodeStates.a?.status).toBe('succeeded')
    expect(sourceCompletedRun?.nodeStates.b?.status).toBe('running')

    const targetTaskId = sourceCompletedRun?.nodeStates.b?.taskId
    expect(typeof targetTaskId).toBe('string')
    if (!targetTaskId) {
      throw new Error('Target task id was not created.')
    }
    const inputResources = (
      await taskRepository.listResources(targetTaskId)
    ).filter((resource) => resource.direction === 'input')

    expect(inputResources).toHaveLength(1)
    expect(inputResources[0]?.role).toBe('first_frame')
    expect(inputResources[0]?.source).toMatchObject({
      type: 'workflow_run_output',
      nodeId: 'a',
    })
  })

  test('repeated reconciliation does not create duplicate workflow node tasks', async () => {
    const { taskRepository, workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'idempotent reconcile',
      nodes: [imageNode('image', 1)],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'image' }, DEFAULT_ACCOUNT_ID)
    const taskId = run.nodeStates.image?.taskId
    if (!taskId) {
      throw new Error('Task id was not created.')
    }

    const first = await workflowsService.reconcileRun(run.id)
    const second = await workflowsService.reconcileRun(run.id)
    const links = (await workflowsService.getNodeTasks(workflow.id, 'image', DEFAULT_ACCOUNT_ID)).items

    expect(first.nodeStates.image?.taskId).toBe(taskId)
    expect(second.nodeStates.image?.taskId).toBe(taskId)
    expect(links).toHaveLength(1)
    expect(links[0]?.task.id).toBe(taskId)
    expect(taskRepository.listAllForTest()).toHaveLength(1)
  })

  test('node task history is returned as bounded cursor pages', async () => {
    const { workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'paged node task history',
      nodes: [imageNode('image', 1)],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    const createdTaskIds: string[] = []
    for (let index = 0; index < 3; index += 1) {
      const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'image' }, DEFAULT_ACCOUNT_ID)
      const taskId = run.nodeStates.image?.taskId
      if (!taskId) {
        throw new Error('Task id was not created.')
      }
      createdTaskIds.push(taskId)
    }
    const oldestTaskId = createdTaskIds[0]
    if (!oldestTaskId) {
      throw new Error('Expected at least one created task id.')
    }

    const firstPage = await workflowsService.getNodeTasks(workflow.id, 'image', DEFAULT_ACCOUNT_ID, { limit: 2 })
    const secondPage = await workflowsService.getNodeTasks(workflow.id, 'image', DEFAULT_ACCOUNT_ID, {
      cursor: firstPage.nextCursor,
      limit: 2,
    })

    expect(firstPage.items.map((item) => item.task.id)).toEqual(createdTaskIds.slice(-2).reverse())
    expect(firstPage.nextCursor).toBeTruthy()
    expect(secondPage.items.map((item) => item.task.id)).toEqual([oldestTaskId])
    expect(secondPage.nextCursor).toBeUndefined()
  })

  test('media gallery manifest preserves canvas node order and groups current uploads with node outputs', async () => {
    const { workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'ordered media gallery',
      nodes: [
        videoNode('video'),
        {
          id: 'upload',
          type: 'local_upload',
          position: { x: 160, y: 0 },
          data: {
            nodeType: 'local_upload',
            title: 'Upload',
            config: { kind: 'image', mediaObjectId: 'media-local-1', name: 'reference.png' },
          },
        },
        imageNode('image', 1),
      ],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    await workflowsService.createRun(workflow.id, { selectedNodeId: 'image' }, DEFAULT_ACCOUNT_ID)
    await workflowsService.createRun(workflow.id, { selectedNodeId: 'image' }, DEFAULT_ACCOUNT_ID)

    const manifest = await workflowsService.getMediaGalleryManifest(workflow.id, DEFAULT_ACCOUNT_ID)
    expect(manifest.nodes.map((node) => node.nodeId)).toEqual(['video', 'upload', 'image'])
    expect(manifest.nodes[1]).toMatchObject({
      nodeType: 'local_upload',
      historyCount: 0,
      current: [{ isCurrent: true, resource: { kind: 'image', mediaObjectId: 'media-local-1' } }],
    })
    expect(manifest.nodes[2]?.historyCount).toBe(1)
  })

  test('rejects malformed node task history cursors instead of repeating the first page', async () => {
    const { workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'invalid node task cursor',
      nodes: [imageNode('image', 1)],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    await expect(workflowsService.getNodeTasks(workflow.id, 'image', DEFAULT_ACCOUNT_ID, {
      cursor: 'not-a-cursor',
      limit: 2,
    })).rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400 })
  })

  test('rejects malformed workflow run cursors instead of repeating the first page', async () => {
    const { workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'invalid run cursor',
      nodes: [imageNode('image', 1)],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    await expect(workflowsService.listRuns(workflow.id, DEFAULT_ACCOUNT_ID, {
      cursor: 'not-a-cursor',
      limit: 2,
    })).rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400 })
  })

  test('updating one node state does not overwrite another node state', async () => {
    const { tasksService, workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'independent node states',
      nodes: [
        flowGroupNode('group'),
        { ...imageNode('a', 1, 'group'), position: { x: 40, y: 80 } },
        { ...imageNode('b', 1, 'group'), position: { x: 40, y: 220 } },
      ],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'group' }, DEFAULT_ACCOUNT_ID)
    expect(run.nodeStates.a?.status).toBe('running')
    expect(run.nodeStates.b?.status).toBe('running')

    const taskAId = run.nodeStates.a?.taskId
    if (!taskAId) {
      throw new Error('Task A id was not created.')
    }
    await tasksService.runTask(taskAId)
    const reconciled = await workflowsService.reconcileRun(run.id)

    expect(reconciled.nodeStates.a?.status).toBe('succeeded')
    expect(reconciled.nodeStates.b?.status).toBe('running')
    expect(reconciled.nodeStates.b?.taskId).toBe(run.nodeStates.b?.taskId)
  })

  test('video duration pricing uses model and pricing key rules', async () => {
    const { tasksService, workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'pricing',
      nodes: [videoNode('video')],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'video' }, DEFAULT_ACCOUNT_ID)

    const taskId = run.nodeStates.video?.taskId
    expect(typeof taskId).toBe('string')
    if (!taskId) {
      throw new Error('Video task id was not created.')
    }
    const task = await tasksService.getTask(taskId)
    expect(task.cost.estimatedCost).toBe(500)
    const links = (await workflowsService.getNodeTasks(workflow.id, 'video', DEFAULT_ACCOUNT_ID)).items
    expect(links).toHaveLength(1)
    expect(links[0]?.task.id).toBe(taskId)
  })

  test('reconcileRun preserves not-found error semantics', async () => {
    const { workflowsService } = createServices()

    await expect(
      workflowsService.reconcileRun('missing-run'),
    ).rejects.toMatchObject({
      code: 'WORKFLOW_RUN_NOT_FOUND',
      status: 404,
    })
  })

  test('records workflow run and node lifecycle events', async () => {
    const { tasksService, workflowRunEventLog, workflowsService } =
      createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'workflow events',
      nodes: [imageNode('image', 1)],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'image' }, DEFAULT_ACCOUNT_ID)

    await runBackgroundCycle({ tasksService, workflowsService })
    const events = await workflowRunEventLog.listEvents(run.id)
    expect(events.map((event) => event.eventType)).toEqual([
      'workflow.run.created',
      'workflow.node.task_created',
      'workflow.node.started',
      'workflow.node.succeeded',
      'workflow.run.succeeded',
    ])
    expect(events[1]?.nodeId).toBe('image')
    expect(events[1]?.payload).toMatchObject({
      inputResourceCount: 0,
      nodeId: 'image',
      status: 'running',
    })
  })

  test('publishes task status updates for scheduler-owned running transitions', async () => {
    const { tasksService, workflowEventBus, workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'running status push',
      nodes: [videoNode('video')],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)
    const collector = collectWorkflowEvents(workflowEventBus, workflow.id)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'video' }, DEFAULT_ACCOUNT_ID)
    const taskId = run.nodeStates.video?.taskId
    if (!taskId) {
      throw new Error('Video task id was not created.')
    }
    collector.events.length = 0

    const [startedTask] = await tasksService.startQueuedTasks()
    expect(startedTask?.id).toBe(taskId)
    expect(startedTask?.status).toBe('running')
    if (!startedTask) {
      throw new Error('Expected scheduler to start the queued task.')
    }
    await workflowsService.publishTaskStatusUpdates([startedTask])

    const runningEvent = collector.events.find(
      (event) =>
        event.type === 'workflow.node.task.updated' &&
        event.payload.nodeId === 'video' &&
        event.payload.taskId === taskId &&
        event.payload.status === 'running',
    )
    expect(runningEvent?.workflowId).toBe(workflow.id)
    expect(runningEvent?.accountId).toBe(DEFAULT_ACCOUNT_ID)
    expect(runningEvent?.payload).toMatchObject({
      nodeId: 'video',
      taskCreatedAt: startedTask.createdAt,
      taskId,
      taskUpdatedAt: startedTask.updatedAt,
    })

    collector.unsubscribe()
  })

  test('broadcasts cancelled workflow runs', async () => {
    const { workflowEventBus, workflowRunEventLog, workflowsService } = createServices()
    const workflow = await workflowsService.createWorkflow({
      name: 'cancel broadcast',
      nodes: [videoNode('video')],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)
    const collector = collectWorkflowEvents(workflowEventBus, workflow.id)
    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'video' }, DEFAULT_ACCOUNT_ID)
    collector.events.length = 0

    await workflowsService.cancelRun(run.id)

    const cancelled = await workflowsService.getRun(run.id)
    expect(cancelled.status).toBe('cancelled')
    const liveEvent = collector.events.find(
      (event) =>
        event.type === 'workflow.run.updated' &&
        event.payload.runId === run.id &&
        event.payload.status === 'cancelled',
    )
    expect(liveEvent?.workflowId).toBe(workflow.id)
    const durableEvents = await workflowRunEventLog.listEvents(run.id)
    expect(durableEvents.map((event) => event.eventType)).toContain('workflow.run.cancelled')

    collector.unsubscribe()
  })

  test('fails workflow run and records node failure when a node task fails', async () => {
    const failingProvider: TaskProvider = {
      poll: async () => ({
        code: 'PROVIDER_FAILED',
        message: 'Provider failed.',
        status: 'failed',
      }),
      start: async () => ({
        code: 'PROVIDER_FAILED',
        message: 'Provider failed.',
        status: 'failed',
      }),
    }
    const workflowRunEventLog = new FakeWorkflowRunEventLog()
    const modelRegistry = registerTaskModels(new ModelRegistry())
    const taskConfigAssembler = new TaskConfigAssembler(modelRegistry)
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const taskRepository = new FakeTaskRepository()
    const tasksService = new TasksService(
      taskRepository,
      new PricingService(new FakePricingRepository()),
      failingProvider,
      modelRegistry,
      new TaskOutputFinalizer(mediaObjectService),
      new OutputPostProcessor(
        new DeterministicVideoFrameGenerator(mediaObjectService),
      ),
    )
    const workflowRepositories = createWorkflowRepositories(taskRepository)
    const workflowYjsRoomService = new WorkflowYjsRoomService(
      new FakeWorkflowYjsRepository(),
      undefined,
      {
        onSnapshotSaved: async ({ timestamp, version, workflowId }) => {
          await workflowRepositories.definitions.touch(workflowId, timestamp, version)
        },
      },
    )
    const workflowsService = new WorkflowsService(
      workflowRepositories,
      tasksService,
      taskConfigAssembler,
      new WorkflowMediaResolver(mediaObjectService, tasksService),
      workflowYjsRoomService,
      workflowRunEventLog,
      new BusWorkflowRunEventPublisher(new InMemoryWorkflowEventBus()),
      new InMemoryWorkflowEventBus(),
    )
    const workflow = await workflowsService.createWorkflow({
      name: 'workflow failure',
      nodes: [imageNode('image', 1)],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'image' }, DEFAULT_ACCOUNT_ID)
    expect(run.status).toBe('running')

    await tasksService.startQueuedTasks()
    const [failedRun] = await workflowsService.reconcileRunningRuns()

    expect(failedRun?.status).toBe('failed')
    expect(failedRun?.nodeStates.image?.status).toBe('failed')
    expect(failedRun?.error).toMatchObject({
      code: 'WORKFLOW_RUN_FAILED',
      messageKey: 'api_error_workflow_run_failed',
    })
    const events = await workflowRunEventLog.listEvents(run.id)
    expect(events.map((event) => event.eventType)).toContain(
      'workflow.node.failed',
    )
    expect(events.map((event) => event.eventType)).toContain(
      'workflow.run.failed',
    )
  })

  test('localizes persisted workflow and task errors at response time', async () => {
    const failingProvider: TaskProvider = {
      poll: async () => ({
        code: 'PROVIDER_FAILED',
        message: 'Provider failed.',
        status: 'failed',
      }),
      start: async () => ({
        code: 'PROVIDER_FAILED',
        message: 'Provider failed.',
        status: 'failed',
      }),
    }
    const { tasksService, workflowsService } = createServices(failingProvider)
    const workflow = await workflowsService.createWorkflow({
      name: 'localized workflow failure',
      nodes: [imageNode('image', 1)],
      edges: [],
    }, DEFAULT_ACCOUNT_ID)

    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'image' }, DEFAULT_ACCOUNT_ID)
    await tasksService.startQueuedTasks()
    await workflowsService.reconcileRunningRuns()

    const localizedRun = await workflowsService.getRun(run.id, 'zh-Hans')
    const nodeTask = (await workflowsService.getNodeTasks(workflow.id, 'image', DEFAULT_ACCOUNT_ID, {}, 'zh-Hans')).items[0]?.task

    expect(localizedRun.error?.code).toBe('WORKFLOW_RUN_FAILED')
    expect(localizedRun.error?.locale).toBe('zh-Hans')
    expect(localizedRun.error?.message).toBe('一个或多个工作流节点运行失败。')
    expect(localizedRun.nodeStates.image?.error?.locale).toBe('zh-Hans')
    expect(localizedRun.nodeStates.image?.error?.message).toBe('dev 处理请求失败。')
    expect(nodeTask?.error?.code).toBe('PROVIDER_FAILED')
    expect(nodeTask?.error?.locale).toBe('zh-Hans')
    expect(nodeTask?.error?.message).toBe('dev 处理请求失败。')
    // The raw provider text is an operator's (admin console); clients get the localized message.
    expect(nodeTask?.error).not.toHaveProperty('debugMessage')
    expect(localizedRun.nodeStates.image?.error).not.toHaveProperty('debugMessage')
  })
})

test('asset group runs a three-node chain in order, reuses unchanged outputs, and regenerates an explicitly selected node', async () => {
  const services = createServices()
  const { workflowsService } = services
  const group = flowGroupNode('asset-group')
  if (group.data.nodeType !== 'flow_group') throw new Error('Expected group')
  group.data.config.assetIds = ['hero']
  const assetNode = (id: string, source?: string) => {
    const node = imageNode(id, 1, group.id)
    if (node.data.nodeType !== 'image_generation') throw new Error('Expected image')
    node.data.config.planItemRef = { identityKey: `asset_variant:${id}`, planId: 'plan', storyAssetId: 'hero' }
    if (source) node.data.mediaSlots = { inputImages: [nodeOutputSlot('inputImages', source, 'run_output', {
      resourceKind: 'image', role: 'generated_image', index: 0,
    })] }
    return node
  }
  const workflow = await workflowsService.createWorkflow({ name: 'Asset chain',
    nodes: [group, assetNode('base'), assetNode('officer', 'base'), assetNode('view', 'officer')],
    edges: [mediaEdge('base-officer', 'base', 'officer', 'inputImages', 'slot-base-inputImages'),
      mediaEdge('officer-view', 'officer', 'view', 'inputImages', 'slot-officer-inputImages')],
  }, DEFAULT_ACCOUNT_ID)
  const first = await workflowsService.createRun(workflow.id, { selectedNodeId: group.id }, DEFAULT_ACCOUNT_ID)
  expect(first.nodeStates.base?.status).toBe('running')
  expect(first.nodeStates.officer?.status).toBe('pending')
  expect(first.nodeStates.view?.status).toBe('pending')
  await runBackgroundCycle(services)
  let state = await workflowsService.getRun(first.id)
  expect(state.nodeStates.base?.status).toBe('succeeded')
  expect(state.nodeStates.officer?.status).toBe('running')
  expect(state.nodeStates.view?.status).toBe('pending')
  await runBackgroundCycle(services)
  await runBackgroundCycle(services)
  state = await workflowsService.getRun(first.id)
  expect(state.status).toBe('succeeded')
  const second = await workflowsService.createRun(workflow.id, { selectedNodeId: group.id }, DEFAULT_ACCOUNT_ID)
  for (let i = 0; i < 3; i += 1) await runBackgroundCycle(services)
  const reused = await workflowsService.getRun(second.id)
  expect(reused.status).toBe('succeeded')
  for (const id of ['base', 'officer', 'view']) {
    expect(reused.nodeStates[id]?.taskId).toBe(state.nodeStates[id]?.taskId)
    expect((await workflowsService.getNodeTasks(workflow.id, id, DEFAULT_ACCOUNT_ID)).items).toHaveLength(1)
  }
  const explicit = await workflowsService.createRun(workflow.id, { selectedNodeId: 'officer' }, DEFAULT_ACCOUNT_ID)
  expect(Object.keys(explicit.nodeStates).sort()).toEqual(['base', 'officer'])
  for (let i = 0; i < 2; i += 1) await runBackgroundCycle(services)
  const remade = await workflowsService.getRun(explicit.id)
  expect(remade.nodeStates.base?.taskId).toBe(state.nodeStates.base?.taskId)
  expect(remade.nodeStates.officer?.taskId).not.toBe(state.nodeStates.officer?.taskId)
  expect((await workflowsService.getNodeTasks(workflow.id, 'officer', DEFAULT_ACCOUNT_ID)).items).toHaveLength(2)
  // Changing an upstream image invalidates the downstream input comparison.
  const updated = await workflowsService.createRun(workflow.id, { selectedNodeId: group.id }, DEFAULT_ACCOUNT_ID)
  for (let i = 0; i < 3; i += 1) await runBackgroundCycle(services)
  const final = await workflowsService.getRun(updated.id)
  expect(final.nodeStates.view?.taskId).not.toBe(state.nodeStates.view?.taskId)
  expect((await workflowsService.getNodeTasks(workflow.id, 'view', DEFAULT_ACCOUNT_ID)).items).toHaveLength(2)
})

/** Asset images sit directly in their episode's asset section (repairAssetParents keeps them there). */
const assetScopeFixture = () => {
  const section: WorkflowCanvasNode = { id: 'assets', type: 'node_group', position: { x: 0, y: 0 },
    data: { nodeType: 'node_group', title: 'Assets', config: { section: { episodeId: 'episode', kind: 'episode_assets' } } } }
  const node = (id: string, source?: string) => {
    const node = imageNode(id, 1, section.id)
    if (node.data.nodeType !== 'image_generation') throw new Error('Expected image')
    node.data.config.planItemRef = { identityKey: `asset_variant:${id}`, planId: 'plan', storyAssetId: id }
    if (source) node.data.mediaSlots = { inputImages: [nodeOutputSlot('inputImages', source, 'run_output')] }
    return node
  }
  return { name: 'Separate asset identities', nodes: [section, node('hero'), node('room', 'hero'), node('street', 'hero'), node('pen')],
    edges: [mediaEdge('hero-room', 'hero', 'room', 'inputImages', 'slot-hero-inputImages'),
      mediaEdge('hero-street', 'hero', 'street', 'inputImages', 'slot-hero-inputImages')] }
}

test('the asset section runs every asset in dependency order, and a later run reuses each producer', async () => {
  const services = createServices()
  const { workflowsService } = services
  const workflow = await workflowsService.createWorkflow(assetScopeFixture(), DEFAULT_ACCOUNT_ID)
  const first = await workflowsService.createRun(workflow.id, { selectedNodeId: 'assets' }, DEFAULT_ACCOUNT_ID)
  expect(Object.keys(first.nodeStates).sort()).toEqual(['hero', 'pen', 'room', 'street'])
  expect(first.nodeStates.hero?.status).toBe('running')
  expect(first.nodeStates.room?.status).toBe('pending')
  for (let i = 0; i < 3; i++) await runBackgroundCycle(services)
  const completed = await workflowsService.getRun(first.id)
  expect(completed.status).toBe('succeeded')
  const again = await workflowsService.createRun(workflow.id, { selectedNodeId: 'assets' }, DEFAULT_ACCOUNT_ID)
  for (let i = 0; i < 3; i++) await runBackgroundCycle(services)
  const final = await workflowsService.getRun(again.id)
  expect(final.status).toBe('succeeded')
  expect(final.nodeStates.hero?.taskId).toBe(completed.nodeStates.hero?.taskId)
  expect(final.nodeStates.room?.taskId).toBe(completed.nodeStates.room?.taskId)
  expect((await workflowsService.getNodeTasks(workflow.id, 'hero', DEFAULT_ACCOUNT_ID)).items).toHaveLength(1)
})

test('running the asset section renders its images, never a video placed in it', async () => {
  const services = createServices()
  const { workflowsService } = services
  const fixture = assetScopeFixture()
  const workflow = await workflowsService.createWorkflow({ ...fixture, nodes: [...fixture.nodes, videoNode('stray-video', 'assets')] }, DEFAULT_ACCOUNT_ID)
  const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'assets' }, DEFAULT_ACCOUNT_ID)
  expect(Object.keys(run.nodeStates).sort()).toEqual(['hero', 'pen', 'room', 'street'])
})

test('a group run can hold only some of its nodes: they run in order, and what they read but is not listed is not run', async () => {
  const services = createServices()
  const { workflowsService } = services
  const workflow = await workflowsService.createWorkflow(assetScopeFixture(), DEFAULT_ACCOUNT_ID)
  const first = await workflowsService.createRun(workflow.id, { selectedNodeId: 'assets' }, DEFAULT_ACCOUNT_ID)
  for (let i = 0; i < 3; i++) await runBackgroundCycle(services)
  expect((await workflowsService.getRun(first.id)).status).toBe('succeeded')
  const redraw = await workflowsService.createRun(workflow.id, { selectedNodeId: 'assets', targetNodeIds: ['room', 'hero'] }, DEFAULT_ACCOUNT_ID)
  expect(Object.keys(redraw.nodeStates).sort()).toEqual(['hero', 'room'])
  for (let i = 0; i < 3; i++) await runBackgroundCycle(services)
  expect((await workflowsService.getRun(redraw.id)).status).toBe('succeeded')
  const derived = await workflowsService.createRun(workflow.id, { selectedNodeId: 'assets', targetNodeIds: ['street'] }, DEFAULT_ACCOUNT_ID)
  expect(Object.keys(derived.nodeStates)).toEqual(['street'])
  for (let i = 0; i < 3; i++) await runBackgroundCycle(services)
  expect((await workflowsService.getRun(derived.id)).status).toBe('succeeded')
  expect((await workflowsService.getNodeTasks(workflow.id, 'hero', DEFAULT_ACCOUNT_ID)).items).toHaveLength(1)
  await expect(workflowsService.createRun(workflow.id, { selectedNodeId: 'assets', targetNodeIds: ['elsewhere'] }, DEFAULT_ACCOUNT_ID))
    .rejects.toMatchObject({ code: 'WORKFLOW_NODE_NOT_EXECUTABLE' })
})

test('cross-identity cycles fail validation before any image task starts', async () => {
  const services = createServices()
  const fixture = assetScopeFixture()
  const hero = fixture.nodes.find(node => node.id === 'hero')!
  if (hero.data.nodeType !== 'image_generation') throw new Error('Expected image')
  hero.data.mediaSlots = { inputImages: [nodeOutputSlot('inputImages', 'room', 'run_output')] }
  fixture.edges.push(mediaEdge('room-hero', 'room', 'hero', 'inputImages', 'slot-room-inputImages'))
  const workflow = await services.workflowsService.createWorkflow(fixture, DEFAULT_ACCOUNT_ID)
  await expect(services.workflowsService.createRun(workflow.id, { selectedNodeId: 'assets' }, DEFAULT_ACCOUNT_ID))
    .rejects.toMatchObject({ code: 'WORKFLOW_FLOW_CYCLE' })
  expect((await services.workflowsService.getNodeTasks(workflow.id, 'hero', DEFAULT_ACCOUNT_ID)).items).toHaveLength(0)
})

test('asset dependency expansion never schedules a producer from another episode section', async () => {
  const services = createServices()
  const fixture = assetScopeFixture()
  const second: WorkflowCanvasNode = { id: 'other-assets', type: 'node_group', position: { x: 0, y: 2000 },
    data: { nodeType: 'node_group', title: 'Other episode', config: { section: { episodeId: 'other', kind: 'episode_assets' } } } }
  fixture.nodes.push(second)
  fixture.nodes.find(node => node.id === 'hero')!.parentId = second.id
  const workflow = await services.workflowsService.createWorkflow(fixture, DEFAULT_ACCOUNT_ID)
  const run = await services.workflowsService.createRun(workflow.id, { selectedNodeId: 'assets' }, DEFAULT_ACCOUNT_ID)
  expect(Object.keys(run.nodeStates).sort()).toEqual(['pen', 'room', 'street'])
  expect((await services.workflowsService.getNodeTasks(workflow.id, 'hero', DEFAULT_ACCOUNT_ID)).items).toHaveLength(0)
})

for (const location of ['isolated', 'flow'] as const) {
  test(`video input modes exclude unused upstream media from ${location} runs while retaining it on the canvas`, async () => {
    const { mediaObjectService, taskRepository, workflowsService } = createServices()
    const first = await mediaObjectService.createFromBuffer({ accountId: DEFAULT_ACCOUNT_ID,
      body: new TextEncoder().encode('first-frame'), kind: 'image', mimeType: 'image/png',
      origin: 'user_upload', purpose: 'workflow_slot', retention: 'project_scoped' })
    const target = videoNode('video', location === 'flow' ? 'group' : undefined)
    if (target.data.nodeType !== 'video_generation') throw new Error('video fixture')
    const spare = nodeOutputSlot('referenceImages', 'spare', location === 'flow' ? 'run_output' : 'current_media',
      { resourceKind: 'image', role: 'generated_image', index: 0 })
    target.data.mediaSlots = {
      firstFrame: [{ id: 'selected-frame', slot: 'firstFrame', order: 0, required: true,
        source: { type: 'media_object', mediaObjectId: first.id } }], referenceImages: [spare],
    }
    target.data.config.videoInput = { mode: 'frames', firstFrameId: 'selected-frame', imageOrder: ['selected-frame', spare.id] }
    const workflow = await workflowsService.createWorkflow({ name: `retained ${location} inputs`,
      nodes: [...(location === 'flow' ? [flowGroupNode('group')] : []), imageNode('spare', 1, location === 'flow' ? 'group' : undefined), target],
      edges: [mediaEdge('spare-video', 'spare', 'video', 'referenceImages', spare.id)],
    }, DEFAULT_ACCOUNT_ID)
    const run = await workflowsService.createRun(workflow.id, { selectedNodeId: 'video' }, DEFAULT_ACCOUNT_ID)
    expect(run.nodeStates.spare).toBeUndefined()
    expect(run.nodeStates.video?.status).toBe('running')
    expect(run.snapshotEdges).toEqual([])
    const taskId = run.nodeStates.video?.taskId
    if (!taskId) throw new Error('video task missing')
    const inputs = (await taskRepository.listResources(taskId)).filter(resource => resource.direction === 'input')
    expect(inputs.map(resource => [resource.role, resource.mediaObjectId])).toEqual([['first_frame', first.id]])
    const saved = await workflowsService.getWorkflow(workflow.id, DEFAULT_ACCOUNT_ID)
    expect(saved.edges).toHaveLength(1)
    const savedVideo = saved.nodes.find(node => node.id === 'video')!
    expect(savedVideo.data.nodeType === 'video_generation' && savedVideo.data.mediaSlots?.referenceImages).toHaveLength(1)
  })
}

describe('continuations read the shot they continue as it is when they start (docs/design/agent-plaza/38)', () => {
  const lastFrame = { resourceKind: 'image' as const, role: 'last_frame' as const, index: 0 }
  const continuationCanvas = () => ({
    nodes: [
      videoNode('a'),
      { ...videoNodeWithMediaSlots(videoNode('b'), { firstFrame: [{ ...nodeOutputSlot('firstFrame', 'a', 'current_media'), source: { type: 'node_output' as const, nodeId: 'a', resolve: 'current_media' as const, selector: lastFrame } }] }), position: { x: 600, y: 0 } },
    ],
    edges: [mediaEdge('a-b', 'a', 'b', 'firstFrame', 'slot-a-firstFrame')],
  })
  const settle = async (services: ReturnType<typeof createServices>, runId: string, until: (run: Awaited<ReturnType<typeof services.workflowsService.getRun>>) => boolean) => {
    for (let cycle = 0; cycle < 8; cycle++) {
      const run = await services.workflowsService.getRun(runId)
      if (until(run)) return run
      await runBackgroundCycle(services)
      // A run that made no progress is next looked at a poll interval later; look now.
      await services.workflowsService.reconcileRun(runId)
    }
    return services.workflowsService.getRun(runId)
  }

  test('a continuation started while the earlier shot renders again waits, then opens on the new version', async () => {
    const services = createServices()
    const workflow = await services.workflowsService.createWorkflow({ name: 'continuation waits', ...continuationCanvas() }, DEFAULT_ACCOUNT_ID)
    const first = await services.workflowsService.createRun(workflow.id, { selectedNodeId: 'a' }, DEFAULT_ACCOUNT_ID)
    const firstDone = await settle(services, first.id, run => run.status === 'succeeded')
    const firstTaskId = firstDone.nodeStates.a?.taskId

    const again = await services.workflowsService.createRun(workflow.id, { selectedNodeId: 'a' }, DEFAULT_ACCOUNT_ID)
    const continuation = await services.workflowsService.createRun(workflow.id, { selectedNodeId: 'b' }, DEFAULT_ACCOUNT_ID)
    expect(continuation.nodeStates.b?.status).toBe('pending')
    const againTaskId = again.nodeStates.a?.taskId
    expect(againTaskId).toBeDefined()
    expect(againTaskId).not.toBe(firstTaskId)

    const started = await settle(services, continuation.id, run => Boolean(run.nodeStates.b?.taskId))
    expect((await services.workflowsService.getRun(again.id)).status).toBe('succeeded')
    const inputs = (await services.taskRepository.listResources(started.nodeStates.b!.taskId!)).filter(resource => resource.direction === 'input')
    expect(inputs[0]?.source).toMatchObject({ type: 'workflow_current_media', nodeId: 'a', taskId: againTaskId })
  })

  test('a continuation with nothing rendering reads the latest success at once', async () => {
    const services = createServices()
    const workflow = await services.workflowsService.createWorkflow({ name: 'continuation reads latest', ...continuationCanvas() }, DEFAULT_ACCOUNT_ID)
    const first = await settle(services, (await services.workflowsService.createRun(workflow.id, { selectedNodeId: 'a' }, DEFAULT_ACCOUNT_ID)).id, run => run.status === 'succeeded')
    const continuation = await services.workflowsService.createRun(workflow.id, { selectedNodeId: 'b' }, DEFAULT_ACCOUNT_ID)
    expect(continuation.nodeStates.b?.status).toBe('running')
    const inputs = (await services.taskRepository.listResources(continuation.nodeStates.b!.taskId!)).filter(resource => resource.direction === 'input')
    expect(inputs[0]?.source).toMatchObject({ nodeId: 'a', taskId: first.nodeStates.a?.taskId })
  })

  test('a continuation of a shot that never had a video names that shot', async () => {
    const services = createServices()
    const workflow = await services.workflowsService.createWorkflow({ name: 'continuation missing', ...continuationCanvas() }, DEFAULT_ACCOUNT_ID)
    const refused = await services.workflowsService.createRun(workflow.id, { selectedNodeId: 'b' }, DEFAULT_ACCOUNT_ID).catch(error => error)
    expect(refused).toMatchObject({ messageKey: 'api_error_workflow_continuation_source_missing', params: { node: 'a', nodeId: 'a' } })
  })
})
