import { describe, expect, test } from 'bun:test'
import type { AccountMembership } from '@mina/contracts/modules/growth'
import { baseMessages as m } from '../../../lib/i18n-messages'

import { membershipSidebarLine } from './membership-format'

const now = Date.parse('2026-10-14T00:00:00Z')
const inDays = (days: number) => new Date(now + days * 86_400_000).toISOString()
const tier = { id: 't', name: 'Pro', windowHours: 24, isDefault: false }
const membership = (patch: Partial<AccountMembership>): AccountMembership =>
  ({ access: 'member', tier, requireMembership: true, enforced: true, meters: [], ...patch })
const none: AccountMembership = { access: 'none', requireMembership: true, enforced: true, meters: [] }

describe('membership sidebar line', () => {
  test('reads as the tier until something needs the member', () => {
    expect(membershipSidebarLine(membership({ expiresAt: inDays(30) }), now, m)).toEqual({ label: 'Pro', tone: 'quiet' })
    expect(membershipSidebarLine(membership({ expiresAt: inDays(3) }), now, m).tone).toBe('attention')
    expect(membershipSidebarLine(membership({ access: 'trial', expiresAt: inDays(20) }), now, m).note).toBeDefined()
    expect(membershipSidebarLine(membership({ access: 'default' }), now, m).action).toBeDefined()
    expect(membershipSidebarLine(none, now, m).tone).toBe('attention')
  })
})
