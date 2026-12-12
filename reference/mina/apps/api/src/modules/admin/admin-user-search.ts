import { SmsPhoneSchema, type User } from '@mina/contracts/modules/accounts'

export const adminUserTextSearchFields = ['username', 'email', 'displayName', 'id', 'registeredIpAddress'] as const

type SearchableUser = Pick<User, typeof adminUserTextSearchFields[number] | 'phone'>

/** Phone fragments match the domestic number, never the shared +86 country code. */
export function adminPhoneSearchTerm(search: string): string {
  const phone = SmsPhoneSchema.safeParse(search)
  if (phone.success) return phone.data.slice(3)
  return search.replace(/^\+86(?=\d)/, '')
}

/** Lower scores rank first; 3 means no field matched. Mirrors the SQL search tiers. */
export function adminUserSearchRank(user: SearchableUser, search: string): number {
  const fields = [
    ...adminUserTextSearchFields.map(field => [user[field], search] as const),
    [user.phone?.slice(3), adminPhoneSearchTerm(search)] as const,
  ]
  let rank = 3
  for (const [value, term] of fields) {
    if (!value) continue
    const text = value.toLowerCase()
    const needle = term.toLowerCase()
    if (text === needle) return 0
    if (text.startsWith(needle)) rank = Math.min(rank, 1)
    else if (text.includes(needle)) rank = Math.min(rank, 2)
  }
  return rank
}
