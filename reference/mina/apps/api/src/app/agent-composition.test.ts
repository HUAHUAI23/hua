import { expect, test } from 'bun:test'
import { createAgentCore } from './agent-composition'

test('Agent account admission reads the live runtime-tuning value', () => {
  let configuredLimit = 2
  const core = createAgentCore({ chatRepository: { findMessageById: async () => undefined },
    sessionsPerAccount: () => configuredLimit })
  const limit = core.chatOptions.conversationDomains?.agent_session?.runsPerAccount
  expect(limit?.()).toBe(2)
  configuredLimit = 5
  expect(limit?.()).toBe(5)
})
