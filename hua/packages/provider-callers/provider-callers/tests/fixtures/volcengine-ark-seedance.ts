/** Synthetic Ark HTTP replies. All identifiers and URLs are local fixture values. */

export const id = 'cgt-fixture-001'
export const baseUrl = 'https://ark.example.test/api/v3'
export const collection = baseUrl + '/contents/generations/tasks'
export const item = collection + '/' + id

export const queued = { id, status: 'queued' }
export const running = { id, status: 'running' }
export const cancelled = { id, status: 'cancelled' }
export const cancellation = [queued, {}, cancelled]
