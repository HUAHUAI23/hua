import { describe, expect, test } from 'bun:test'

import { adminPhoneSearchTerm, adminUserSearchRank } from './admin-user-search'

describe('admin user search relevance', () => {
  const user = { id: 'plain-user', username: 'ordinary', phone: '+8613800138000' }

  test('does not match the country code or substrings spanning it', () => {
    for (const search of ['86', '+86', '6138']) expect(adminUserSearchRank(user, search)).toBe(3)
    expect(adminUserSearchRank({ ...user, phone: '+8613986000000' }, '86')).toBe(2)
  })

  test('normalizes complete phone numbers and explicit country-prefixed fragments', () => {
    for (const search of ['13800138000', '8613800138000', '+8613800138000']) {
      expect(adminPhoneSearchTerm(search)).toBe('13800138000')
      expect(adminUserSearchRank(user, search)).toBe(0)
    }
    expect(adminUserSearchRank(user, '+86138')).toBe(1)
    expect(adminPhoneSearchTerm('86')).toBe('86')
    expect(adminPhoneSearchTerm('+86')).toBe('+86')
  })

  test('ranks case-insensitive exact, prefix and contained matches', () => {
    expect(adminUserSearchRank({ ...user, username: 'Needle' }, 'needle')).toBe(0)
    expect(adminUserSearchRank({ ...user, username: 'Needle_user' }, 'needle')).toBe(1)
    expect(adminUserSearchRank({ ...user, username: 'user_Needle' }, 'needle')).toBe(2)
    expect(adminUserSearchRank({ ...user, username: 'user_Needle', displayName: 'NEEDLE' }, 'needle')).toBe(0)
    expect(adminUserSearchRank({ ...user, displayName: '86' }, '86')).toBe(0)
  })
})
