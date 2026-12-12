import { describe, expect, test } from 'bun:test'

import { FakeWorkflowRunRepository } from './fake-workflow-run.repository'

const createRun = async (repository: FakeWorkflowRunRepository, id: string, timestamp: string) =>
  repository.createRunWithSnapshot({
    dependencies: [],
    executableNodeIds: ['node_1'],
    run: {
      accountId: 'account_1',
      createdAt: timestamp,
      id,
      runMode: 'isolated_node',
      selectedNodeId: 'node_1',
      status: 'queued',
      updatedAt: timestamp,
      workflowId: 'workflow_1',
      workflowVersion: 1,
    },
    snapshotEdges: [],
    snapshotNodes: [{
      data: {
        config: {
          task: {
            kind: 'image_generation',
            model: 'dev-image',
            params: {},
            prompt: 'prompt',
            provider: 'dev',
          },
        },
        nodeType: 'image_generation',
        title: 'Node',
      },
      id: 'node_1',
      position: { x: 0, y: 0 },
      type: 'image_generation',
    }],
  })

describe('FakeWorkflowRunRepository', () => {
  test('paginates workflow runs by createdAt and id without dropping equal timestamps', async () => {
    const repository = new FakeWorkflowRunRepository()
    const timestamp = '2026-01-01T00:00:00.000Z'
    await createRun(repository, 'run_a', timestamp)
    await createRun(repository, 'run_b', timestamp)
    await createRun(repository, 'run_c', timestamp)

    const firstPage = await repository.listRuns({ limit: 2, workflowId: 'workflow_1' })
    expect(firstPage.items.map((run) => run.id)).toEqual(['run_c', 'run_b'])
    expect(firstPage.nextCursor).toBeDefined()

    const secondPage = await repository.listRuns({
      ...(firstPage.nextCursor ? { cursor: firstPage.nextCursor } : {}),
      limit: 2,
      workflowId: 'workflow_1',
    })
    expect(secondPage.items.map((run) => run.id)).toEqual(['run_a'])
    expect(secondPage.nextCursor).toBeUndefined()
  })

  test('does not touch the parent run when a conditional node update fails', async () => {
    const repository = new FakeWorkflowRunRepository()
    const timestamp = '2026-01-01T00:00:00.000Z'
    const startedAt = '2026-01-01T00:01:00.000Z'
    const failedAttemptAt = '2026-01-01T00:10:00.000Z'
    await createRun(repository, 'run_conditional_touch', timestamp)

    expect(await repository.markNodeRunning({
      workflowRunId: 'run_conditional_touch',
      nodeId: 'node_1',
      taskId: 'task_1',
      startedAt,
    })).toBe(true)
    const beforeFailedUpdate = await repository.findRunById('run_conditional_touch')

    expect(await repository.markNodeRunning({
      workflowRunId: 'run_conditional_touch',
      nodeId: 'node_1',
      taskId: 'task_2',
      startedAt: failedAttemptAt,
    })).toBe(false)
    const afterFailedUpdate = await repository.findRunById('run_conditional_touch')

    expect(beforeFailedUpdate?.updatedAt).toBe(startedAt)
    expect(afterFailedUpdate?.updatedAt).toBe(startedAt)
  })
})
