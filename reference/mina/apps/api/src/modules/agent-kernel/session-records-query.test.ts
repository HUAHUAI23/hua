import { describe, expect, test } from 'bun:test'
import { AGENT_SESSION_RECORD_PAGE, AgentSessionRecordsQuerySchema } from '@mina/contracts/modules/agent-kernel'

describe('session records query', () => {
  test('reads comma-separated ids, deduplicated, with the page default', () => {
    expect(AgentSessionRecordsQuerySchema.parse({ ids: 'gate_1, gate_2,,gate_1' })).toEqual({ ids: ['gate_1', 'gate_2'], limit: AGENT_SESSION_RECORD_PAGE })
    expect(AgentSessionRecordsQuerySchema.parse({ cursor: 'job_9', limit: '10' })).toEqual({ cursor: 'job_9', limit: 10 })
    expect(AgentSessionRecordsQuerySchema.parse({})).toEqual({ limit: AGENT_SESSION_RECORD_PAGE })
  })

  test('refuses more ids than one page and limits beyond it', () => {
    const ids = Array.from({ length: AGENT_SESSION_RECORD_PAGE + 1 }, (_, index) => `gate_${index}`).join(',')
    expect(AgentSessionRecordsQuerySchema.safeParse({ ids }).success).toBe(false)
    expect(AgentSessionRecordsQuerySchema.safeParse({ limit: String(AGENT_SESSION_RECORD_PAGE + 1) }).success).toBe(false)
  })
})
