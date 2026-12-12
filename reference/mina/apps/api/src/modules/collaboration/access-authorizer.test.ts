import { describe, expect, test } from 'bun:test'

import { grantFromProjectFacts, grantFromWorkflowFacts } from './access-authorizer'

const base = { ownerAccountId: 'account_owner', ownerUserId: 'user_owner' }

describe('grantFromWorkflowFacts', () => {
  test('resolves the owner from the owning account', () => {
    expect(grantFromWorkflowFacts('user_owner', { ...base })).toEqual({
      role: 'owner',
      ownerAccountId: 'account_owner',
      ownerUserId: 'user_owner',
      source: 'owner',
    })
  })

  test('resolves a direct workflow collaborator', () => {
    expect(grantFromWorkflowFacts('user_b', { ...base, directRole: 'editor' })).toMatchObject({
      role: 'editor',
      source: 'workflow',
    })
  })

  test('inherits a project grant when the workflow belongs to a shared project', () => {
    expect(
      grantFromWorkflowFacts('user_b', { ...base, projectOwnerUserId: 'user_owner', projectDirectRole: 'viewer' }),
    ).toMatchObject({ role: 'viewer', source: 'project' })
  })

  test('takes the strongest role across direct and inherited grants', () => {
    expect(
      grantFromWorkflowFacts('user_b', { ...base, directRole: 'editor', projectDirectRole: 'viewer' }),
    ).toMatchObject({ role: 'editor', source: 'workflow' })
  })

  test('resolves owner via the parent project owner', () => {
    expect(
      grantFromWorkflowFacts('user_p', { ...base, projectOwnerUserId: 'user_p' }),
    ).toMatchObject({ role: 'owner' })
  })

  test('returns undefined when the user has no access', () => {
    expect(grantFromWorkflowFacts('user_x', { ...base })).toBeUndefined()
  })
})

describe('grantFromProjectFacts', () => {
  test('resolves the owner', () => {
    expect(grantFromProjectFacts('user_owner', { ...base })).toMatchObject({ role: 'owner', source: 'owner' })
  })

  test('resolves a direct project collaborator', () => {
    expect(grantFromProjectFacts('user_b', { ...base, directRole: 'editor' })).toMatchObject({
      role: 'editor',
      source: 'project',
    })
  })

  test('returns undefined when the user has no access', () => {
    expect(grantFromProjectFacts('user_x', { ...base })).toBeUndefined()
  })
})
