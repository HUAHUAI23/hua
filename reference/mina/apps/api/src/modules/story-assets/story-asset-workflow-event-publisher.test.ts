import { expect, test } from 'bun:test'
import { WorkflowEventSchema, type WorkflowEvent } from '@mina/contracts/modules/workflows/events'

import { FakeProjectRepository } from '../../test/doubles/projects/fake-project.repository'
import { FakeWorkflowDefinitionRepository } from '../../test/doubles/workflows/fake-workflow-definition.repository'
import { InMemoryWorkflowEventBus } from '../workflows/workflow-event-bus'
import { BusStoryAssetWorkflowEventPublisher } from './story-asset-workflow-event-publisher'

const timestamp = '2026-06-14T00:00:00.000Z'

test('publishes workflow-scoped story asset change events to that workflow', async () => {
  const workflowDefinitions = new FakeWorkflowDefinitionRepository()
  const projects = new FakeProjectRepository(workflowDefinitions)
  const bus = new InMemoryWorkflowEventBus()
  const publisher = new BusStoryAssetWorkflowEventPublisher(bus, projects)
  const events: WorkflowEvent[] = []

  await workflowDefinitions.create({
    accountId: 'account_1',
    id: 'workflow_1',
    name: 'Canvas',
    timestamp,
    version: 1,
  })
  bus.subscribe('workflow_1', (event) => events.push(WorkflowEventSchema.parse(event)))

  await publisher.publishChanged({
    accountId: 'account_1',
    assetId: 'story_asset_1',
    mediaObjectId: 'media_1',
    scope: { id: 'workflow_1', type: 'workflow' },
  })

  expect(events).toHaveLength(1)
  expect(events[0]).toMatchObject({
    accountId: 'account_1',
    payload: {
      assetId: 'story_asset_1',
      mediaObjectId: 'media_1',
      scope: { id: 'workflow_1', type: 'workflow' },
    },
    type: 'workflow.story-assets.changed',
    workflowId: 'workflow_1',
  })
})

test('fans project-scoped story asset change events out to project workflows', async () => {
  const workflowDefinitions = new FakeWorkflowDefinitionRepository()
  const projects = new FakeProjectRepository(workflowDefinitions)
  const bus = new InMemoryWorkflowEventBus()
  const publisher = new BusStoryAssetWorkflowEventPublisher(bus, projects)
  const workflow1Events: WorkflowEvent[] = []
  const workflow2Events: WorkflowEvent[] = []

  await workflowDefinitions.create({
    accountId: 'account_1',
    id: 'workflow_1',
    name: 'First canvas',
    timestamp,
    version: 1,
  })
  await workflowDefinitions.create({
    accountId: 'account_1',
    id: 'workflow_2',
    name: 'Second canvas',
    timestamp,
    version: 1,
  })
  await projects.create({
    accountId: 'account_1',
    id: 'project_1',
    name: 'Project',
    timestamp,
    workflowIds: ['workflow_1', 'workflow_2'],
  })

  bus.subscribe('workflow_1', (event) => workflow1Events.push(WorkflowEventSchema.parse(event)))
  bus.subscribe('workflow_2', (event) => workflow2Events.push(WorkflowEventSchema.parse(event)))

  await publisher.publishChanged({
    accountId: 'account_1',
    assetId: 'story_asset_1',
    scope: { id: 'project_1', type: 'project' },
  })

  expect(workflow1Events).toHaveLength(1)
  expect(workflow2Events).toHaveLength(1)
  expect(workflow1Events[0]?.payload).toEqual(workflow2Events[0]?.payload)
  expect(workflow1Events[0]).toMatchObject({
    payload: {
      assetId: 'story_asset_1',
      scope: { id: 'project_1', type: 'project' },
    },
    type: 'workflow.story-assets.changed',
    workflowId: 'workflow_1',
  })
  expect(workflow2Events[0]?.workflowId).toBe('workflow_2')
})
