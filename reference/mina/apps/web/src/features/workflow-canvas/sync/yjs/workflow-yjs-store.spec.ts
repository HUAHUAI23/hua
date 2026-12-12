import { expect, test } from 'bun:test'

import { createWorkflowYDoc } from './yjs-document'
import {
  getWorkflowYjsRuntimeForWorkflow,
  registerWorkflowYjsRuntime,
  subscribeWorkflowYjsRuntime,
  unregisterWorkflowYjsRuntime,
  updateWorkflowYjsRuntimeConnection,
} from './workflow-yjs-store'

const emptySnapshot = { edges: [], nodes: [] }

/**
 * The stage that *is* a canvas section reads this flag before it writes, so a
 * runtime that has caught up with nothing must never look caught up — even when
 * the workflow it replaces was fully synced a moment ago.
 */
test('a re-registered runtime starts unsynced', () => {
  const first = createWorkflowYDoc()
  registerWorkflowYjsRuntime('workflow_1', first, emptySnapshot)
  updateWorkflowYjsRuntimeConnection('workflow_1', { providerStatus: 'connected', synced: true })
  expect(getWorkflowYjsRuntimeForWorkflow('workflow_1')?.synced).toBe(true)

  unregisterWorkflowYjsRuntime('workflow_1', first)
  const second = createWorkflowYDoc()
  registerWorkflowYjsRuntime('workflow_1', second, emptySnapshot)

  expect(getWorkflowYjsRuntimeForWorkflow('workflow_1')?.synced).toBe(false)
  unregisterWorkflowYjsRuntime('workflow_1', second)
})

test('subscribers hear a connection change, and only when it changes', () => {
  const y = createWorkflowYDoc()
  registerWorkflowYjsRuntime('workflow_2', y, emptySnapshot)
  let notifications = 0
  const unsubscribe = subscribeWorkflowYjsRuntime('workflow_2', () => { notifications += 1 })

  updateWorkflowYjsRuntimeConnection('workflow_2', { providerStatus: 'connected' })
  updateWorkflowYjsRuntimeConnection('workflow_2', { providerStatus: 'connected' })
  expect(notifications).toBe(1)

  updateWorkflowYjsRuntimeConnection('workflow_2', { synced: true })
  expect(notifications).toBe(2)

  unsubscribe()
  updateWorkflowYjsRuntimeConnection('workflow_2', { synced: false })
  expect(notifications).toBe(2)
  unregisterWorkflowYjsRuntime('workflow_2', y)
})
