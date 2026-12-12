import { describe, expect, test } from 'bun:test'
import type { WorkflowRunSummary } from '@mina/contracts/modules/workflows'

import { newMembershipBlock } from '../../workflow-canvas/domain/run-membership-block'
import { errorCodeOf, membershipBlockOf } from './membership-recovery'

const run = (id: string, nodeStates: Record<string, unknown>) => ({ id, nodeStates }) as unknown as WorkflowRunSummary

describe('membership recovery', () => {
  test('names the refused capability, or none when every own-key capability is refused', () => {
    expect(membershipBlockOf('QUOTA_VIDEO_EXHAUSTED')).toEqual({ code: 'QUOTA_VIDEO_EXHAUSTED', reason: 'exhausted', capability: 'video' })
    expect(membershipBlockOf('QUOTA_TOKEN_EXHAUSTED')?.capability).toBe('llm')
    expect(membershipBlockOf('MEMBERSHIP_REQUIRED')).toEqual({ code: 'MEMBERSHIP_REQUIRED', reason: 'required' })
    expect(membershipBlockOf('INSUFFICIENT_CREDITS')).toBeUndefined()
    expect(membershipBlockOf(undefined)).toBeUndefined()
  })

  test('reads the code of a wrapped error', () => {
    expect(errorCodeOf({ cause: { code: 'MEMBERSHIP_REQUIRED' } })).toBe('MEMBERSHIP_REQUIRED')
    expect(errorCodeOf(new Error('plain'))).toBeUndefined()
  })

  test('reports a canvas refusal once, when it first appears', () => {
    const refused = { status: 'failed', error: { code: 'QUOTA_IMAGE_EXHAUSTED', message: 'Used up' } }
    const before = [run('r1', { n1: { status: 'pending' } })]
    const after = [run('r1', { n1: refused })]
    expect(newMembershipBlock(after, before)).toEqual({ block: { code: 'QUOTA_IMAGE_EXHAUSTED', reason: 'exhausted', capability: 'image' }, message: 'Used up' })
    expect(newMembershipBlock(after, after)).toBeUndefined()
    expect(newMembershipBlock([run('r2', { n1: { status: 'failed', error: { code: 'WORKFLOW_NODE_FAILED', message: 'x' } } })], [])).toBeUndefined()
  })
})
