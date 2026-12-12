import { describe, expect, test } from 'bun:test'

import { HttpError } from '../../lib/http/http-error'
import { assertAccountMember, assertAdmin, assertCanManagePublicResource, assertCanRequestPublicShare, assertOperator, canOperate } from './authorization'
import type { AuthActor } from './auth-context'

const adminActor: AuthActor = {
  accountId: 'account_1',
  role: 'admin',
  userId: 'user_admin',
}

const operatorActor: AuthActor = {
  accountId: 'account_1',
  role: 'operator',
  userId: 'user_operator',
}

const userActor: AuthActor = {
  accountId: 'account_1',
  role: 'user',
  userId: 'user_regular',
}

describe('authorization policies', () => {
  test('operators and administrators manage public resources; users do not', () => {
    expect(() => assertCanManagePublicResource(adminActor)).not.toThrow()
    expect(() => assertCanManagePublicResource(operatorActor)).not.toThrow()
    expect(() => assertCanManagePublicResource(userActor)).toThrow(HttpError)
    try {
      assertCanManagePublicResource(userActor)
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError)
      expect((error as HttpError).status).toBe(403)
      expect((error as HttpError).code).toBe('OPERATOR_REQUIRED')
    }
  })

  test('operations are open to operators; the rest of administration stays with administrators', () => {
    expect([adminActor, operatorActor, userActor].map(canOperate)).toEqual([true, true, false])
    expect(() => assertOperator(operatorActor)).not.toThrow()
    expect(() => assertOperator(userActor)).toThrow(HttpError)
    expect(() => assertAdmin(adminActor)).not.toThrow()
    expect(() => assertAdmin(operatorActor)).toThrow(HttpError)
  })

  test('denies cross-account access', () => {
    expect(() => assertAccountMember(adminActor, 'account_1')).not.toThrow()
    expect(() => assertAccountMember(adminActor, 'account_2')).toThrow(HttpError)
  })

  test('keeps public share request flow explicitly unimplemented', () => {
    expect(() => assertCanRequestPublicShare(userActor)).toThrow('Public share requests are not implemented yet.')
    try {
      assertCanRequestPublicShare(userActor)
    } catch (error) {
      expect(error).toBeInstanceOf(HttpError)
      expect((error as HttpError).messageKey).toBe('api_error_public_share_request_not_implemented')
    }
  })
})
