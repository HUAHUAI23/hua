import { useState } from 'react'
import type { AdminUserSummary } from '@mina/contracts/modules/admin'
import type { MinaLocale } from '@mina/i18n'

import { Button } from '@mina/ui/components/button'
import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import { presenceColorForKey } from '../../../lib/presence-colors'
import { useAdminUsers } from '../hooks/use-admin-users'
import { useDebouncedFilter } from '../hooks/use-debounced-filter'
import { formatCredit, userDisplayName } from '../domain/admin-user-domain'
import { AdminSearchInput } from './AdminFilterSelect'

const resultLimit = 8

interface AdminUserPickerProps {
  locale: MinaLocale
  m: WebMessages
  onSelect(user: AdminUserSummary | undefined): void
  selected: AdminUserSummary | undefined
}

/**
 * Picks the account whose billing is on screen. Deliberately not an overlay:
 * the results are a list inside the same card, so the search keeps focus, the
 * keyboard order stays the document order, and nothing fights the page for an
 * outside click.
 */
export function AdminUserPicker({ locale, m, onSelect, selected }: AdminUserPickerProps) {
  const [search, setSearch] = useState('')
  const debouncedSearch = useDebouncedFilter(search)
  const isSearching = Boolean(debouncedSearch) && !selected
  const usersQuery = useAdminUsers(
    { limit: resultLimit, offset: 0, sort: 'created_desc', ...(debouncedSearch ? { search: debouncedSearch } : {}) },
    isSearching,
  )
  const results = isSearching ? usersQuery.data?.items ?? [] : []

  const select = (user: AdminUserSummary) => {
    setSearch('')
    onSelect(user)
  }

  // Once someone is picked the search gives way to them; "change" brings it back.
  if (selected) {
    return <section className="flex min-w-0 items-center gap-3 border-b border-border px-4 py-3">
      <UserBlock user={selected} />
      <span className="ml-auto grid shrink-0 justify-items-end gap-0.5">
        <span className="text-micro text-muted-foreground">{m.account_billing_credit_label()}</span>
        <span className="text-caption font-medium tabular-nums text-foreground">{formatCredit(selected.accountCreditBalance, locale)}</span>
      </span>
      <Button className="shrink-0" onClick={() => onSelect(undefined)} size="sm" type="button" variant="ghost">{m.admin_user_picker_change()}</Button>
    </section>
  }

  return (
    <section className="grid gap-1 border-b border-border px-3 py-2.5">
      <AdminSearchInput clearLabel={m.admin_billing_user_clear()} onChange={setSearch} placeholder={m.admin_billing_user_placeholder()} value={search} className="basis-auto" />
      {isSearching ? (
        <div className="grid gap-0.5 pt-1">
          {usersQuery.isLoading ? (
            <>
              <Skeleton className="h-10 rounded-md" />
              <Skeleton className="h-10 rounded-md" />
            </>
          ) : results.length === 0 ? (
            <p className="m-0 px-2 py-3 text-sm text-muted-foreground">{m.admin_billing_user_empty()}</p>
          ) : (
            results.map((user) => (
              <Button
                className="h-auto w-full justify-start gap-2.5 px-2 py-1.5 text-left font-normal"
                key={user.id}
                onClick={() => select(user)}
                type="button"
                variant="ghost"
              >
                <UserBlock user={user} />
                <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground">
                  {formatCredit(user.accountCreditBalance, locale)}
                </span>
              </Button>
            ))
          )}
        </div>
      ) : null}
    </section>
  )
}

/**
 * The identity block, not the uploaded avatar: reading a user's avatar needs a
 * resource both parties share, which an administrator browsing every account
 * does not have. The id-derived color is the one the user carries in presence.
 */
function UserBlock({ className, user }: { className?: string; user: AdminUserSummary }) {
  const name = userDisplayName(user)

  return (
    <span className={cn('flex min-w-0 items-center gap-2.5', className)}>
      <span
        aria-hidden="true"
        className="flex size-7 flex-none items-center justify-center rounded-full text-micro font-medium text-white"
        style={{ backgroundColor: presenceColorForKey(user.id) }}
      >
        {name.slice(0, 2).toUpperCase()}
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className="truncate text-sm font-medium text-foreground">{name}</span>
        <span className="truncate text-xs text-muted-foreground" title={user.id}>
          {user.email ?? user.phone ?? (user.username ? `@${user.username}` : user.id)}
        </span>
      </span>
    </span>
  )
}
