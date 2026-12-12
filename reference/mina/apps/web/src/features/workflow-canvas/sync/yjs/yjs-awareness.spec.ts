import { expect, test } from 'bun:test'
import { readRemoteWorkflowAwareness } from './yjs-awareness'

test('same-account tabs remain separate and closing one does not retain or erase the other cursor', () => {
  const peer = { user: { id: 'same-user', name: 'User', color: '#123456' }, cursor: { x: 30, y: 40 } }
  const states = new Map<number, unknown>([[1, peer], [2, peer], [3, { ...peer, cursor: { x: 70, y: 80 } }], [4, {}]])
  const awareness = { clientID: 1, getStates: () => states, setLocalState: () => {} }
  expect(Object.keys(readRemoteWorkflowAwareness(awareness))).toEqual(['2', '3'])
  states.delete(2)
  expect(Object.keys(readRemoteWorkflowAwareness(awareness))).toEqual(['3'])
  states.delete(3)
  expect(readRemoteWorkflowAwareness(awareness)).toEqual({})
})
