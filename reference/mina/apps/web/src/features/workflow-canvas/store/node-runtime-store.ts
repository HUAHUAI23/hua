import { create } from 'zustand'
import type { TaskStatus } from '@mina/contracts/modules/tasks'
import type { WorkflowNodeRuntime } from '@mina/contracts/modules/workflows'

import { isTerminalTaskStatus } from '../domain/task-status'

/**
 * Ephemeral, per-client "facts" about each media node: which task ran most recently and the
 * live status of tasks we have observed. This is intentionally NOT collaborative state — it is
 * projected from workflow events, polled runs, and the workflow detail response, and
 * is eventually consistent on every client independently.
 *
 * The collaborative pin (node.data.mediaView, synced via Yjs) is a separate concern: it records
 * what a user deliberately selected. Node display resolves to `pin.taskId ?? runtime.latestTaskId`
 * (see resolveNodeTaskView), so an unpinned node always follows the latest task.
 */
export interface NodeRuntimeFacts {
  /** By task id: the digest of the node inputs each run recorded, for telling stale output. */
  inputDigests?: Record<string, string> | undefined
  latestTaskCreatedAt?: string | undefined
  latestTaskId?: string | undefined
  /**
   * The latest task that succeeded, while the latest one has not (failed, cancelled, still running):
   * what a run reads as this unpinned node's output (docs/design/agent-plaza/37 §1).
   */
  latestSucceededTaskId?: string | undefined
  status?: TaskStatus | undefined
  statusUpdatedAt?: string | undefined
  taskStatuses: Record<string, TaskStatus>
}

interface NodeRuntimeStore {
  byNodeId: Record<string, NodeRuntimeFacts>
  applyNodeTaskStatus(input: {
    nodeId: string
    status: TaskStatus
    taskCreatedAt?: string | undefined
    taskId: string
    taskUpdatedAt?: string | undefined
    inputDigest?: string | undefined
  }): void
  mergeServerRuntime(rows: readonly WorkflowNodeRuntime[]): void
  recordInputDigests(nodeId: string, digests: Readonly<Record<string, string>>): void
  reset(): void
  seed(rows: readonly WorkflowNodeRuntime[]): void
}

const EMPTY_FACTS: NodeRuntimeFacts = { taskStatuses: {} }

