import { expect, test } from 'bun:test'

import { outputTaskIdOf, useNodeRuntimeStore } from './node-runtime-store'

test('newer queued tasks become the latest node runtime task', () => {
  const store = useNodeRuntimeStore.getState()
  store.reset()
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'queued',
    taskCreatedAt: '2026-05-30T00:00:00.000Z',
    taskId: 'task_1',
    taskUpdatedAt: '2026-05-30T00:00:00.000Z',
  })
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'queued',
    taskCreatedAt: '2026-05-30T00:01:00.000Z',
    taskId: 'task_2',
    taskUpdatedAt: '2026-05-30T00:01:00.000Z',
  })

  expect(useNodeRuntimeStore.getState().byNodeId.n1?.latestTaskId).toBe('task_2')
  expect(useNodeRuntimeStore.getState().byNodeId.n1?.status).toBe('queued')
})

test('status transitions update the latest task without regressing it', () => {
  const store = useNodeRuntimeStore.getState()
  store.reset()
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'queued',
    taskCreatedAt: '2026-05-30T00:00:00.000Z',
    taskId: 'task_1',
    taskUpdatedAt: '2026-05-30T00:00:00.000Z',
  })
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'running',
    taskCreatedAt: '2026-05-30T00:00:00.000Z',
    taskId: 'task_1',
    taskUpdatedAt: '2026-05-30T00:00:01.000Z',
  })
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'succeeded',
    taskCreatedAt: '2026-05-30T00:00:00.000Z',
    taskId: 'task_1',
    taskUpdatedAt: '2026-05-30T00:00:02.000Z',
  })

  expect(useNodeRuntimeStore.getState().byNodeId.n1?.latestTaskId).toBe('task_1')
  expect(useNodeRuntimeStore.getState().byNodeId.n1?.status).toBe('succeeded')
})

test('late statuses for older tasks do not hijack latest task tracking', () => {
  const store = useNodeRuntimeStore.getState()
  store.reset()
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'queued',
    taskCreatedAt: '2026-05-30T00:00:00.000Z',
    taskId: 'task_1',
    taskUpdatedAt: '2026-05-30T00:00:00.000Z',
  })
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'queued',
    taskCreatedAt: '2026-05-30T00:01:00.000Z',
    taskId: 'task_2',
    taskUpdatedAt: '2026-05-30T00:01:00.000Z',
  })
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'succeeded',
    taskCreatedAt: '2026-05-30T00:00:00.000Z',
    taskId: 'task_1',
    taskUpdatedAt: '2026-05-30T00:02:00.000Z',
  })

  const afterLateStatus = useNodeRuntimeStore.getState().byNodeId.n1
  expect(afterLateStatus?.latestTaskId).toBe('task_2')
  expect(afterLateStatus?.taskStatuses.task_1).toBe('succeeded')
})

test('server runtime merges catch clients up without regressing to older snapshots', () => {
  const store = useNodeRuntimeStore.getState()
  store.reset()
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'queued',
    taskCreatedAt: '2026-05-30T00:00:00.000Z',
    taskId: 'live_task',
    taskUpdatedAt: '2026-05-30T00:00:00.000Z',
  })
  store.mergeServerRuntime([
    {
      nodeId: 'n1',
      latestTaskId: 'seed_task',
      latestTaskCreatedAt: '2026-05-30T00:01:00.000Z',
      status: 'succeeded',
      statusUpdatedAt: '2026-05-30T00:01:01.000Z',
    },
    {
      nodeId: 'n2',
      latestTaskId: 'seed_task_2',
      latestTaskCreatedAt: '2026-05-30T00:02:00.000Z',
      status: 'succeeded',
      statusUpdatedAt: '2026-05-30T00:02:01.000Z',
    },
  ])

  expect(useNodeRuntimeStore.getState().byNodeId.n1?.latestTaskId).toBe('seed_task')
  expect(useNodeRuntimeStore.getState().byNodeId.n2?.latestTaskId).toBe('seed_task_2')

  store.mergeServerRuntime([
    {
      nodeId: 'n1',
      latestTaskId: 'older_task',
      latestTaskCreatedAt: '2026-05-29T00:00:00.000Z',
      status: 'succeeded',
      statusUpdatedAt: '2026-05-29T00:00:01.000Z',
    },
  ])
  expect(useNodeRuntimeStore.getState().byNodeId.n1?.latestTaskId).toBe('seed_task')

  store.reset()
})

test('a late running status cannot un-finish a task that already settled', () => {
  const store = useNodeRuntimeStore.getState()
  store.reset()
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'succeeded',
    taskCreatedAt: '2026-05-30T00:00:00.000Z',
    taskId: 'task_1',
    taskUpdatedAt: '2026-05-30T00:00:05.000Z',
  })
  // The run-creation response reports the node's run state, which still says running, and it can
  // land after the task itself finished.
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'running',
    taskCreatedAt: '2026-05-30T00:00:00.000Z',
    taskId: 'task_1',
    taskUpdatedAt: '2026-05-30T00:00:09.000Z',
  })

  const facts = useNodeRuntimeStore.getState().byNodeId.n1
  expect(facts?.status).toBe('succeeded')
  expect(facts?.taskStatuses.task_1).toBe('succeeded')
  store.reset()
})

