import { beforeEach, expect, test } from 'bun:test'
import type { WorkflowRunSummary } from '@mina/contracts/modules/workflows'
import { useNodeRuntimeStore } from '../store/node-runtime-store'
import { applyWorkflowRunSnapshots } from './apply-workflow-run-snapshots'

const at = (seconds: number) => new Date(Date.UTC(2026, 8, 9, 10, 0, seconds)).toISOString()
const makeRun = (nodeStates: WorkflowRunSummary['nodeStates'], extra: Partial<WorkflowRunSummary> = {}): WorkflowRunSummary => ({
  id: 'run', workflowId: 'workflow', accountId: 'account', workflowVersion: 1, runMode: 'flow_group',
  selectedNodeId: 'flow', scopeGroupNodeId: 'flow', nodeStates,
  status: 'running', createdAt: at(0), updatedAt: at(1), ...extra,
})
const invalidations: string[] = []
const context = {
  workflowId: 'workflow',
  effects: {
    applyNodeTaskStatus: useNodeRuntimeStore.getState().applyNodeTaskStatus,
    invalidate: (key: readonly unknown[]) => { invalidations.push(JSON.stringify(key)) },
  },
}
beforeEach(() => { useNodeRuntimeStore.getState().reset(); invalidations.length = 0 })

test('polling discovers a task created after the run response, then refreshes its final output', () => {
  const initial = makeRun({ a: { status: 'running', taskId: 'task-a', startedAt: at(1) }, b: { status: 'pending' } })
  applyWorkflowRunSnapshots([initial], [], context)
  const continued = makeRun({ a: { status: 'succeeded', taskId: 'task-a', startedAt: at(1), completedAt: at(5) }, b: { status: 'running', taskId: 'task-b', startedAt: at(6) } })
  applyWorkflowRunSnapshots([continued], [initial], context)
  expect(useNodeRuntimeStore.getState().byNodeId.b?.latestTaskId).toBe('task-b')
  expect(useNodeRuntimeStore.getState().byNodeId.b?.latestTaskCreatedAt).toBe(at(6))
  invalidations.length = 0
  const completed = makeRun({ ...continued.nodeStates, b: { ...continued.nodeStates.b!, status: 'succeeded', completedAt: at(10) } }, { status: 'succeeded' })
  applyWorkflowRunSnapshots([completed], [continued], context)
  expect(useNodeRuntimeStore.getState().byNodeId.b?.status).toBe('succeeded')
  expect(invalidations).toEqual([JSON.stringify(['tasks', 'detail', 'task-b']), JSON.stringify(['workflows', 'detail', 'workflow', 'nodeTasks', 'b'])])
})

test('unchanged polling and scheduler heartbeats do not refetch tasks or notify the runtime store', () => {
  const run = makeRun({ a: { status: 'running', taskId: 'task-a', startedAt: at(1) } })
  applyWorkflowRunSnapshots([run], [], context)
  const facts = useNodeRuntimeStore.getState().byNodeId
  invalidations.length = 0
  applyWorkflowRunSnapshots([{ ...structuredClone(run), updatedAt: at(4) }], [run], context)
  expect(invalidations).toEqual([])
  expect(useNodeRuntimeStore.getState().byNodeId).toBe(facts)
})

test('late polling cannot replace a newer task or regress a terminal websocket status', () => {
  context.effects.applyNodeTaskStatus({ nodeId: 'a', status: 'succeeded', taskId: 'new', taskCreatedAt: at(5), taskUpdatedAt: at(6) })
  const run = makeRun({ a: { status: 'running', taskId: 'new', startedAt: at(5) } }, { updatedAt: at(8) })
  const older = makeRun({ a: { status: 'succeeded', taskId: 'old', startedAt: at(1), completedAt: at(10) } }, { id: 'old-run' })
  applyWorkflowRunSnapshots([run, older], [], context)
  expect(useNodeRuntimeStore.getState().byNodeId.a?.latestTaskId).toBe('new')
  expect(useNodeRuntimeStore.getState().byNodeId.a?.status).toBe('succeeded')
})

test('failure is projected, while missing tasks and foreign workflow snapshots are ignored', () => {
  applyWorkflowRunSnapshots([
    makeRun({ a: { status: 'failed', taskId: 'task-a', startedAt: at(1), completedAt: at(4) }, b: { status: 'skipped' }, c: { status: 'pending' } }),
    makeRun({ foreign: { status: 'running', taskId: 'foreign-task' } }, { workflowId: 'other-workflow' }),
  ], [], context)
  expect(Object.keys(useNodeRuntimeStore.getState().byNodeId)).toEqual(['a'])
  expect(useNodeRuntimeStore.getState().byNodeId.a?.status).toBe('failed')
})