/** Digests never change for a task, so merging only ever adds. */
const withDigests = (
  current: Record<string, string> | undefined,
  digests: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined =>
  digests && Object.entries(digests).some(([taskId, digest]) => current?.[taskId] !== digest) ? { ...current, ...digests } : current

const compareIso = (left: string | undefined, right: string | undefined): number => {
  if (!left && !right) return 0
  if (!left) return -1
  if (!right) return 1
  return left.localeCompare(right)
}

/**
 * Whether `status` may replace `previous` for the same task. A task never leaves a terminal
 * status, so anything claiming it is queued or running again is an update we already superseded:
 * a re-published event, a slow run-creation response carrying the node's run state rather than
 * the task's, or a server snapshot fetched before the task settled. Accepting one puts a
 * finished node back to "generating" with no further event coming to correct it.
 */
const acceptsStatus = (previous: TaskStatus | undefined, status: TaskStatus): boolean =>
  !(isTerminalTaskStatus(previous) && !isTerminalTaskStatus(status))

/** True when `taskId` is a task we have not tracked yet and it is newer than the tracked one. */
const shouldAdvanceLatest = (
  current: NodeRuntimeFacts | undefined,
  taskId: string,
  taskCreatedAt: string | undefined,
): boolean => {
  if (!current?.latestTaskId) return true
  if (current.latestTaskId === taskId) return false
  const compared = compareIso(taskCreatedAt, current.latestTaskCreatedAt)
  return compared > 0 || (compared === 0 && taskId > current.latestTaskId)
}

const shouldUpdateStatus = (
  current: NodeRuntimeFacts | undefined,
  taskId: string,
  statusUpdatedAt: string | undefined,
): boolean => {
  if (current?.latestTaskId !== taskId) return false
  return compareIso(statusUpdatedAt, current.statusUpdatedAt) >= 0
}

/** The task an unpinned node's output reads as: its latest, or the latest that succeeded while that one has not. */
export const outputTaskIdOf = (runtime: NodeRuntimeFacts | undefined): string | undefined =>
  runtime?.status === 'succeeded' ? runtime.latestTaskId : runtime?.latestSucceededTaskId ?? runtime?.latestTaskId

export const useNodeRuntimeStore = create<NodeRuntimeStore>((set) => ({
  byNodeId: {},
  applyNodeTaskStatus: ({ inputDigest, nodeId, status, taskCreatedAt, taskId, taskUpdatedAt }) =>
    set((state) => {
      const current = state.byNodeId[nodeId] ?? EMPTY_FACTS
      if (!acceptsStatus(current.taskStatuses[taskId], status)) {
        return state
      }
      const advance = shouldAdvanceLatest(current, taskId, taskCreatedAt)
      const updateLatestStatus = advance || shouldUpdateStatus(current, taskId, taskUpdatedAt)
      const inputDigests = withDigests(current.inputDigests, inputDigest ? { [taskId]: inputDigest } : undefined)
      if (current.taskStatuses[taskId] === status && !advance && !updateLatestStatus && inputDigests === current.inputDigests) {
        return state
      }
      const latestSucceededTaskId = status === 'succeeded' && (advance || current.latestTaskId === taskId) ? taskId
        : advance && current.status === 'succeeded' ? current.latestTaskId : current.latestSucceededTaskId
      const next: NodeRuntimeFacts = {
        inputDigests,
        ...(latestSucceededTaskId ? { latestSucceededTaskId } : {}),
        latestTaskId: advance ? taskId : current.latestTaskId,
        latestTaskCreatedAt: advance ? taskCreatedAt : current.latestTaskCreatedAt,
        status: updateLatestStatus ? status : current.status,
        statusUpdatedAt: updateLatestStatus ? taskUpdatedAt : current.statusUpdatedAt,
        taskStatuses: { ...current.taskStatuses, [taskId]: status },
      }
      return { byNodeId: { ...state.byNodeId, [nodeId]: next } }
    }),
  mergeServerRuntime: (rows) =>
    set((state) => {
      const byNodeId = { ...state.byNodeId }
      for (const row of rows) {
        const known = byNodeId[row.nodeId] ?? EMPTY_FACTS
        const inputDigests = withDigests(known.inputDigests, row.inputDigests)
        const current = inputDigests === known.inputDigests ? known : { ...known, inputDigests }
        if (current !== known) {
          byNodeId[row.nodeId] = current
        }
        if (!row.latestTaskId) {
          continue
        }
        // The snapshot was read before it arrived, so it can be older than an event we already
        // applied; the same terminal rule keeps it from un-finishing a settled task.
        if (row.status && !acceptsStatus(current.taskStatuses[row.latestTaskId], row.status)) {
          continue
        }
        const advance = shouldAdvanceLatest(current, row.latestTaskId, row.latestTaskCreatedAt)
        const updateLatestStatus = advance || shouldUpdateStatus(current, row.latestTaskId, row.statusUpdatedAt)
        if (!advance && !updateLatestStatus) {
          continue
        }
        const latestSucceededTaskId = row.status === 'succeeded' ? row.latestTaskId
          : row.latestSucceededTaskId ?? (advance && current.status === 'succeeded' ? current.latestTaskId : current.latestSucceededTaskId)
        byNodeId[row.nodeId] = {
          inputDigests: current.inputDigests,
          ...(latestSucceededTaskId ? { latestSucceededTaskId } : {}),
          latestTaskCreatedAt: advance ? row.latestTaskCreatedAt : current.latestTaskCreatedAt,
          latestTaskId: advance ? row.latestTaskId : current.latestTaskId,
          status: updateLatestStatus ? row.status : current.status,
          statusUpdatedAt: updateLatestStatus ? row.statusUpdatedAt : current.statusUpdatedAt,
          taskStatuses: row.status
            ? { ...current.taskStatuses, [row.latestTaskId]: row.status }
            : current.taskStatuses,
        }
      }
      return { byNodeId }
    }),
  recordInputDigests: (nodeId, digests) =>
    set((state) => {
      const current = state.byNodeId[nodeId] ?? EMPTY_FACTS
      const inputDigests = withDigests(current.inputDigests, digests)
      return inputDigests === current.inputDigests ? state : { byNodeId: { ...state.byNodeId, [nodeId]: { ...current, inputDigests } } }
    }),
  reset: () => set({ byNodeId: {} }),
  seed: (rows) => useNodeRuntimeStore.getState().mergeServerRuntime(rows),
}))
