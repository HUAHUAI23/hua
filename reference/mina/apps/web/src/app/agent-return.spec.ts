import { beforeEach, describe, expect, test } from 'bun:test'

import { agentReturnSession, forgetAgentReturn, rememberAgentReturn } from './agent-return'

const store = new Map<string, string>()
beforeEach(() => {
  store.clear()
  globalThis.sessionStorage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value) }, removeItem: (key: string) => { store.delete(key) } } as Storage
})

describe('the way back to an agent session', () => {
  test('a canvas or a project opened from a session leads back to it; any other does not', () => {
    rememberAgentReturn({ sessionId: 'sess_1', projectId: 'proj_1', workflowId: 'wf_1' })
    expect(agentReturnSession({ workflowId: 'wf_1' })).toBe('sess_1')
    expect(agentReturnSession({ projectId: 'proj_1' })).toBe('sess_1')
    expect(agentReturnSession({ workflowId: 'wf_2' })).toBeUndefined()
    expect(agentReturnSession({ projectId: 'proj_2', workflowId: undefined })).toBeUndefined()
    expect(agentReturnSession({})).toBeUndefined()
  })

  test('browsing the workspace ends the visit, and a damaged entry is no entry', () => {
    rememberAgentReturn({ sessionId: 'sess_1', projectId: 'proj_1', workflowId: 'wf_1' })
    forgetAgentReturn()
    expect(agentReturnSession({ workflowId: 'wf_1' })).toBeUndefined()
    store.set('mina.agent.returnTo', '{not json')
    expect(agentReturnSession({ workflowId: 'wf_1' })).toBeUndefined()
  })
})
