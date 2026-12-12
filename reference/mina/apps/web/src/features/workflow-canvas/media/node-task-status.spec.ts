import { expect, test } from 'bun:test'

import { nodeFactsStatus, resolveNodeRunStatus, resolveNodeTaskStatus } from './node-task-status'

test('a settled server status ends a stale running claim from the facts layer', () => {
  expect(resolveNodeTaskStatus({ factsStatus: 'running', serverStatus: 'succeeded' })).toBe('succeeded')
  expect(resolveNodeTaskStatus({ factsStatus: 'queued', serverStatus: 'failed' })).toBe('failed')
})

test('a settled facts status is kept while the fetched task is still catching up', () => {
  expect(resolveNodeTaskStatus({ factsStatus: 'succeeded', serverStatus: 'running' })).toBe('succeeded')
})

test('the live facts layer drives the node before the task has been fetched', () => {
  expect(resolveNodeTaskStatus({ factsStatus: 'queued', serverStatus: undefined })).toBe('queued')
})

test('the fetched task drives the node when no event has been observed', () => {
  expect(resolveNodeTaskStatus({ factsStatus: undefined, serverStatus: 'running' })).toBe('running')
})

test('a node with neither source has no status', () => {
  expect(resolveNodeTaskStatus({ factsStatus: undefined, serverStatus: undefined })).toBeUndefined()
})

test('facts status prefers the entry for the displayed task over the node latest status', () => {
  const runtime = { latestTaskId: 'task_2', status: 'running' as const, taskStatuses: { task_1: 'failed' as const } }
  expect(nodeFactsStatus(runtime, 'task_1')).toBe('failed')
  expect(nodeFactsStatus(runtime, 'task_2')).toBe('running')
  expect(nodeFactsStatus(runtime, undefined)).toBeUndefined()
})

test('a downstream node waiting for dependencies shows queued before it has a task', () => {
  expect(resolveNodeRunStatus({ displayedTaskStatus: undefined, latestTaskStatus: undefined, pending: true, scheduled: true })).toBe('queued')
  expect(resolveNodeRunStatus({ displayedTaskStatus: 'succeeded', latestTaskStatus: 'succeeded', pending: true, scheduled: true })).toBe('queued')
  expect(resolveNodeRunStatus({ displayedTaskStatus: 'failed', latestTaskStatus: 'failed', pending: true, scheduled: true })).toBe('queued')
})

test('a pinned old output does not hide a newly running task', () => {
  expect(resolveNodeRunStatus({ displayedTaskStatus: 'succeeded', latestTaskStatus: 'running', pending: false, scheduled: true })).toBe('running')
})

test('a completed task does not return to queued while its run snapshot catches up', () => {
  expect(resolveNodeRunStatus({ displayedTaskStatus: 'succeeded', latestTaskStatus: 'succeeded', pending: false, scheduled: true })).toBe('succeeded')
  expect(resolveNodeRunStatus({ displayedTaskStatus: 'failed', latestTaskStatus: 'failed', pending: false, scheduled: true })).toBe('failed')
})

test('a node leaves the waiting state when its run settles or is cancelled', () => {
  expect(resolveNodeRunStatus({ displayedTaskStatus: 'succeeded', latestTaskStatus: 'succeeded', pending: false, scheduled: false })).toBe('succeeded')
  expect(resolveNodeRunStatus({ displayedTaskStatus: undefined, latestTaskStatus: undefined, pending: false, scheduled: false })).toBeUndefined()
})