test('a stale server snapshot cannot un-finish a task an event already settled', () => {
  const store = useNodeRuntimeStore.getState()
  store.reset()
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'failed',
    taskCreatedAt: '2026-05-30T00:00:00.000Z',
    taskId: 'task_1',
    taskUpdatedAt: '2026-05-30T00:00:05.000Z',
  })
  store.mergeServerRuntime([
    {
      nodeId: 'n1',
      latestTaskId: 'task_1',
      latestTaskCreatedAt: '2026-05-30T00:00:00.000Z',
      status: 'running',
      statusUpdatedAt: '2026-05-30T00:00:09.000Z',
    },
  ])

  expect(useNodeRuntimeStore.getState().byNodeId.n1?.status).toBe('failed')
  store.reset()
})

test('a new task still takes over from a settled one', () => {
  const store = useNodeRuntimeStore.getState()
  store.reset()
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'failed',
    taskCreatedAt: '2026-05-30T00:00:00.000Z',
    taskId: 'task_1',
    taskUpdatedAt: '2026-05-30T00:00:05.000Z',
  })
  store.applyNodeTaskStatus({
    nodeId: 'n1',
    status: 'queued',
    taskCreatedAt: '2026-05-30T00:01:00.000Z',
    taskId: 'task_2',
    taskUpdatedAt: '2026-05-30T00:01:00.000Z',
  })

  const facts = useNodeRuntimeStore.getState().byNodeId.n1
  expect(facts?.latestTaskId).toBe('task_2')
  expect(facts?.status).toBe('queued')
  expect(facts?.taskStatuses.task_1).toBe('failed')
  store.reset()
})

test('input digests accumulate from events, the server snapshot and history without moving the latest task', () => {
  const store = useNodeRuntimeStore.getState()
  store.reset()
  store.applyNodeTaskStatus({
    inputDigest: 'digest_2',
    nodeId: 'n1',
    status: 'succeeded',
    taskCreatedAt: '2026-05-30T00:01:00.000Z',
    taskId: 'task_2',
    taskUpdatedAt: '2026-05-30T00:02:00.000Z',
  })
  // An older snapshot still contributes the pinned task's digest.
  store.mergeServerRuntime([{ nodeId: 'n1', latestTaskId: 'task_1', latestTaskCreatedAt: '2026-05-30T00:00:00.000Z', inputDigests: { task_1: 'digest_1' } }])
  store.recordInputDigests('n1', { task_0: 'digest_0' })

  const facts = useNodeRuntimeStore.getState().byNodeId.n1
  expect(facts?.latestTaskId).toBe('task_2')
  expect(facts?.inputDigests).toEqual({ task_0: 'digest_0', task_1: 'digest_1', task_2: 'digest_2' })
  const before = useNodeRuntimeStore.getState().byNodeId
  store.recordInputDigests('n1', { task_1: 'digest_1' })
  expect(useNodeRuntimeStore.getState().byNodeId).toBe(before)
})

test('a regeneration that runs or fails leaves the last success as what the node reads as (design 37)', () => {
  const store = useNodeRuntimeStore.getState()
  store.reset()
  const apply = (taskId: string, status: 'running' | 'succeeded' | 'failed', minute: number) => useNodeRuntimeStore.getState().applyNodeTaskStatus({
    nodeId: 'n1', status, taskId, taskCreatedAt: `2026-12-07T00:0${minute}:00.000Z`, taskUpdatedAt: `2026-12-07T00:0${minute}:30.000Z` })
  apply('task_1', 'running', 1)
  apply('task_1', 'succeeded', 1)
  expect(outputTaskIdOf(useNodeRuntimeStore.getState().byNodeId.n1)).toBe('task_1')
  apply('task_2', 'running', 2)
  expect(outputTaskIdOf(useNodeRuntimeStore.getState().byNodeId.n1)).toBe('task_1')
  apply('task_2', 'failed', 2)
  expect(outputTaskIdOf(useNodeRuntimeStore.getState().byNodeId.n1)).toBe('task_1')
  apply('task_3', 'succeeded', 3)
  expect(outputTaskIdOf(useNodeRuntimeStore.getState().byNodeId.n1)).toBe('task_3')
})

test('a server snapshot carries the latest success of a node whose latest task failed', () => {
  const store = useNodeRuntimeStore.getState()
  store.reset()
  store.mergeServerRuntime([{ nodeId: 'n1', latestTaskId: 'task_9', latestSucceededTaskId: 'task_8', status: 'failed',
    latestTaskCreatedAt: '2026-12-07T00:00:00.000Z', statusUpdatedAt: '2026-12-07T00:00:10.000Z' }])
  expect(outputTaskIdOf(useNodeRuntimeStore.getState().byNodeId.n1)).toBe('task_8')
})
